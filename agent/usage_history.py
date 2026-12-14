"""Локальная история названий инструментов. Журналы не предоставляют прав."""
import re


_JOB = rb"(?:[a-fA-F0-9-]{36}|unknown)"
_EVENT = re.compile(
    rb"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z "
    rb"([a-zA-Z0-9_.-]+(?:/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+)?) "
    rb"(?:started " + _JOB + rb"|finished " + _JOB +
    rb" (?:ok|timeout|permission|missing|process|network|tool_error) elapsed_ms=\d+)\r?\n?"
)
_WORKSPACE = {
    "call_local_mcp/codex/file_info",
    "call_local_mcp/codex/list_files",
    "call_local_mcp/codex/search_files",
}
# Только подписи для известных прежних подключений. Прав этот список не даёт.
_LEGACY = {
    "call_local_mcp/browseros-neo/snapshot",
    "call_local_mcp/browseros-neo/tabs",
    "call_local_mcp/yandex-mail/check_connection",
    *(f"call_local_mcp/telegram/{tool}" for tool in
      ("check", "dialogs", "info", "join", "me", "messages", "search", "send")),
}


def _group(name, policy):
    actions = policy.get("actions", [])
    if name in ("unknown", "call_local_mcp"):
        return None
    if "/" in name:
        action, source, tool = name.split("/")
        if (action != "call_local_mcp" or action not in actions or
                tool not in policy.get("localTools", {}).get(source, [])):
            return None
    elif name in policy.get("diagnostics", []):
        return "Без повторного согласия"
    elif name not in actions:
        return None
    elif name == "list_local_mcp":
        return "Без повторного согласия"
    if (name in _WORKSPACE and policy.get("rememberMetadata") is True
            and policy.get("rememberWorkspace") is False):
        return "Можно запомнить в расширенном режиме только для встроенной папки Codex"
    delay = policy.get("resourceMonitorAutoApproveMs")
    if name == "resource_monitor" and type(delay) is int and 3000 <= delay <= 10000:
        return "Можно запомнить в расширенном режиме для сводки CPU, GPU и памяти"
    return "По обычным правилам профиля"


def show_history(base, policy):
    print("Запросы инструментов из сохранённых журналов этого устройства")
    names = set()
    for filename in ("agent.log", "agent.log.old"):
        try:
            with (base / filename).open("rb") as stream:
                for index, line in enumerate(stream):
                    if index == 0:
                        line = line.removeprefix(b"\xef\xbb\xbf")
                    match = _EVENT.fullmatch(line)
                    if match:
                        names.add(match[1].decode("ascii"))
        except FileNotFoundError:
            print(f"  {filename} отсутствует")
        except OSError:
            print(f"  Не удалось прочитать {filename}")

    groups = {}
    for name in sorted(names):
        groups.setdefault(_group(name, policy), []).append(name)
    for title, tools in groups.items():
        if title:
            print(title)
            for tool in tools:
                print(f"  {tool}")
    unavailable = groups.get(None, [])
    known = [tool for tool in unavailable if tool in _LEGACY]
    if known:
        print("Недоступны в действующем профиле")
        for tool in known:
            print(f"  {tool}")
    if len(unavailable) > len(known):
        print(f"Недоступных или неопределённых названий скрыто — {len(unavailable) - len(known)}")
    if not names:
        print("Записей об инструментах нет.")
    print("Просмотр истории не меняет разрешения.")
