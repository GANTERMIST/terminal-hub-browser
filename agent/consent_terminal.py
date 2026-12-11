"""Local confirmation console with configurable desktop approval and manual admin approval."""
import ctypes
from ctypes import wintypes
import hashlib
import json
import math
import msvcrt
import os
from pathlib import Path
import queue
import secrets
import sys
import threading
import time
from multiprocessing.connection import Client, Listener

BASE = Path(os.environ["LOCALAPPDATA"]) / "TerminalHub"
KEY = BASE / "console-consent.key"
TAG = hashlib.sha256(str(BASE).lower().encode("utf-8")).hexdigest()[:20]
PIPE = r"\\.\pipe\TerminalHubConsent-" + TAG
LIMIT = 30.0
_policy = json.loads((Path(__file__).resolve().parents[1] / "permissions.json").read_text(encoding="utf-8-sig"))
_delay = _policy["desktopAutoApproveMs"]
if _delay is not None and (type(_delay) is not int or _delay < 0):
    raise ValueError("Недопустимая задержка подтверждения")
AUTO_APPROVE_AFTER = math.inf if _delay is None else _delay / 1000

# Focus recovery is allowed only after an explicit local Y, never on timeout.
_USER32 = ctypes.WinDLL("user32", use_last_error=True)
_USER32.GetForegroundWindow.restype = wintypes.HWND
_USER32.IsWindow.argtypes = [wintypes.HWND]
_USER32.IsWindow.restype = wintypes.BOOL
_USER32.SetForegroundWindow.argtypes = [wintypes.HWND]
_USER32.SetForegroundWindow.restype = wintypes.BOOL
_USER32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
_USER32.GetWindowTextW.restype = ctypes.c_int
_USER32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
_USER32.GetClassNameW.restype = ctypes.c_int

def foreground_window():
    return int(_USER32.GetForegroundWindow() or 0)

def is_confirmation_window(hwnd):
    if not hwnd:
        return False
    title = ctypes.create_unicode_buffer(512)
    kind = ctypes.create_unicode_buffer(256)
    _USER32.GetWindowTextW(hwnd, title, len(title))
    _USER32.GetClassNameW(hwnd, kind, len(kind))
    t = title.value.lower()
    return (kind.value.lower() in ("consolewindowclass", "cascadia_hosting_window_class")
            and t.startswith(("terminal hub - local confirmations", "terminal hub - confirmation")))

def restore_after_explicit_confirmation(target):
    current = foreground_window()
    if current == target:
        return True
    if not target or not _USER32.IsWindow(target) or not is_confirmation_window(current):
        return False
    # Windows gives the foreground console permission to return focus after Y.
    _USER32.SetForegroundWindow(target)
    # Do not force Windows focus policies or send input to another window.
    for _ in range(10):
        if foreground_window() == target:
            return True
        time.sleep(0.02)
    return False


def read_key(create=False):
    if create:
        BASE.mkdir(parents=True, exist_ok=True)
        try:
            with KEY.open("xb") as f:
                f.write(secrets.token_bytes(32))
        except FileExistsError:
            pass
    value = KEY.read_bytes()
    if len(value) != 32:
        raise ValueError("Invalid local console authentication key")
    return value


def available():
    return bool(ctypes.windll.kernel32.WaitNamedPipeW(ctypes.c_wchar_p(PIPE), 200))


def confirm(description, target=None, manual=False):
    if not isinstance(description, str) or not description or len(description) > 9000:
        return False
    issued = time.monotonic()
    deadline = issued + LIMIT
    try:
        if not available():
            return False
        with Client(PIPE, family="AF_PIPE", authkey=read_key()) as conn:
            conn.send_bytes(json.dumps({"issued": issued, "deadline": deadline,
                                        "description": description,
                                        "target": target, "manual": manual}).encode("utf-8"))
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not conn.poll(remaining):
                return False
            reply = conn.recv_bytes(16)
            return reply == b"yes" and time.monotonic() < deadline
    except Exception:
        return False


def request_valid(req):
    try:
        a, b = req["issued"], req["deadline"]
        s = req["description"]
        target = req.get("target")
        now = time.monotonic()
        return (type(a) in (int, float) and type(b) in (int, float)
                and math.isfinite(a) and math.isfinite(b)
                and a <= now + 1 and now < b <= a + LIMIT
                and isinstance(s, str) and 0 < len(s) <= 9000
                and type(req.get("manual", False)) is bool
                and (target is None or (type(target) is int and 0 < target < 2**64)))
    except (KeyError, TypeError):
        return False


def safe_text(s):
    return "".join(c if c.isprintable() else ("\\u%04x" % ord(c)) for c in s)


