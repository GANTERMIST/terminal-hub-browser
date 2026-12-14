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
RESOURCE_DESCRIPTION = "Загрузка CPU, GPU и памяти"
_resource_delay = _policy.get("resourceMonitorAutoApproveMs")
RESOURCE_APPROVE_AFTER = (_resource_delay / 1000
                          if type(_resource_delay) is int and 3000 <= _resource_delay <= 10000
                          and "resource_monitor" in _policy.get("actions", []) else math.inf)


def timer_scope():
    scopes = []
    if math.isfinite(RESOURCE_APPROVE_AFTER):
        scopes.append(f"сводка CPU, GPU и памяти (задержка {RESOURCE_APPROVE_AFTER:g} с)")
    if math.isfinite(AUTO_APPROVE_AFTER):
        scopes.append("действия рабочего стола и интеграции без обязательного подтверждения")
    return ", ".join(scopes)


# Фокус возвращается только при явном подтверждении текущего запроса.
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
    # Возвращаем фокус только из консоли в исходное окно.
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


def confirm(description, target=None, manual=False, *, scope=None):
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
                                        "target": target, "manual": manual, "scope": scope}).encode("utf-8"))
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not conn.poll(remaining):
                return False
            reply = conn.recv_bytes(16)
            # Консоли без поддержки отдельной сводки не могут подтвердить этот запрос.
            expected = b"resources_yes" if scope == "resource_monitor" else b"yes"
            return reply == expected and time.monotonic() < deadline
    except Exception:
        return False


def request_valid(req):
    try:
        a, b = req["issued"], req["deadline"]
        s = req["description"]
        target = req.get("target")
        if req.get("scope") is not None:
            if (req["scope"] != "resource_monitor" or s != RESOURCE_DESCRIPTION
                    or req["manual"] is not False or req["target"] is not None
                    or set(req) != {"issued", "deadline", "description", "manual", "target", "scope"}):
                return False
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
                yes = b"resources_yes" if req.get("scope") == "resource_monitor" else b"yes"
                conn.send_bytes(yes if accepted else b"no")
        except (OSError, EOFError, ValueError, TypeError):
            continue
        except Exception as e:
            print("Local IPC error:", type(e).__name__, flush=True)


def clear_keys():
    while msvcrt.kbhit():
        msvcrt.getwch()


full_until = 0
pending_until = 0

def audit(event):
    try:
        with (BASE / "consent.log").open("a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%dT%H:%M:%SZ ", time.gmtime()) + event + "\n")
    except OSError:
        print("Consent log unavailable", flush=True)

warned = False
duration = 18000
ENTER_WINDOW = 8

def revoked():
    flag = BASE / "revoke.flag"
    if flag.exists():
        flag.unlink(missing_ok=True)
        return True
    return all(_USER32.GetAsyncKeyState(k) & 0x8000 for k in (0x11, 0x12, 0x78))

def show_scope(in_request=False):
    remaining = max(0, math.ceil(full_until - time.monotonic()))
    scope = timer_scope()
    if not scope:
        print("Профиль требует ручного подтверждения. Таймер отключён.", flush=True)
    elif remaining:
        minutes, seconds = divmod(remaining, 60)
        print(f"Осталось {minutes} мин {seconds:02d} с. Таймер общий для подключений к этой консоли.", flush=True)
        print("1 или Ctrl+Alt+F9 — отозвать временное согласие.", flush=True)
    else:
        print("Таймер выключен.", flush=True)
    if scope:
        print(f"Область автоподтверждения — {scope}.", flush=True)
    if scope and not in_request:
        print("Вне запроса 2 + Enter включает таймер на 5 часов. 3 / 4 / 5 и Enter — на 15 мин / 1 ч / 3 ч.", flush=True)
    print("Команды PowerShell и переключение окна требуют согласия на каждый запрос.", flush=True)
    print("Во время запроса 2 + Enter или Y разрешает только показанное действие. N или Esc — отказать.", flush=True)
    print("Разовое согласие не переносится на другие запросы или чаты. ? — показать режим.", flush=True)

def mode(full=False):
    global full_until, pending_until, warned
    warned = False
    pending_until = 0
    automatic = bool(timer_scope())
    full_until = time.monotonic() + duration if full and automatic else 0
    label = ("Автоподтверждение до " + time.strftime("%H:%M:%S", time.localtime(time.time()+duration))) if full_until else "Ручное подтверждение"
    ctypes.windll.kernel32.SetConsoleTitleW("Terminal Hub - local confirmations | " + label)
    print("\n" + label, flush=True)
    show_scope()
    audit(f"mode=full seconds={duration}" if full_until else "mode=cautious")

def expired():
    mode()
    print("Срок автоподтверждения истёк.", flush=True)
    ctypes.windll.user32.MessageBeep(0x40)

