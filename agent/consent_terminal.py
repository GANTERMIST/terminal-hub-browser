"""Local confirmation console with configurable desktop approval and manual admin approval."""
import ctypes
from ctypes import wintypes
import hashlib
import hmac
import re
import socket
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


METADATA_DESCRIPTION = "Метаданные рабочей папки Codex"
METADATA_TOOLS = ("list_files", "file_info", "search_files")
RESPONSES = {"resource_monitor": b"resources_yes", "workspace_metadata": b"metadata_yes"}
extended = False
pending_extended = False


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


def can_remember(req):
    if req.get("scope") == "resource_monitor":
        delay = _policy.get("resourceMonitorAutoApproveMs")
        return (type(delay) is int and 3000 <= delay <= 10000 and math.isfinite(RESOURCE_APPROVE_AFTER)
                and "resource_monitor" in _policy.get("actions", []))
    return (req.get("scope") == "workspace_metadata" and _policy.get("rememberMetadata") is True
            and _policy.get("rememberWorkspace") is False and "call_local_mcp" in _policy.get("actions", [])
            and req["metadata"]["tool"] in _policy.get("localTools", {}).get("codex", []))


def fingerprint(label, data):
    b = json.dumps([label, data], sort_keys=True, separators=(",", ":")).encode("ascii")
    return hmac.digest(read_key(), b"TerminalHub/extended/v1/" + b, "sha256").hex()


def context_id():
    folder = Path(__file__).resolve().parent
    names = ("actions.mjs", "windows-tools.mjs", "codex-workspace.mjs", "desktop.py", "consent_terminal.py")
    hashes = [hashlib.sha256((folder / name).read_bytes()).hexdigest() for name in names]
    workspace = Path(os.environ["USERPROFILE"]) / "Documents" / "Terminal Hub Workspace"
    return fingerprint("context", [socket.gethostname(), str(workspace), _policy, hashes])


def decision_id(req):
    tool = req.get("metadata", {}).get("tool", "resource_monitor")
    return tool + "/" + fingerprint("request", [req["scope"], req.get("metadata")])


def decisions():
    try:
        with (BASE / "extended-consent.json").open("rb") as stream:
            raw = stream.read(65537)
        if len(raw) > 65536:
            return None
        record = json.loads(raw)
        signature = record.pop("mac")
        if (not hmac.compare_digest(signature, fingerprint("record", record))
                or record["context"] != context_id() or not isinstance(record["grants"], list)
                or not all(isinstance(x, str) for x in record["grants"])):
            return None
        return set(record["grants"])
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return None


def save_decisions(grants):
    try:
        record = {"context": context_id(), "grants": sorted(grants)}
        record["mac"] = fingerprint("record", record)
        raw = json.dumps(record).encode("ascii")
        if len(raw) > 65536:
            raise ValueError()
        dest = BASE / "extended-consent.json"
        temp = dest.with_suffix("." + secrets.token_hex(12) + ".tmp")
        try:
            with temp.open("xb") as stream:
                stream.write(raw)
            os.replace(temp, dest)
        finally:
            temp.unlink(missing_ok=True)
        return True
    except (OSError, ValueError, KeyError):
        print("Не удалось запомнить решение. Проверьте хранилище разрешений.", flush=True)
        return False


def restore_extended():
    global extended
    extended = decisions() is not None


def revoke_all():
    global extended
    close_menu()
    extended = False
    cleared = True
    try:
        (BASE / "extended-consent.json").unlink(missing_ok=True)
    except OSError:
        if not save_decisions(set()):
            cleared = False
            print("Ошибка отзыва на диске! До перезапуска консоли удалите extended-consent.json.", flush=True)
    mode()
    return cleared


def show_decisions():
    saved = decisions() if extended else None
    if not saved:
        print("В расширенном режиме нет действующих сохранённых разрешений.", flush=True)
    else:
        for tool in ("resource_monitor", *METADATA_TOOLS):
            count = sum(x.startswith(tool + "/") for x in saved)
            if count:
                print(f"  {tool} — {count}", flush=True)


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


