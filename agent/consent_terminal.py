# Демо: Окно подтверждений принимает запросы от агента и возвращает решение. Сама команда выполняется в другом процессе.
"""Local confirmation console with configurable desktop approval and manual admin approval."""
import ctypes
from ctypes import wintypes
import hashlib
import re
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
MODE_FILE = BASE / "approval-mode.json"
RESOURCE_DESCRIPTION = "Загрузка CPU, GPU и памяти"
METADATA_DESCRIPTION = "Метаданные рабочей папки Codex"
METADATA_TOOLS = ("list_files", "file_info", "search_files")
RESPONSES = {"resource_monitor": b"resources_yes", "workspace_metadata": b"metadata_yes"}
approval_mode = "manual"
ARROWS = {"up": -1, "down": 1}
menu = False
selection = 0


# Демо: На вход получает «data». Внутри обращается к «loads», «all», «set». Возвращает ответ месту вызова.
def metadata_valid(data):
    if not isinstance(data, dict) or set(data) != {"tool", "preview"}:
        return False
    tool, preview = data["tool"], data["preview"]
    if tool not in METADATA_TOOLS or not isinstance(preview, str) or len(preview) > 2000:
        return False
    args = json.loads(preview)
    if not isinstance(args, dict) or json.dumps(args, ensure_ascii=False, separators=(",", ":")) != preview:
        return False
    if tool == "search_files":
        q = args.get("query")
        return set(args) == {"query"} and isinstance(q, str) and 1 <= len(q) <= 128 and q.strip() and q.isprintable()
    if not args:
        return tool == "list_files"
    path = args.get("path")
    if set(args) != {"path"} or not isinstance(path, str) or not 1 <= len(path) <= 240:
        return False
    return path == "." or all(
        re.fullmatch(r"[\w-][\w. -]{0,100}", part) and not part.endswith((".", " "))
        and not re.match(r"(?i)^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)", part)
        for part in re.split(r"[\\/]", path))


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «read_bytes», «loads», «show_history».
def history():
    try:
        folder = Path(__file__).resolve().parent
        data = (folder / "usage_history.py").read_bytes()
        hashes = json.loads((folder / "integrity.json").read_bytes())
        if hashlib.sha256(data).hexdigest() != hashes["usage_history.py"]:
            raise ValueError()
        from usage_history import show_history
        show_history(BASE, _policy)
    except (ImportError, OSError, KeyError, ValueError, TypeError):
        print("Не удалось проверить или открыть историю инструментов.", flush=True)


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

# Демо: Этот блок вызывается без входных данных. Внутри обращается к «GetForegroundWindow». Возвращает ответ месту вызова.
def foreground_window():
    return int(_USER32.GetForegroundWindow() or 0)

# Демо: На вход получает «hwnd». Внутри обращается к «create_unicode_buffer», «GetWindowTextW», «GetClassNameW». Возвращает ответ месту вызова.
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

# Демо: На вход получает «target». Внутри обращается к «foreground_window», «SetForegroundWindow», «sleep». Возвращает ответ месту вызова.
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


# Демо: Отдельный локальный ключ для связи с консолью по каналу Windows. В облачные запросы он не попадает.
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


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «WaitNamedPipeW», «c_wchar_p». Возвращает ответ месту вызова.
def available():
    return bool(ctypes.windll.kernel32.WaitNamedPipeW(ctypes.c_wchar_p(PIPE), 200))


# Демо: На вход получает «description», «target», «manual», «scope», «metadata». Внутри обращается к «monotonic», «available», «Client». Возвращает ответ месту вызова.
def confirm(description, target=None, manual=False, *, scope=None, metadata=None):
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
                                        "target": target, "manual": manual, "scope": scope,
                                        **({"metadata": metadata} if metadata is not None else {})}).encode("utf-8"))
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not conn.poll(remaining):
                return False
            reply = conn.recv_bytes(16)
            # Консоли без поддержки отдельной сводки не могут подтвердить этот запрос.
            expected = RESPONSES.get(scope, b"yes")
            return reply == expected and time.monotonic() < deadline
    except Exception:
        return False