def controls():
    global pending_until, duration, warned
    if revoked():
        if pending_until or full_until:
            mode()
        clear_keys()
        return
    if full_until and 0 < full_until-time.monotonic() <= 600 and not warned:
        warned = True
        print("До окончания доступа осталось не более 10 минут.", flush=True)
        try:
            (BASE / "warning.flag").touch()
        except OSError:
            pass
    now = time.monotonic()
    if full_until and now >= full_until:
        expired()
    if pending_until and now >= pending_until:
        pending_until = 0
        print("Переключение отменено.", flush=True)
    while msvcrt.kbhit():
        k = msvcrt.getwch()
        if k in ("\x00", "\xe0"):
            msvcrt.getwch()
            pending_until = 0
        elif k == "?":
            pending_until = 0
            show_scope()
        elif k == "1":
            mode()
        elif k in ("2","3","4","5"):
            if not timer_scope():
                pending_until = 0
                print("Запроса нет. Таймер отключён профилем. Дождитесь показа действия. ? — показать режим.", flush=True)
                continue
            duration = {"2":18000,"3":900,"4":3600,"5":10800}[k]
            pending_until = time.monotonic() + ENTER_WINDOW
            print(f"Включить автоподтверждение на {duration//60} мин? Область действия — {timer_scope()}. "
                  "Таймер общий для подключений к этой консоли. PowerShell и смена фокуса требуют отдельного согласия. Enter — да, Esc — отмена.", flush=True)
        elif k == "\r" and time.monotonic() < pending_until:
            mode(True)
        else:
            pending_until = 0

def ask(item):
    global pending_until
    pending_until = 0
    reason = "expired"
    req = item["request"]
    if not request_valid(req):
        item["done"].set()
        return
    target = req.get("target")
    if target is not None and (not _USER32.IsWindow(target) or is_confirmation_window(target)):
        item["done"].set()
        return
    print("\n" + "-" * 56)
    print("ЗАПРОС ПОДТВЕРЖДЕНИЯ", flush=True)
    for line in req["description"].split("\n"):
        print("  " + safe_text(line), flush=True)
    delay = math.inf
    if req.get("manual") is False and time.monotonic() < full_until:
        delay = RESOURCE_APPROVE_AFTER if req.get("scope") == "resource_monitor" else AUTO_APPROVE_AFTER
    if math.isinf(delay):
        if req.get("manual", True):
            print("Для этого действия всегда нужно отдельное согласие, даже при включённом таймере.", flush=True)
        else:
            print("Нужно ручное подтверждение.", flush=True)
    else:
        print(f"Автоподтверждение через {delay * 1000:g} мс.", flush=True)
    if target is not None:
        print("Подтверждение может вернуть фокус из консоли в исходное окно.", flush=True)
    clear_keys()
    print("2 + Enter или Y — разрешить только этот запрос. N или Esc — отказать.", flush=True)
    accepted = False
    confirm_until = 0
    auto_at = time.monotonic() + delay
    focus_warning = False
    while time.monotonic() < req["deadline"]:
        if revoked():
            mode()
            reason = "revoked"
            break
        if confirm_until and time.monotonic() >= confirm_until:
            confirm_until = 0
            print("Время ввода истекло. Для подтверждения нажмите 2 + Enter заново.", flush=True)
        if msvcrt.kbhit():
            key = msvcrt.getwch()
            if key in ("\x00", "\xe0"):
                msvcrt.getwch()
                confirm_until = 0
                continue
            if key == "?":
                confirm_until = 0
                auto_at = math.inf
                show_scope(in_request=True)
                print("Текущий запрос ждёт ручного ответа. Срок запроса не продлён.", flush=True)
                continue
            if key == "1":
                mode()
                reason = "revoked"
                break
            if key == "2":
                auto_at = math.inf
                confirm_until = min(time.monotonic() + ENTER_WINDOW, req["deadline"])
                remaining = max(0, math.ceil(confirm_until - time.monotonic()))
                print(f"Enter — разрешить один раз (осталось до {remaining} с). Esc — отказать.", flush=True)
                continue
            if key.lower() == "y" or (key == "\r" and time.monotonic() < confirm_until):
                reason = "manual" if key.lower() == "y" else "manual_2_enter"
                accepted = target is None or restore_after_explicit_confirmation(target)
                if not accepted:
                    reason = "focus_changed"
                    print("Не удалось вернуть фокус исходному окну. Ввод отменён.", flush=True)
                break
            confirm_until = 0
            if key.lower() == "n" or key == "\x1b":
                reason = "denied"
                break
        if full_until and time.monotonic() >= full_until:
            expired()
        if target is not None and not focus_warning and foreground_window() != target:
            auto_at = math.inf
            focus_warning = True
            print("Фокус изменился. Подтвердите вручную через 2 + Enter или Y.", flush=True)
        if time.monotonic() >= auto_at and time.monotonic() < full_until:
            reason = "resources" if req.get("scope") == "resource_monitor" else "full"
            accepted = True
            break
        time.sleep(0.01)
    if accepted and revoked():
        mode()
        accepted = False
        reason = "revoked"
    clear_keys()
    item["accepted"] = accepted and time.monotonic() < req["deadline"]
    item["done"].set()
    audit("approval=" + ("allowed" if item["accepted"] else "blocked") + " reason=" + reason)
    if item["accepted"]:
        outcome = "РАЗРЕШЕНО ПО ТАЙМЕРУ" if reason in ("full", "resources") else "РАЗРЕШЕНО ОДИН РАЗ"
    elif time.monotonic() >= req["deadline"]:
        outcome = "СРОК ЗАПРОСА ИСТЁК"
    elif reason == "revoked":
        outcome = "СОГЛАСИЕ ОТОЗВАНО"
    else:
        outcome = "ОТКЛОНЕНО"
    print(outcome, flush=True)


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
        clear_keys()
        mode()
        print("Оставьте окно открытым.", flush=True)
        while True:
            controls()
            try:
                item = requests.get(timeout=0.15)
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
