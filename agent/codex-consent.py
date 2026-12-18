# Демо: Получает данные запроса к рабочей папке и передаёт агенту решение. Сам файл по этому запросу не читает и не записывает.
import json
import os
from pathlib import Path
import re
import socket
import sys
import tempfile
import time

WORKSPACE = Path(os.environ["USERPROFILE"]) / "Documents" / "Terminal Hub Workspace"
GRANT = Path(os.environ["LOCALAPPDATA"]) / "TerminalHub" / "codex-workspace-grant.json"


# Демо: На вход получает «digest», «tools». Внутри обращается к «gethostname», «list». Возвращает ответ месту вызова.
def scope(digest, tools):
    return {"version": 1, "device": socket.gethostname(), "workspace": str(WORKSPACE),
            "tools": list(tools), "implementation": digest}


# Демо: На вход получает «expected». Внутри обращается к «open», «read», «loads». Возвращает ответ месту вызова.
def remembered(expected):
    try:
        with GRANT.open("rb") as stream:
            data = stream.read(4097)
        return len(data) <= 4096 and json.loads(data) == expected
    except (OSError, ValueError, UnicodeError):
        return False


# Демо: На вход получает «expected». Внутри обращается к «mkdir», «NamedTemporaryFile», «Path».
def remember(expected):
    GRANT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=GRANT.parent, delete=False) as tmp:
        temp_path = Path(tmp.name)
    try:
        temp_path.write_text(json.dumps(expected), encoding="utf-8")
        os.replace(temp_path, GRANT)
    finally:
        temp_path.unlink(missing_ok=True)


# Демо: На вход получает «tool», «preview», «can_remember». Внутри обращается к «Tk», «title», «attributes». Возвращает ответ месту вызова.
def ask(tool, preview, can_remember):
    import tkinter as tk
    from tkinter import ttk

    result = "deny"
    root = tk.Tk()
    root.title("Terminal Hub · разрешение на AR")
    root.attributes("-topmost", True)
    frame = ttk.Frame(root, padding=16)
    frame.pack(fill="both", expand=True)
    ttk.Label(frame, text=f"Запрос Codex · {tool}", font=("Segoe UI", 12, "bold")).pack(anchor="w")
    ttk.Label(frame, text=str(WORKSPACE), wraplength=600).pack(anchor="w", pady=(6, 8))
    details = tk.Text(frame, height=5, width=75, wrap="word")
    details.insert("1.0", preview)
    details.configure(state="disabled")
    details.pack(fill="x")
    ttk.Label(frame, wraplength=600, justify="left", text=(
        "«Запомнить для папки» разрешает просмотр списка и свойств файлов, поиск по имени, "
        "чтение текста и изображений, создание папок, запись и правку файлов. "
        "Следующие запросы к этой папке будут одобряться через 100 мс."
    )).pack(anchor="w", pady=12)
    buttons = ttk.Frame(frame)
    buttons.pack(anchor="e")

    # Демо: На вход получает «value». Внутри обращается к «destroy».
    def choose(value):
        nonlocal result
        result = value
        root.destroy()

    for title, value in [("Разрешить один раз", "once"), ("Запомнить для папки", "remember"), ("Отмена", "deny")]:
        if value == "remember" and not can_remember:
            continue
        button = ttk.Button(buttons, text=title, command=lambda v=value: choose(v))
        button.pack(side="left", padx=4)
    button.focus_set()
    root.protocol("WM_DELETE_WINDOW", lambda: choose("deny"))
    root.bind("<Escape>", lambda _: choose("deny"))
    root.after(30000, lambda: choose("deny"))
    root.mainloop()
    return result


# Демо: Получает сведения о запросе к рабочей папке и возвращает решение. Файл здесь не читается и не изменяется.
def authorize(request):
    tool = request.get("tool")
    preview = request.get("preview")
    digest = request.get("implementation")
    tools = request.get("allowed")
    can_remember = request.get("rememberWorkspace") is True
    if (not isinstance(tools, list) or tool not in tools or not isinstance(preview, str) or len(preview) > 2000
            or not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest)):
        return False
    expected = scope(digest, tools)
    if can_remember and remembered(expected):
        time.sleep(0.1)
        return remembered(expected)
    choice = ask(tool, preview, can_remember)
    if choice == "remember" and can_remember:
        remember(expected)
    return choice == "once" or (can_remember and choice == "remember")


if __name__ == "__main__":
    if sys.argv[1:] == ["--forget"]:
        GRANT.unlink(missing_ok=True)
        print("Сохранённое разрешение отозвано.")
    elif len(sys.argv) == 1:
        sys.exit(0 if authorize(json.load(sys.stdin.buffer)) else 1)
    else:
        sys.exit(2)