# Демо: На вход получает «req». Внутри обращается к «monotonic», «add», «isfinite». Возвращает ответ месту вызова.
def request_valid(req):
    try:
        if not isinstance(req, dict):
            return False
        allowed = {"issued", "deadline", "description", "manual", "target", "scope"}
        if req.get("scope") == "workspace_metadata":
            allowed.add("metadata")
        if not set(req) <= allowed:
            return False
        a, b = req["issued"], req["deadline"]
        s = req["description"]
        target = req.get("target")
        if req.get("scope") == "workspace_metadata":
            if (set(req) != {"issued", "deadline", "description", "manual", "target", "scope", "metadata"}
                    or req["manual"] is not True or req["target"] is not None or s != METADATA_DESCRIPTION
                    or not metadata_valid(req["metadata"])):
                return False
        elif "metadata" in req:
            return False
        elif req.get("scope") is not None:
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
    except (KeyError, TypeError, ValueError, AttributeError, RecursionError, OverflowError):
        return False


# Демо: На вход получает «s». Внутри обращается к «join», «isprintable», «ord». Возвращает ответ месту вызова.
def safe_text(s):
    return "".join(c if c.isprintable() else ("\\u%04x" % ord(c)) for c in s)


# Демо: Принимает запросы от агента по местному каналу и передаёт их в очередь консоли.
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
                yes = RESPONSES.get(req.get("scope"), b"yes")
                conn.send_bytes(yes if accepted else b"no")
        except (OSError, EOFError, ValueError, TypeError):
            continue
        except Exception as e:
            print("Local IPC error:", type(e).__name__, flush=True)


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «kbhit», «getwch».
def clear_keys():
    while msvcrt.kbhit():
        msvcrt.getwch()


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «getwch». Возвращает ответ месту вызова.
def read_keypress():
    key = msvcrt.getwch()
    if key in ("\x00", "\xe0"):
        return {"H": "up", "P": "down"}.get(msvcrt.getwch(), "other")
    return key


class Panel:
    # Перерисовываем только свои строки. При изменении размера выводим меню заново.
    def __init__(self):
        self.vt = False
        self.size = None
        self.rows = 0

    # Демо: Этот блок вызывается без входных данных. Внутри обращается к «HANDLE», «DWORD», «get_osfhandle».
    def enable(self):
        try:
            handle = wintypes.HANDLE(msvcrt.get_osfhandle(sys.stdout.fileno()))
            kernel = ctypes.windll.kernel32
            flags = wintypes.DWORD()
            self.vt = (kernel.GetConsoleMode(handle, ctypes.byref(flags)) and
                       kernel.SetConsoleMode(handle, flags.value | 5))
        except (OSError, ValueError, AttributeError):
            self.vt = False

    # Демо: Этот блок вызывается без входных данных. Внутри обращается к «dimensions».
    def clear(self):
        if self.rows and self.size == self.dimensions():
            print(f"\x1b[{self.rows}F" + "\x1b[2K\x1b[1E" * self.rows + f"\x1b[{self.rows}F", end="", flush=True)
        self.rows = 0

    # Демо: Этот блок вызывается без входных данных. Внутри обращается к «get_terminal_size», «fileno». Возвращает ответ месту вызова.
    def dimensions(self):
        if self.vt:
            try:
                return os.get_terminal_size(sys.stdout.fileno())
            except (OSError, ValueError):
                return None

    # Демо: На вход получает «lines», «active». Внутри обращается к «clear», «dimensions», «sum».
    def draw(self, lines, active=None):
        self.clear()
        self.size = size = self.dimensions()
        if size and size.columns > 1:
            rows = sum(max(1, math.ceil(len(line) / size.columns)) for line in lines)
            if rows < size.lines and all(not line or len(line) % size.columns for line in lines):
                self.rows = rows
        if self.vt and active is not None:
            lines[active] = "\x1b[7m" + lines[active] + "\x1b[0m"
        print("\n".join(lines), flush=True)

    # Демо: На вход получает «heading», «options», «index», «back». Внутри обращается к «extend», «draw», «enumerate».
    def choices(self, heading, options, index, back="назад"):
        lines = [*heading, ""]
        active = len(lines) + index
        lines.extend(("  > " if i == index else "    ") + label for i, label in enumerate(options))
        lines.extend(("", f"  ↑ ↓  выбор     Enter  подтвердить     Esc  {back}"))
        self.draw(lines, active)


panel = Panel()


