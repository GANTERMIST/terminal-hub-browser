# Демо: Проверяет обработку решений, восстановление настроек после запуска и поведение при ошибках.
"""Проверки сохранения режима и разовых запросов на временном профиле."""
import unittest
from pathlib import Path
from unittest.mock import patch

import consent_terminal_test as console_tests


# Демо: На вход получает «tool», «preview». Внутри обращается к «dict». Возвращает ответ месту вызова.
def metadata(tool="list_files", preview='{"path":"folder"}'):
    return dict(scope="workspace_metadata", metadata={"tool": tool, "preview": preview},
                manual=True, target=None, description="Метаданные рабочей папки Codex")


class ExtendedConsentTest(unittest.TestCase):
    # Используем те же тестовые часы и клавиатуру без повторного запуска базового набора.
    advance = console_tests.ConsentTerminalTest.advance
    controls = console_tests.ConsentTerminalTest.controls
    ask = console_tests.ConsentTerminalTest.ask
    ask_resources = console_tests.ConsentTerminalTest.ask_resources

    # Демо: Готовит начальное состояние для каждой отдельной проверки.
    def setUp(self):
        console_tests.ConsentTerminalTest.setUp(self)
        self.state = self.console.MODE_FILE

    # Демо: Проверка «test_default_matches_preview15». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertFalse», «restore_mode», «assertEqual».
    def test_default_matches_preview15(self):
        self.assertFalse(self.state.exists())
        self.console.restore_mode()
        self.assertEqual(self.console.approval_mode, "auto")
        self.assertFalse(self.ask(manual=True))

    # Демо: Меняем режим консоли и проверяем, что после её перезапуска читается прежний выбор.
    def test_choices_survive_restart(self):
        for key, mode in (("1", "manual"), ("2", "auto"), ("1", "manual")):
            self.controls(key)
            self.assertEqual(self.console.load_mode(), mode)
            self.assertEqual(self.console.json.loads(self.state.read_bytes()), {"mode": mode})
            self.console.approval_mode = None
            self.console.restore_mode()
            self.assertEqual(self.console.approval_mode, mode)

    # Демо: Проверка «test_enable_auto_during_request_until_revoked». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «assertTrue», «assertEqual».
    def test_enable_auto_during_request_until_revoked(self):
        self.controls("1")
        self.assertTrue(self.ask("2", manual=False))
        self.assertEqual(self.console.load_mode(), "auto")
        self.assertTrue(self.ask(manual=False))
        self.assertTrue(self.ask(manual=False))
        self.console.approval_mode = None
        self.console.restore_mode()
        self.assertTrue(self.ask(manual=False))
        self.assertFalse(self.ask(manual=True))
        self.controls("1")
        self.console.restore_mode()
        self.assertFalse(self.ask(manual=False))

    # Демо: Проверка «test_broken_state_does_not_authorize». Подставляет тестовые данные и сверяет ожидаемое поведение через «write_bytes», «restore_mode», «assertEqual».
    def test_broken_state_does_not_authorize(self):
        for value in (b"", b"\xff", b"{", b"[]", b'{"extended":true}', b"x" * 100_000,
                      b'{"mode":"auto","extra":1}', b'{"mode":1}', b'{"mode":"AUTO"}'):
            self.state.write_bytes(value)
            self.console.restore_mode()
            self.assertEqual(self.console.approval_mode, "manual")
            self.assertFalse(self.ask(manual=False))

    # Демо: Проверка «test_permission_error_requires_manual_answer». Подставляет тестовые данные и сверяет ожидаемое поведение через «object», «assertEqual», «load_mode».
    def test_permission_error_requires_manual_answer(self):
        with patch.object(Path, "open", side_effect=PermissionError):
            self.assertEqual(self.console.load_mode(), "manual")

    # Демо: Проверка «test_failed_save_preserves_prior_mode». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «read_bytes», «assertEqual».
    def test_failed_save_preserves_prior_mode(self):
        self.controls("1")
        before = self.state.read_bytes()
        with patch.object(self.console.os, "replace", side_effect=OSError):
            self.assertFalse(self.console.set_mode("auto"))
        self.assertEqual(self.console.approval_mode, "manual")
        self.assertEqual(self.state.read_bytes(), before)
        self.assertEqual(list(self.base.glob("*.tmp")), [])

    # Демо: Проверка «test_revoke_has_priority». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «assertEqual», «assertFalse».
    def test_revoke_has_priority(self):
        self.controls("2")
        self.console.revoked.return_value = True
        for name in ("revoke.flag", "enable-auto.flag"):
            (self.base / name).touch()
        self.assertEqual(self.console.process_signals(), "revoked")
        self.assertEqual(self.console.load_mode(), "manual")
        self.assertFalse((self.base / "enable-auto.flag").exists())
        self.assertFalse((self.base / "revoke.flag").exists())

    # Демо: Проверка «test_failed_revoke_does_not_lose_signal». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «touch», «object».
    def test_failed_revoke_does_not_lose_signal(self):
        self.controls("2")
        self.console.revoked.return_value = True
        flag = self.base / "revoke.flag"
        flag.touch()
        with patch.object(self.console, "save_mode", side_effect=OSError):
            self.assertEqual(self.console.process_signals(), "revoked")
            self.assertEqual(self.console.approval_mode, "manual")
            self.assertTrue(flag.exists())

    # Демо: Проверка «test_enable_signal_consumed_once». Подставляет тестовые данные и сверяет ожидаемое поведение через «touch», «assertEqual», «assertIsNone».
    def test_enable_signal_consumed_once(self):
        flag = self.base / "enable-auto.flag"
        flag.touch()
        self.assertEqual(self.console.process_signals(), "enabled")
        self.assertEqual(self.console.load_mode(), "auto")
        self.assertIsNone(self.console.process_signals())

    # Демо: Проверка «test_legacy_state_does_not_override_manual». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «write_text», «restore_mode».
    def test_legacy_state_does_not_override_manual(self):
        self.controls("1")
        (self.base / "extended-consent.json").write_text('{"extended":true}')
        self.console.restore_mode()
        self.assertFalse(self.ask(manual=False))
        self.assertFalse(self.ask(fields=metadata()))

    # Демо: Проверка «test_once_is_still_once». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «assertTrue», «assertFalse».
    def test_once_is_still_once(self):
        self.controls("2")
        self.assertTrue(self.ask("Y", fields=metadata()))
        self.assertFalse(self.ask(fields=metadata()))
        self.assertEqual(self.console.load_mode(), "auto")

    # Демо: Проверка «test_supported_metadata_requests_are_exact». Подставляет тестовые данные и сверяет ожидаемое поведение через «dumps», «assertTrue», «ask».
    def test_supported_metadata_requests_are_exact(self):
        for tool, args in (("list_files", {}), ("file_info", {"path": "папка\\отчёт.txt"}),
                           ("list_files", {"path":"."}), ("search_files", {"query": "Отчёт 12"})):
            preview = self.console.json.dumps(args, ensure_ascii=False, separators=(",", ":"))
            self.assertTrue(self.ask("Y", fields=metadata(tool, preview)))

    # Демо: Проверка «test_other_tools_cannot_use_metadata». Подставляет тестовые данные и сверяет ожидаемое поведение через «clear», «assertFalse», «ask».
    def test_other_tools_cannot_use_metadata(self):
        for tool in ("read_file", "view_image", "create_directory", "write_file", "apply_patch", "run_command",
                     "file_info ", "constructor"):
            self.keys.clear()
            self.assertFalse(self.ask("Y", fields=metadata(tool)))

    # Демо: Проверка «test_metadata_preview_rejects_unsafe_paths». Подставляет тестовые данные и сверяет ожидаемое поведение через «dumps», «clear», «assertFalse».
    def test_metadata_preview_rejects_unsafe_paths(self):
        for path in ("", 1, None, "..", "../x", "a/../b", "c:\\x", "\\\\host\\file", "a//b", "a\\",
                     "foo.", "foo ", "aux.txt", "CON", "LPT².txt", "dir/com1", "a\nb", "a:b", "a"*102, "abc/"*60+"x"):
            preview = self.console.json.dumps({"path": path}, ensure_ascii=False, separators=(",", ":"))
            for tool in ("list_files", "file_info"):
                self.keys.clear()
                self.assertFalse(self.ask("Y", fields=metadata(tool, preview)), repr(path))

    # Демо: Проверка «test_metadata_query_is_bounded». Подставляет тестовые данные и сверяет ожидаемое поведение через «dumps», «clear», «assertFalse».
    def test_metadata_query_is_bounded(self):
        for q in (0, None, "", "  ", "a\nb", "\x1b", "\u202e", "\u0085", "\u2028", "\udfff", "x"*129):
            preview = self.console.json.dumps({"query": q}, ensure_ascii=False, separators=(",", ":"))
            self.keys.clear()
            self.assertFalse(self.ask("Y", fields=metadata("search_files", preview)))

    # Демо: Проверка «test_scope_cannot_change_manual_requirement». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «clear», «assertFalse».
    def test_scope_cannot_change_manual_requirement(self):
        self.controls("2")
        for patch_value in ({"target": 222}, {"manual": False}, {"scope": None}, {"description": "Другое"},
                            {"metadata": {}}, {"other": True}):
            self.keys.clear()
            self.assertFalse(self.ask("Y", fields=metadata() | patch_value))

    # Демо: Проверка «test_ipc_requires_metadata_reply_and_sends_exact_arguments». Подставляет тестовые данные и сверяет ожидаемое поведение через «metadata», «object», «assertFalse».
    def test_ipc_requires_metadata_reply_and_sends_exact_arguments(self):
        c = self.console
        req = metadata()
        with patch.object(c, "available", return_value=True), patch.object(c, "Client") as client:
            conn = client.return_value.__enter__.return_value
            conn.poll.return_value = True
            for reply in (b"no", b"yes", b"resources_yes", b"metadata_yes"):
                conn.recv_bytes.return_value = reply
                self.assertEqual(c.confirm(**req), reply == b"metadata_yes")
                sent = c.json.loads(conn.send_bytes.call_args.args[0])
                self.assertTrue(c.request_valid(sent))
                self.assertEqual(sent["metadata"], req["metadata"])
            self.assertFalse(c.confirm("Обычный запрос", manual=True))
            self.assertFalse(c.confirm(c.RESOURCE_DESCRIPTION, scope="resource_monitor"))

    # Демо: Проверка «test_invalid_metadata_is_rejected_even_with_one_time_consent». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «assertFalse», «clear».
    def test_invalid_metadata_is_rejected_even_with_one_time_consent(self):
        self.controls("2")
        for preview in ('{"path":"../test"}', '{"path":"C:/test"}', '{"path":"CON"}',
                        '{"path":"a","path":"b"}', '{"path":"a","extra":true}', '[]', 'bad'):
            self.assertFalse(self.ask("Y", fields=metadata(preview=preview)))
            self.keys.clear()


if __name__ == "__main__":
    unittest.main()