def request_valid(req):
    try:
        a, b = req["issued"], req["deadline"]
        s = req["description"]
        target = req.get("target")
        if req.get("scope") == "workspace_metadata":
            if (set(req) != {"issued", "deadline", "description", "manual", "target", "scope", "metadata"}
                    or req["manual"] is not True or req["target"] is not None or s != METADATA_DESCRIPTION
                    or not metadata_valid(req["metadata"]) or not can_remember(req)):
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
                yes = RESPONSES.get(req.get("scope"), b"yes")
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

def show_scope():
    remaining = max(0, math.ceil(full_until - time.monotonic()))
    scope = timer_scope()
    print("\nСостояние и разрешения", flush=True)
    if extended:
        print("Расширенный режим включён. Сохранённые решения общие для всех подключений.", flush=True)
        show_decisions()
    else:
        print("Расширенный режим выключен.", flush=True)
    if not scope:
        print("Таймер отключён профилем." if extended else "Профиль требует ручного подтверждения. Таймер отключён.", flush=True)
    elif remaining:
        minutes, seconds = divmod(remaining, 60)
        print(f"Осталось {minutes} мин {seconds:02d} с. Таймер общий для подключений к этой консоли.", flush=True)
    else:
        print("Таймер выключен.", flush=True)
    if scope:
        print(f"Таймер распространяется на следующие действия — {scope}.", flush=True)
    print("PowerShell и переключение окна всегда требуют отдельного согласия.", flush=True)


MAIN = ("Состояние и разрешения", "Расширенный режим", "Таймер", "История инструментов",
        "Вернуться к ручному режиму", "Закрыть меню")
TIMES = {900: "15 минут", 3600: "1 час", 10800: "3 часа", 18000: "5 часов"}
SHORTCUTS = {"2": 18000, "3": 900, "4": 3600, "5": 10800}
ARROWS = {"up": -1, "down": 1}
menu = None
selection = 0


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

    def enable(self):
        try:
            handle = wintypes.HANDLE(msvcrt.get_osfhandle(sys.stdout.fileno()))
            kernel = ctypes.windll.kernel32
            flags = wintypes.DWORD()
            self.vt = (kernel.GetConsoleMode(handle, ctypes.byref(flags)) and
                       kernel.SetConsoleMode(handle, flags.value | 5))
        except (OSError, ValueError, AttributeError):
            self.vt = False

    def clear(self):
        if self.rows and self.size == self.dimensions():
            print(f"\x1b[{self.rows}F" + "\x1b[2K\x1b[1E" * self.rows + f"\x1b[{self.rows}F", end="", flush=True)
        self.rows = 0

    def dimensions(self):
        if self.vt:
            try:
                return os.get_terminal_size(sys.stdout.fileno())
            except (OSError, ValueError):
                return None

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

    def choices(self, heading, options, index, back="назад"):
        lines = [*heading, ""]
        active = len(lines) + index
        lines.extend(("  > " if i == index else "    ") + label for i, label in enumerate(options))
        lines.extend(("", f"  ↑ ↓  выбор     Enter  подтвердить     Esc  {back}"))
        self.draw(lines, active)


panel = Panel()


def status_line():
    remaining = math.ceil(full_until - time.monotonic())
    label = "Расширенный режим" if extended else "Ручное подтверждение"
    if remaining > 0:
        label = "Расширенный режим" if extended else "Автоподтверждение"
        end = time.strftime("%H:%M:%S", time.localtime(time.time() + remaining))
        return f"{label}  ·  Таймер до {end}"
    return label + "  ·  Таймер выключен"


def idle():
    panel.draw(["", "  Terminal Hub  ·  " + status_line(), "  Ожидание запросов. Нажмите Enter, чтобы открыть меню."])


