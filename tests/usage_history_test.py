# Демо: Проверяет, как повторные записи объединяются и отображаются в локальной истории.
"""Проверки просмотра истории на синтетических журналах во временной папке."""
import io
import sys
import unittest
from contextlib import redirect_stdout
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agent"))
from usage_history import show_history


STAMP = "2026-12-15T09:25:33.123Z"
JOB = "12345678-1234-1234-1234-123456789abc"


# Демо: На вход получает «name», «result». Возвращает ответ месту вызова.
def event(name, result=None):
    suffix = f"finished {JOB} {result} elapsed_ms=200" if result else f"started {JOB}"
    return f"{STAMP} {name} {suffix}\r\n".encode()


class HistoryTest(unittest.TestCase):
    # Демо: Готовит начальное состояние для каждой отдельной проверки.
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.log = self.base / "agent.log"
        self.old = self.base / "agent.log.old"
        self.policy = dict(diagnostics=["uptime"], rememberWorkspace=False, rememberMetadata=True,
                           resourceMonitorAutoApproveMs=3000,
                           actions=["call_local_mcp", "resource_monitor", "list_local_mcp", "powershell_run"],
                           localTools={"codex": ["list_files", "file_info", "search_files", "write_file"]})

    # Демо: Этот блок вызывается без входных данных. Внутри обращается к «deepcopy», «StringIO», «assertEqual». Возвращает ответ месту вызова.
    def render(self):
        original = deepcopy(self.policy)
        output = io.StringIO()
        with redirect_stdout(output):
            show_history(self.base, self.policy)
        self.assertEqual(self.policy, original)
        return output.getvalue()

    # Демо: Готовим журнал с повторами и проверяем, что одинаковый инструмент показан в своей группе один раз.
    def test_groups_duplicates_and_read_only(self):
        self.log.write_bytes(b"\xef\xbb\xbf" + event("list_local_mcp") + event("uptime") +
                             event("powershell_run", "permission") + event("resource_monitor"))
        self.old.write_bytes(event("uptime", "ok") + event("resource_monitor") + b"".join(
            event(f"call_local_mcp/codex/{name}") for name in self.policy["localTools"]["codex"]))
        before = {p: p.read_bytes() for p in self.base.iterdir()}
        output = self.render()
        self.assertEqual(output, self.render())
        self.assertEqual(before, {p: p.read_bytes() for p in self.base.iterdir()})
        self.assertEqual(output.count("uptime"), 1)
        self.assertEqual(output.count("resource_monitor"), 1)
        self.assertIn("Без повторного согласия\n  list_local_mcp\n  uptime\n", output)
        self.assertIn("Разрешены профилем; подтверждение зависит от режима консоли\n  call_local_mcp/codex/file_info\n"
                      "  call_local_mcp/codex/list_files\n  call_local_mcp/codex/search_files\n", output)
        self.assertIn("  powershell_run\n  resource_monitor\n", output)
        self.assertIn("  call_local_mcp/codex/write_file\n  powershell_run\n", output)
        self.assertNotIn(JOB, output)
        self.assertNotIn(STAMP, output)

    # Демо: Проверка «test_untrusted_lines_are_not_printed». Подставляет тестовые данные и сверяет ожидаемое поведение через «write_bytes», «render», «assertIn».
    def test_untrusted_lines_are_not_printed(self):
        self.log.write_bytes(event("uptime").rstrip() + b" secret\n" + b"\xff" + event("uptime") +
                             event("uptime", "secret") + event("uptime", "ok").replace(b"=200", b"=secret") +
                             event("powershell_run --secret") + event("secret") + event("unknown") +
                             event("call_local_mcp") + event("call_local_mcp/secret/file_info") +
                             event("call_local_mcp/codex/secret") + event("other/codex/list_files"))
        (self.base / "agent.log.1").write_bytes(event("uptime"))
        output = self.render()
        for forbidden in ("secret", "uptime", "powershell_run", "unknown", "call_local_mcp", "list_files", JOB):
            self.assertNotIn(forbidden, output)
        self.assertIn("Недоступных или неопределённых названий скрыто — 6", output)

    # Демо: Проверка «test_removed_actions_are_hidden». Подставляет тестовые данные и сверяет ожидаемое поведение через «write_bytes», «render», «assertIn».
    def test_removed_actions_are_hidden(self):
        self.policy["actions"] = []
        self.log.write_bytes(event("call_local_mcp/codex/file_info") + event("resource_monitor") +
                             event("list_local_mcp"))
        output = self.render()
        self.assertIn("Недоступных или неопределённых названий скрыто — 3", output)
        self.assertNotIn("Можно запомнить", output)
        self.assertNotIn("Без повторного согласия", output)

    # Демо: Проверка «test_profile_controls_labels». Подставляет тестовые данные и сверяет ожидаемое поведение через «write_bytes», «assertIn», «assertNotIn».
    def test_profile_controls_labels(self):
        self.log.write_bytes(event("resource_monitor") + event("call_local_mcp/codex/file_info"))
        self.policy["rememberWorkspace"] = True
        for delay in (2999, 10001, 4000.0, None, "4000"):
            self.policy["resourceMonitorAutoApproveMs"] = delay
            self.assertNotIn("Можно запомнить", self.render())
        self.policy["resourceMonitorAutoApproveMs"] = 10000
        self.assertIn("зависит от режима консоли\n  call_local_mcp/codex/file_info\n  resource_monitor", self.render())
        self.assertNotIn("для встроенной папки", self.render())
        self.policy["rememberWorkspace"] = False
        self.policy.pop("rememberMetadata")
        self.assertNotIn("для встроенной папки", self.render())

    # Демо: Проверка «test_former_integrations_are_classified_by_current_policy». Подставляет тестовые данные и сверяет ожидаемое поведение через «write_bytes», «render», «assertIn».
    def test_former_integrations_are_classified_by_current_policy(self):
        name = "call_local_mcp/telegram/dialogs"
        self.log.write_bytes(event(name) + event(name + "_secret"))
        output = self.render()
        self.assertIn("Недоступны в действующем профиле\n  " + name, output)
        self.assertNotIn("secret", output)
        self.policy["localTools"]["telegram"] = ["dialogs"]
        output = self.render()
        self.assertIn("зависит от режима консоли\n  " + name, output)
        self.assertNotIn("Недоступны в действующем профиле", output)

    # Демо: Проверка «test_missing_files». Подставляет тестовые данные и сверяет ожидаемое поведение через «render», «assertIn», «assertEqual».
    def test_missing_files(self):
        output = self.render()
        self.assertIn("agent.log отсутствует", output)
        self.assertIn("agent.log.old отсутствует", output)
        self.assertIn("Записей об инструментах нет", output)
        self.assertEqual(list(self.base.iterdir()), [])

    # Демо: Проверка «test_locked_log_preserves_other_log». Подставляет тестовые данные и сверяет ожидаемое поведение через «write_bytes», «assertIn», «assertNotIn».
    def test_locked_log_preserves_other_log(self):
        self.old.write_bytes(event("uptime", "timeout").rstrip())
        original = Path.open

        # Демо: На вход получает «path». Внутри обращается к «original», «PermissionError». Возвращает ответ месту вызова.
        def open_file(path, *args, **kwargs):
            if path == self.log:
                raise PermissionError("secret")
            return original(path, *args, **kwargs)

        with patch.object(Path, "open", open_file):
            output = self.render()
        self.assertIn("Не удалось прочитать agent.log", output)
        self.assertIn("uptime", output)
        self.assertNotIn("secret", output)


if __name__ == "__main__":
    unittest.main()
