# Демо: Передаёт действия ввода в Windows: готовит события клавиатуры и мыши и работает с выбранным окном.
"""Локальное подтверждение и действия на основном экране Windows."""
import base64
import ctypes
from ctypes import wintypes
import io
import json
import sys
import time


# Окно показывает конкретное действие и запрашивает разовое разрешение.
from consent_terminal import METADATA_DESCRIPTION, RESOURCE_DESCRIPTION, confirm, foreground_window, is_confirmation_window

USER32 = ctypes.WinDLL("user32", use_last_error=True)
USER32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
USER32.GetWindowThreadProcessId.restype = wintypes.DWORD


class MouseInput(ctypes.Structure):
    _fields_ = [("x", wintypes.LONG), ("y", wintypes.LONG),
                ("data", wintypes.DWORD), ("flags", wintypes.DWORD),
                ("time", wintypes.DWORD), ("extra", ctypes.c_size_t)]


class KeyboardInput(ctypes.Structure):
    _fields_ = [("vk", wintypes.WORD), ("scan", wintypes.WORD),
                ("flags", wintypes.DWORD), ("time", wintypes.DWORD), ("extra", ctypes.c_size_t)]


class InputData(ctypes.Union):
    _fields_ = [("mouse", MouseInput), ("keyboard", KeyboardInput)]


class Input(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("data", InputData)]


USER32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(Input), ctypes.c_int]
USER32.SendInput.restype = wintypes.UINT

KEY_UP = 2
UNICODE = 4
EXTENDED = 1
ALIASES = {"control": "ctrl", "escape": "esc", "return": "enter",
           "windows": "winleft", "win": "winleft", "super": "winleft",
           "pgup": "pageup", "pgdn": "pagedown", "del": "delete", "ins": "insert"}
EXTENDED_KEYS = {0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,
                 0x2C, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0x6F, 0x90, 0xA3, 0xA5}


# Демо: На вход получает «hwnd». Внутри обращается к «DWORD», «GetWindowThreadProcessId», «byref». Возвращает ответ месту вызова.
def identity(hwnd):
    pid = wintypes.DWORD()
    thread = USER32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return hwnd, pid.value, thread


# Демо: На вход получает «vk», «scan», «flags». Внутри обращается к «Input», «InputData», «KeyboardInput». Возвращает ответ месту вызова.
def input_event(vk, scan=0, flags=0):
    return Input(1, InputData(keyboard=KeyboardInput(vk, scan, flags, 0, 0)))


# Демо: На вход получает «target», «events». Внутри обращается к «SendInput», «ValueError», «identity».
def send_keyboard(target, events):
    if identity(foreground_window()) != target:
        raise ValueError("Активное окно изменилось. Повторите команду для нужного окна.")
    batch = (Input * len(events))(*events)
    sent = USER32.SendInput(len(batch), batch, ctypes.sizeof(Input))
    if sent == len(batch):
        return
    held = []
    for event in events[:sent]:
        data = event.data.keyboard
        if data.flags & KEY_UP:
            held.pop()
        else:
            held.append(data)
    if held:
        release = [input_event(data.vk, data.scan, data.flags | KEY_UP) for data in reversed(held)]
        USER32.SendInput(len(release), (Input * len(release))(*release), ctypes.sizeof(Input))
    raise ValueError("Windows отклонила клавиатурный ввод. Проверьте уровень прав окна.")


# Демо: На вход получает «keys». Внутри обращается к «any», «ValueError», «ord». Возвращает ответ месту вызова.
def key_events(keys):
    from pyautogui._pyautogui_win import keyboardMapping

    codes = [ord(key.upper()) if len(key) == 1 else keyboardMapping.get(key) for key in keys]
    if any(code is None for code in codes) or len(set(codes)) != len(codes):
        raise ValueError("Неизвестная или повторяющаяся клавиша.")
    down = [(code, EXTENDED if code in EXTENDED_KEYS else 0) for code in codes]
    return ([input_event(code, flags=flags) for code, flags in down]
            + [input_event(code, flags=flags | KEY_UP) for code, flags in reversed(down)])