# Демо: На вход получает «event». Внутри обращается к «open», «write», «strftime».
def audit(event):
    try:
        with (BASE / "consent.log").open("a", encoding="utf-8") as stream:
            stream.write(time.strftime("%Y-%m-%dT%H:%M:%SZ ", time.gmtime()) + event + "\n")
    except OSError:
        print("Журнал подтверждений недоступен", flush=True)


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «loads», «open», «read». Возвращает ответ месту вызова.
def load_mode():
    try:
        with MODE_FILE.open("rb") as stream:
            raw = stream.read(1025)
        if len(raw) > 1024:
            return "manual"
        record = json.loads(raw)
        if (not isinstance(record, dict) or set(record) != {"mode"}
                or record["mode"] not in ("auto", "manual")):
            return "manual"
        return record["mode"]
    except FileNotFoundError:
        return "auto"
    except (OSError, ValueError, TypeError, RecursionError):
        return "manual"


# Демо: На вход получает «value». Внутри обращается к «mkdir», «with_suffix», «ValueError».
def save_mode(value):
    if value not in ("auto", "manual"):
        raise ValueError("Неизвестный режим подтверждений")
    BASE.mkdir(parents=True, exist_ok=True)
    temp = MODE_FILE.with_suffix("." + secrets.token_hex(12) + ".tmp")
    try:
        with temp.open("x", encoding="utf-8") as stream:
            json.dump({"mode": value}, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, MODE_FILE)
    finally:
        temp.unlink(missing_ok=True)


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «load_mode», «process_signals».
def restore_mode():
    global approval_mode
    approval_mode = load_mode()
    process_signals()


# Демо: На вход получает «value». Внутри обращается к «audit», «update_title», «ValueError». Возвращает ответ месту вызова.
def set_mode(value):
    global approval_mode
    if value not in ("auto", "manual"):
        raise ValueError("Неизвестный режим подтверждений")
    approval_mode = "manual"
    try:
        save_mode(value)
    except OSError:
        print("Не удалось сохранить режим. Включено ручное подтверждение; проверьте хранилище.", flush=True)
        update_title()
        return False
    approval_mode = value
    audit("mode=" + value)
    update_title()
    return True


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «exists», «all», «GetAsyncKeyState». Возвращает ответ месту вызова.
def revoked():
    return ((BASE / "revoke.flag").exists()
            or all(_USER32.GetAsyncKeyState(key) & 0x8000 for key in (0x11, 0x12, 0x78)))


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «close_menu», «set_mode», «unlink». Возвращает ответ месту вызова.
def revoke_all():
    close_menu()
    saved = set_mode("manual")
    if saved:
        for name in ("revoke.flag", "enable-auto.flag"):
            try:
                (BASE / name).unlink(missing_ok=True)
            except OSError:
                pass
    return saved


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «revoked», «revoke_all», «exists». Возвращает ответ месту вызова.
def process_signals():
    if revoked():
        revoke_all()
        return "revoked"
    flag = BASE / "enable-auto.flag"
    if flag.exists() and set_mode("auto"):
        try:
            flag.unlink(missing_ok=True)
        except OSError:
            pass
        return "enabled"
    return None


# Демо: Этот блок вызывается без входных данных. Возвращает ответ месту вызова.
def status_line():
    return "Автоподтверждение до ручного отключения" if approval_mode == "auto" else "Ручное подтверждение"


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «SetConsoleTitleW», «status_line».
def update_title():
    ctypes.windll.kernel32.SetConsoleTitleW("Terminal Hub - local confirmations | " + status_line())


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «draw», «status_line».
def idle():
    panel.draw(["", "  Terminal Hub · " + status_line(),
                "  Enter — меню · 1 — ручной режим · 2 — авто · 3 — история",
                "  Ctrl+Alt+F9 — отключить автоподтверждение."])


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «clear».
def close_menu():
    global menu, selection
    panel.clear()
    menu, selection = False, 0


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «choices», «status_line».
def draw_menu():
    panel.choices(["  Terminal Hub · " + status_line()],
                  ("Включить автоподтверждение", "Включить ручное подтверждение", "История инструментов"), selection)


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «process_signals», «kbhit», «clear_keys».
def controls():
    global menu, selection
    if process_signals():
        clear_keys()
        idle()
        return
    while msvcrt.kbhit():
        key = read_keypress()
        if key in ("1", "2", "3"):
            close_menu()
            if key == "3":
                history()
            else:
                set_mode("manual" if key == "1" else "auto")
            idle()
        elif menu and key in ARROWS:
            selection = min(2, max(0, selection + ARROWS[key]))
            draw_menu()
        elif key == "\x1b":
            close_menu()
            idle()
        elif key == "\r":
            if not menu:
                menu, selection = True, 0
                draw_menu()
            else:
                chosen = selection
                close_menu()
                if chosen == 2:
                    history()
                else:
                    set_mode("auto" if chosen == 0 else "manual")
                idle()