def close_menu():
    global menu, selection, pending_until, pending_extended
    panel.clear()
    menu, selection = None, 0
    pending_until, pending_extended = 0, False


def mode(full=False):
    global full_until, warned
    close_menu()
    warned = False
    full_until = time.monotonic() + duration if full and timer_scope() else 0
    ctypes.windll.kernel32.SetConsoleTitleW("Terminal Hub - local confirmations | " + status_line())
    audit(f"mode=full seconds={duration}" if full_until else "mode=extended" if extended else "mode=cautious")


def expired():
    mode()
    print("Срок автоподтверждения истёк.", flush=True)
    ctypes.windll.user32.MessageBeep(0x40)


def menu_content():
    if menu == "main":
        hint = (status_line(),
                "Уже включён. Посмотреть сохранённые разрешения." if extended else "Запомнить решения для отдельных запросов.",
                "Выбрать время автоподтверждения." if timer_scope() else "Таймер отключён в настройках профиля.",
                "Посмотреть, какие инструменты запрашивали на этом устройстве.",
                "Выключить таймер и удалить все сохранённые разрешения.",
                "Вернуться к ожиданию запросов.")[selection]
        return ["  Terminal Hub  ·  Меню", "  " + hint], MAIN
    if menu == "time":
        return ["  Как долго подтверждать автоматически?", "  " + timer_scope()], tuple(TIMES.values())
    if menu == "timer":
        return [f"  Включить таймер на {TIMES[duration]}?", "  " + timer_scope(),
                "  Для всех подключений к этому устройству."], ("Отмена", "Включить")
    return ["  Включить расширенный режим?", "  Вы сами выбираете, какие разрешения запомнить.",
            "  Они действуют для всех подключений до отзыва, даже после перезапуска."], ("Отмена", "Включить")


def change_menu(page):
    global menu, selection
    menu, selection = page, 0
    if menu:
        panel.choices(*menu_content(), selection)
    else:
        idle()


def apply_mode(remember):
    global extended
    close_menu()
    if remember:
        if not extended:
            extended = save_decisions(set())
            mode()
    else:
        mode(True)
    idle()


def navigate(key):
    global selection, duration
    if key in ARROWS:
        selection = min(len(menu_content()[1]) - 1, max(0, selection + ARROWS[key]))
        panel.choices(*menu_content(), selection)
    elif key == "\x1b" or (key == "\r" and menu in ("timer", "extended") and selection == 0):
        change_menu({"main": None, "timer": "time"}.get(menu, "main"))
    elif key == "\r":
        if menu == "time":
            duration = tuple(TIMES)[selection]
            change_menu("timer")
        elif menu in ("extended", "timer"):
            apply_mode(menu == "extended")
        elif selection == 1 and not extended:
            change_menu("extended")
        elif selection == 2 and timer_scope():
            change_menu("time")
        else:
            panel.clear()
            if selection in (0, 1, 2):
                show_scope()
            elif selection == 3:
                history()
            elif selection == 4:
                if revoke_all():
                    print("Ручной режим. Таймер выключен, сохранённые разрешения отозваны.", flush=True)
            change_menu(None)