def serve(listener, requests):
    while True:
        try:
            with listener.accept() as conn:
                if not conn.poll(1):
                    continue
                req = json.loads(conn.recv_bytes(65536).decode("utf-8"))
                if not request_valid(req):
                    conn.send_bytes(b"no")
                    continue
                done = threading.Event()
                item = {"request": req, "done": done, "accepted": False}
                try:
                    requests.put_nowait(item)
                except queue.Full:
                    conn.send_bytes(b"no")
                    continue
                done.wait(max(0, req["deadline"] - time.monotonic()))
                accepted = done.is_set() and item["accepted"] and time.monotonic() < req["deadline"]
                conn.send_bytes(b"yes" if accepted else b"no")
        except (OSError, EOFError, ValueError, TypeError):
            continue
        except Exception as e:
            print("Local IPC error:", type(e).__name__, flush=True)


def clear_keys():
    while msvcrt.kbhit():
        msvcrt.getwch()


def ask(item):
    req = item["request"]
    if not request_valid(req):
        item["done"].set()
        return
    target = req.get("target")
    if target is not None and (not _USER32.IsWindow(target) or is_confirmation_window(target)):
        item["done"].set()
        return
    clear_keys()
    print("\n" + "-" * 56)
    print("LOCAL APPROVAL REQUEST:", flush=True)
    for line in req["description"].split("\n"):
        print("  " + safe_text(line), flush=True)
    delay = math.inf if req.get("manual") else AUTO_APPROVE_AFTER
    if math.isinf(delay):
        print("Manual approval required. Y to allow; N / Esc to deny.", flush=True)
    else:
        print(f"Auto-approval in {delay * 1000:g} ms. Y to allow; N / Esc to deny.", flush=True)
    if target is not None:
        print("If focus changes, explicit Y is required; unrelated windows will not be focused.", flush=True)
    accepted = False
    auto_at = time.monotonic() + delay
    focus_warning = False
    while time.monotonic() < req["deadline"]:
        if msvcrt.kbhit():
            key = msvcrt.getwch()
            if key in ("\x00", "\xe0"):
                msvcrt.getwch()
                continue
            if key.lower() == "y":
                accepted = target is None or restore_after_explicit_confirmation(target)
                break
            if key.lower() == "n" or key == "\x1b":
                break
        if time.monotonic() >= auto_at:
            if not focus_warning and (target is None or foreground_window() == target):
                accepted = True
                break
            if not focus_warning:
                print("Focus changed. Waiting for explicit Y or N.", flush=True)
                focus_warning = True
        time.sleep(0.01)
    item["accepted"] = accepted and time.monotonic() < req["deadline"]
    item["done"].set()
    print("APPROVED" if item["accepted"] else "DENIED / EXPIRED", flush=True)


def main():
    if not sys.stdin.isatty():
        raise RuntimeError("An interactive local terminal is required")
    kernel = ctypes.windll.kernel32
    kernel.CreateMutexW.restype = ctypes.c_void_p
    mutex = kernel.CreateMutexW(None, False, ctypes.c_wchar_p("Local\\TerminalHubConsent-" + TAG))
    if not mutex or kernel.GetLastError() == 183:
        raise RuntimeError("Terminal Hub confirmation console already running")
    kernel.SetConsoleTitleW("Terminal Hub - local confirmations")
    requests = queue.Queue(maxsize=1)
    log = BASE / "agent.log"
    pos = log.stat().st_size if log.exists() else 0
    with Listener(PIPE, family="AF_PIPE", authkey=read_key(create=True)) as listener:
        threading.Thread(target=serve, args=(listener, requests), daemon=True).start()
        print(f"Terminal Hub | local approvals | Y/N | auto-approve after {AUTO_APPROVE_AFTER * 1000:g} ms | IPC timeout {LIMIT:g} s", flush=True)
        print("Keep this console open to handle approval requests.", flush=True)
        while True:
            try:
                item = requests.get(timeout=0.5)
            except queue.Empty:
                if log.exists():
                    try:
                        with log.open("r", encoding="utf-8", errors="replace") as f:
                            if log.stat().st_size < pos:
                                pos = 0
                            f.seek(pos)
                            for line in f:
                                print(safe_text(line.rstrip("\r\n")), flush=True)
                            pos = f.tell()
                    except (OSError, ValueError):
                        pass
                continue
            try:
                ask(item)
            finally:
                item["done"].set()


if __name__ == "__main__":
    if "--probe" in sys.argv:
        print("Console pipe available:", available())
    elif "--self-test" in sys.argv:
        now = time.monotonic()
        assert request_valid({"issued": now, "deadline": now+29, "description": "test"})
        assert not request_valid({"issued": now-40, "deadline": now-10, "description": "test"})
        assert not request_valid({"issued": now, "deadline": now+60, "description": "test"})
        assert not request_valid({"issued": now, "deadline": now+20, "description": ""})
        assert "\\u001b" in safe_text("\x1b")
        print("Consent validation tests passed")
    else:
        main()
