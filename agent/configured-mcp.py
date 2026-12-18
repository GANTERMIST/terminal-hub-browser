# Демо: Читает список подключений из локальной конфигурации и печатает имена включённых MCP-серверов. Не запускает эти серверы.
import json
import os
from pathlib import Path
import tomllib

config = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")) / "config.toml"
servers = tomllib.loads(config.read_text(encoding="utf-8-sig")).get("mcp_servers", {})
print(json.dumps(sorted(name for name, entry in servers.items() if entry.get("enabled", True))))