def controls():
    global pending_until, duration, warned, pending_extended
    if revoked():
        if menu or pending_until or full_until or extended or (BASE / "extended-consent.json").exists():
            revoke_all()
            idle()
        clear_keys()
        return
    now = time.monotonic()
    if full_until and 0 < full_until - now <= 600 and not warned:
        warned = True
        try:
            (BASE / "warning.flag").touch()
        except OSError:
            pass
    if full_until and now >= full_until:
        expired()
        idle()
    if pending_until and now >= pending_until:
        close_menu()
        idle()
    while msvcrt.kbhit():
        k = read_keypress()
        if k == "1":
            revoke_all()
            idle()
        elif k in ("?", "7"):
            close_menu()
            if k == "7":
                history()
            else:
                show_scope()
            idle()
        elif k == "6" or k in SHORTCUTS:
            close_menu()
            if (k == "6" and extended) or (k in SHORTCUTS and not timer_scope()):
                show_scope()
                idle()
                continue
            pending_extended = k == "6"
            pending_until = time.monotonic() + ENTER_WINDOW
            if pending_extended:
                msg = ["Включить расширенный режим?", "Выбранные разрешения общие для всех подключений до отзыва."]
            else:
                duration = SHORTCUTS[k]
                msg = [f"Включить таймер на {TIMES[duration]} для всех подключений?", timer_scope()]
            panel.draw([*msg, "Enter — включить, Esc — отмена."])
        elif pending_until:
            if k == "\r" and time.monotonic() < pending_until:
                apply_mode(pending_extended)
            else:
                close_menu()
                idle()
        elif menu:
            navigate(k)
        elif k == "\r":
            change_menu("main")