# Демо: На вход получает «req». Внутри обращается к «IsWindow», «is_confirmation_window». Возвращает ответ месту вызова.
def target_valid(req):
    target = req.get("target")
    return target is None or bool(_USER32.IsWindow(target) and not is_confirmation_window(target))


# Демо: На вход получает «req». Внутри обращается к «request_valid», «target_valid», «foreground_window». Возвращает ответ месту вызова.
def auto_allowed(req):
    return (approval_mode == "auto" and request_valid(req) and not req["manual"]
            and target_valid(req)
            and (req.get("target") is None or foreground_window() == req["target"]))


# Демо: На вход получает «item». Внутри обращается к «close_menu», «split», «clear».
def ask(item):
    close_menu()
    req = item["request"]
    accepted, reason = False, "expired"
    if not request_valid(req) or not target_valid(req):
        item["accepted"] = False
        item["done"].set()
        return
    print("\nЗапрошено действие", flush=True)
    for line in req["description"].split("\n"):
        print("  " + safe_text(line), flush=True)
    if req.get("scope") == "workspace_metadata":
        meta = req["metadata"]
        print("  Documents/Terminal Hub Workspace · " + meta["tool"] + " " + safe_text(meta["preview"]), flush=True)
    index, drawn = 0, False
    while time.monotonic() < req["deadline"]:
        if process_signals() == "revoked":
            reason = "revoked"
            break
        if not target_valid(req):
            reason = "focus_changed"
            break
        if auto_allowed(req):
            accepted, reason = True, "auto"
            break
        if not drawn:
            panel.choices(["  Разрешить действие?", "  Y — разрешить один раз · N — отклонить"],
                          ("Отклонить", "Разрешить один раз"), index, "отклонить")
            drawn = True
        if msvcrt.kbhit():
            key = read_keypress()
            if key == "1":
                revoke_all()
                reason = "revoked"
                break
            if key == "2":
                set_mode("auto")
                continue
            if key.lower() == "n" or key == "\x1b" or (key == "\r" and index == 0):
                reason = "denied"
                break
            if key in ARROWS:
                index = min(1, max(0, index + ARROWS[key]))
                drawn = False
            elif key.lower() == "y" or (key == "\r" and index == 1):
                target = req.get("target")
                accepted = target is None or restore_after_explicit_confirmation(target)
                reason = "manual" if accepted else "focus_changed"
                break
        time.sleep(0.01)
    panel.clear()
    if accepted and revoked():
        revoke_all()
        accepted, reason = False, "revoked"
    # Автоматическое согласие никогда не меняет фокус; конечная цель проверяется снова.
    if accepted and req.get("target") is not None:
        accepted = target_valid(req) and foreground_window() == req["target"]
        if not accepted:
            reason = "focus_changed"
    item["accepted"] = accepted and time.monotonic() < req["deadline"]
    item["done"].set()
    audit("approval=" + ("allowed" if item["accepted"] else "blocked") + " reason=" + reason)
    print("РАЗРЕШЕНО" if item["accepted"] else "ОТКЛОНЕНО", flush=True)


# Демо: Этот блок вызывается без входных данных. Внутри обращается к «CreateMutexW», «SetConsoleTitleW», «Queue».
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
    with Listener(PIPE, family="AF_PIPE", authkey=read_key(create=True)) as listener:
        threading.Thread(target=serve, args=(listener, requests), daemon=True).start()
        clear_keys()
        panel.enable()
        restore_mode()
        update_title()
        print("Оставьте окно открытым. Журнал операций доступен в панели Terminal Hub.", flush=True)
        idle()
        while True:
            controls()
            try:
                item = requests.get(timeout=0.15)
            except queue.Empty:
                continue
            try:
                ask(item)
            finally:
                item["done"].set()
                idle()


if __name__ == "__main__":
    if "--probe" in sys.argv:
        print("Console pipe available:", available())
    else:
        main()