# Демо: На вход получает «text». Внутри обращается к «from_bytes», «extend», «replace». Возвращает ответ месту вызова.
def text_events(text):
    events = []
    raw = text.replace("\r\n", "\n").replace("\r", "\n").encode("utf-16-le")
    for i in range(0, len(raw), 2):
        unit = int.from_bytes(raw[i:i + 2], "little")
        vk = {9: 0x09, 10: 0x0D}.get(unit, 0)
        flags = 0 if vk else UNICODE
        scan = 0 if vk else unit
        events.extend((input_event(vk, scan, flags), input_event(vk, scan, flags | KEY_UP)))
    return events


# Демо: На вход получает «request». Внутри обращается к «SetProcessDPIAware», «foreground_window», «sleep». Возвращает ответ месту вызова.
def main(request):
    user32 = ctypes.windll.user32
    # Используем реальные координаты экрана при включённом масштабировании Windows.
    user32.SetProcessDPIAware()
    action = request["action"]
    args = request["args"]
    # Запоминаем активное окно до диалога, чтобы не ввести текст в другое окно.
    target = foreground_window()
    description = request["description"]
    if action == "approve_metadata":
        if (description != METADATA_DESCRIPTION or not isinstance(args, dict)
                or not confirm(description, manual=True, scope="workspace_metadata", metadata=args)):
            raise ValueError("Запрос метаданных не разрешён.")
        return "Разрешено"
    if action == "approve_resources":
        if args != {} or description != RESOURCE_DESCRIPTION or not confirm(description, scope="resource_monitor"):
            raise ValueError("Сводка ресурсов не разрешена.")
        return "Разрешено"
    keyboard_action = action in ("keys", "text")
    if keyboard_action and (not target or is_confirmation_window(target)):
        raise ValueError("Keyboard target is the confirmation console or is unavailable.")
    manual = action == "approve_manual"
    if keyboard_action:
        window = identity(target)
        if action == "keys":
            keys = [ALIASES.get(key.lower(), key.lower()) for key in args["keys"]]
            events = key_events(keys)
            manual = bool({"winleft", "winright"} & set(keys) and "r" in keys)
        else:
            events = text_events(args["text"])
    if not confirm(description, target if keyboard_action else None, manual=manual):
        raise ValueError("Действие не разрешено.")
    # Для запроса только на согласие больше ничего не выполняем.
    if action in ("approve", "approve_manual"):
        return "Разрешено"
    if keyboard_action:
        time.sleep(0.1)
        send_keyboard(window, events)
        return "Выполнено"

    import pyautogui
    from PIL import ImageGrab

    # Даём диалогу исчезнуть и рабочему столу восстановить фокус.
    time.sleep(0.25)
    # Сжимаем снимок в JPEG и кодируем байты для передачи в JSON.
    if action == "screen":
        image = ImageGrab.grab().convert("RGB")
        encoded = io.BytesIO()
        image.save(encoded, format="JPEG", quality=78)
        return {"width": image.width, "height": image.height,
                "data": base64.b64encode(encoded.getvalue()).decode("ascii")}
    # Мышь работает в координатах основного экрана; выход за границы запрещён.
    if action in ("click", "scroll"):
        x, y = args["x"], args["y"]
        if not pyautogui.onScreen(x, y):
            raise ValueError("Координаты вне основного экрана.")
        if action == "click":
            pyautogui.click(x, y, clicks=args["count"], interval=0.1, button=args["button"])
        else:
            pyautogui.scroll(args["steps"], x=x, y=y)
    else:
        raise ValueError("Неизвестное действие.")
    return "Выполнено"


# Читаем один JSON-запрос из stdin и возвращаем результат или ошибку в stdout.
if __name__ == "__main__":
    try:
        print(json.dumps(main(json.loads(sys.stdin.buffer.read())), ensure_ascii=True))
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=True))
        sys.exit(1)