def ask(item):
    close_menu()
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
    print("Запрошено действие", flush=True)
    for line in req["description"].split("\n"):
        print("  " + safe_text(line), flush=True)
    if req.get("scope") == "workspace_metadata":
        meta = req["metadata"]
        print("  Documents/Terminal Hub Workspace · " + meta["tool"] + " " + safe_text(meta["preview"]), flush=True)
    eligible = extended and can_remember(req)
    saved = decisions() if eligible else None
    try:
        key_id = decision_id(req) if saved is not None else None
    except (OSError, ValueError):
        key_id = None
    reuse = key_id is not None and key_id in saved
    delay = math.inf
    if req.get("manual") is False and time.monotonic() < full_until:
        delay = RESOURCE_APPROVE_AFTER if req.get("scope") == "resource_monitor" else AUTO_APPROVE_AFTER
    if target is not None:
        print("После подтверждения фокус может вернуться в исходное окно.", flush=True)
    options = ["Отклонить", "Разрешить один раз"]
    if key_id:
        options.append("Разрешить и запомнить")
    index = 0
    saving = False
    confirm_until = 0
    shortcut = None
    accepted = False
    auto_at = time.monotonic() + delay
    focus_warning = False

    def draw_request():
        if saving:
            panel.choices(["  Запомнить это действие с теми же параметрами?",
                           "  Для всех подключений до отзыва, даже после перезапуска."],
                          ("Отклонить", "Разрешить и запомнить"), index, "отклонить")
        else:
            heading = ["  Разрешить действие?"]
            if math.isfinite(auto_at):
                heading.append(f"  Автоподтверждение через {delay:g} с. Стрелки остановят отсчёт.")
            panel.choices(heading, options, index, "отклонить")

    if reuse:
        print("Найдено сохранённое разрешение для этого запроса.", flush=True)
    else:
        if target is not None and foreground_window() != target:
            auto_at = math.inf
            focus_warning = True
            print("Фокус изменился. Требуется ручное подтверждение.", flush=True)
        draw_request()
        clear_keys()
        if math.isfinite(auto_at):
            auto_at = time.monotonic() + delay
    while time.monotonic() < req["deadline"]:
        if revoked():
            revoke_all()
            reason = "revoked"
            break
        if reuse:
            if msvcrt.kbhit():
                if read_keypress() == "1":
                    revoke_all()
                reason = "denied"
                break
            reason = "remembered"
            accepted = True
            break
        if confirm_until and time.monotonic() >= confirm_until:
            confirm_until = 0
            shortcut = None
            draw_request()
        if msvcrt.kbhit():
            key = read_keypress()
            auto_at = math.inf
            if key == "1":
                revoke_all()
                reason = "revoked"
                break
            if key.lower() == "n" or key == "\x1b":
                reason = "denied"
                break
            if key == "2" or (key == "6" and key_id):
                index, saving = 0, False
                shortcut = key
                confirm_until = min(time.monotonic() + ENTER_WINDOW, req["deadline"])
                action = "разрешить один раз" if key == "2" else "запомнить до отзыва для всех подключений"
                panel.draw([f"Enter — {action}. Esc — отклонить."])
                continue
            if key == "\r":
                if shortcut and time.monotonic() < confirm_until:
                    reason = "save" if shortcut == "6" else "manual_2_enter"
                elif index == 0:
                    reason = "denied"
                    break
                elif index == 2:
                    saving, index = True, 0
                    draw_request()
                    continue
                else:
                    reason = "save" if saving else "manual"
            elif key.lower() == "y":
                reason = "manual"
            else:
                if key == "?":
                    panel.clear()
                    show_scope()
                if key in ARROWS and not shortcut:
                    limit = 1 if saving else len(options) - 1
                    index = min(limit, max(0, index + ARROWS[key]))
                else:
                    index, saving = 0, False
                confirm_until, shortcut = 0, None
                draw_request()
                continue
            accepted = target is None or restore_after_explicit_confirmation(target)
            if not accepted:
                reason = "focus_changed"
                panel.clear()
                print("Не удалось вернуть фокус исходному окну. Ввод отменён.", flush=True)
            break
        if full_until and time.monotonic() >= full_until:
            expired()
            auto_at = math.inf
            confirm_until, shortcut = 0, None
            draw_request()
        if target is not None and not focus_warning and foreground_window() != target:
            auto_at = math.inf
            focus_warning = True
            panel.clear()
            print("Фокус изменился. Требуется ручное подтверждение.", flush=True)
            confirm_until, shortcut = 0, None
            draw_request()
        if time.monotonic() >= auto_at and time.monotonic() < full_until:
            reason = "resources" if req.get("scope") == "resource_monitor" else "full"
            accepted = True
            break
        time.sleep(0.01)
    panel.clear()
    if accepted and revoked():
        revoke_all()
        accepted = False
        reason = "revoked"
    if accepted and reason == "save" and time.monotonic() < req["deadline"]:
        if decisions() != saved or not save_decisions(saved | {key_id}):
            reason = "manual"
            print("Разрешение действует один раз.", flush=True)
        elif revoked() or time.monotonic() >= req["deadline"]:
            revoke_all()
            accepted = False
            reason = "revoked"
    if not reuse:
        clear_keys()
    item["accepted"] = accepted and time.monotonic() < req["deadline"]
    item["done"].set()
    audit("approval=" + ("allowed" if item["accepted"] else "blocked") + " reason=" + reason)
    if item["accepted"]:
        outcome = {"remembered": "РАЗРЕШЕНО ПО СОХРАНЁННОМУ РЕШЕНИЮ", "save": "РАЗРЕШЕНО И ЗАПОМНЕНО",
                   "resources": "РАЗРЕШЕНО ПО ТАЙМЕРУ", "full": "РАЗРЕШЕНО ПО ТАЙМЕРУ"}.get(reason, "РАЗРЕШЕНО ОДИН РАЗ")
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
    with Listener(PIPE, family="AF_PIPE", authkey=read_key(create=True)) as listener:
        threading.Thread(target=serve, args=(listener, requests), daemon=True).start()
        clear_keys()
        panel.enable()
        restore_extended()
        mode()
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
    elif "--self-test" in sys.argv:
        assert metadata_valid({"tool": "list_files", "preview": "{}"})
        assert not metadata_valid({"tool": "read_file", "preview": "{}"})
        now = time.monotonic()
        assert request_valid({"issued": now, "deadline": now+29, "description": "test"})
        assert not request_valid({"issued": now-40, "deadline": now-10, "description": "test"})
        assert not request_valid({"issued": now, "deadline": now+60, "description": "test"})
        assert not request_valid({"issued": now, "deadline": now+20, "description": ""})
        assert "\\u001b" in safe_text("\x1b")
        print("Consent validation tests passed")
    else:
        main()
