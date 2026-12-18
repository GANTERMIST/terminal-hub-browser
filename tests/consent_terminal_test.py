# Демо: Проверяет, как окно подтверждений отвечает на клавиши и что делает, когда ответа нет.
"""Проверки локального согласия без консоли, IPC, пользовательской политики и файлов журнала."""
import importlib.util
import math
import unittest
from collections import deque
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import MagicMock, Mock, patch


SOURCE = Path(__file__).resolve().parents[1] / "agent" / "consent_terminal.py"
RESOURCE_REQUEST = dict(scope="resource_monitor", manual=False, target=None,
                        description="Загрузка CPU, GPU и памяти")


class ConsentTerminalTest(unittest.TestCase):
    # Демо: Готовит начальное состояние для каждой отдельной проверки.
    def setUp(self):
        spec = importlib.util.spec_from_file_location("test_console", SOURCE)
        self.console = c = importlib.util.module_from_spec(spec)
        with (patch.object(Path, "read_text", return_value='{"desktopAutoApproveMs":null}'),
              patch("ctypes.WinDLL", return_value=MagicMock()),
              patch.dict("os.environ", LOCALAPPDATA=r"C:\test")):
            spec.loader.exec_module(c)
        c.ctypes = MagicMock()
        self.base = Path(self.enterContext(TemporaryDirectory()))
        c.BASE = self.base
        c.MODE_FILE = self.base / "approval-mode.json"
        c.KEY = self.base / "console-consent.key"
        c.read_key(create=True)
        c.panel = Mock()
        c.audit = Mock()
        c.print = Mock()
        c.revoked = Mock(return_value=False)
        c._USER32.IsWindow.return_value = True
        c.is_confirmation_window = Mock(return_value=False)
        c.foreground_window = Mock(return_value=222)
        self.restore = c.restore_after_explicit_confirmation
        c.restore_after_explicit_confirmation = Mock(return_value=True)
        self.ms = 100_000
        c.time = Mock(monotonic=lambda: self.ms / 1000, sleep=self.advance,
                      time=lambda: self.ms / 1000, strftime=lambda *_: "12:00:00")
        self.keys = deque()
        c.msvcrt = Mock(kbhit=lambda: bool(self.keys and self.keys[0][0] <= self.ms),
                        getwch=lambda: self.keys.popleft()[1])

    # Демо: На вход получает «seconds». Внутри обращается к «round».
    def advance(self, seconds):
        self.ms += round(seconds * 1000)

    # Демо: На вход получает «keys». Внутри обращается к «extend», «controls».
    def controls(self, keys):
        self.keys.extend((self.ms, key) for key in keys)
        self.console.controls()

    # Демо: На вход получает «keys», «manual», «target», «wait_ms», «first_after», «enter_after», «fields». Внутри обращается к «monotonic», «dict», «extend». Возвращает ответ месту вызова.
    def ask(self, keys="", *, manual=True, target=None, wait_ms=1000, first_after=10, enter_after=10,
            fields=None):
        # Первое нажатие приходит только после очистки очереди и показа запроса.
        now = self.console.time.monotonic()
        if fields is None:
            fields = dict(description="Запрос", manual=manual, target=target)
        req = dict(fields, issued=now, deadline=now + wait_ms / 1000)
        item = dict(request=req, accepted=False, done=Mock())
        self.keys.extend((self.ms + first_after + (enter_after if k == "\r" else 0), k) for k in keys)
        self.console.ask(item)
        item["done"].set.assert_called_once_with()
        self.console._USER32.SetForegroundWindow.assert_not_called()
        return item["accepted"]

    # Демо: На вход получает «keys». Внутри обращается к «ask». Возвращает ответ месту вызова.
    def ask_resources(self, keys="", **updates):
        return self.ask(keys, fields=RESOURCE_REQUEST | updates, wait_ms=3500)

    # Демо: Проверяем подтверждение и отказ. Если ответа не было, действие не считается подтверждённым.
    def test_manual_answers_and_default_refusal(self):
        for keys in ("", "\r", "n", "N", "\x1b", "\xe0P\xe0H\r"):
            self.keys.clear()
            self.assertFalse(self.ask(keys))
        for keys in ("y", "Y", "\xe0P\r"):
            self.keys.clear()
            self.assertTrue(self.ask(keys))
            self.assertFalse(self.ask())

    # Демо: Проверка «test_deadline_is_thirty_seconds». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertEqual», «assertTrue», «assertFalse».
    def test_deadline_is_thirty_seconds(self):
        c = self.console
        self.assertEqual(c.LIMIT, 30.0)
        self.assertTrue(self.ask("Y", wait_ms=30000))
        self.assertFalse(self.ask("Y", wait_ms=30001))
        self.keys.clear()
        self.assertFalse(self.ask("Y", wait_ms=50, first_after=50))

    # Демо: Проверка «test_expired_and_invalid_timestamps». Подставляет тестовые данные и сверяет ожидаемое поведение через «dict», «assertTrue», «advance».
    def test_expired_and_invalid_timestamps(self):
        c = self.console
        req = dict(description="Запрос", manual=False, issued=100, deadline=130)
        self.assertTrue(c.request_valid(req))
        for field, values in (("issued", [False, 102, math.nan, -math.inf, "100"]),
                              ("deadline", [True, 100, 131, math.nan, math.inf, "130"])):
            for value in values:
                self.assertFalse(c.request_valid(req | {field: value}))
        self.advance(30)
        self.assertFalse(c.request_valid(req))

    # Демо: Проверка «test_reject_unknown_or_malformed_fields». Подставляет тестовые данные и сверяет ожидаемое поведение через «dict», «assertFalse», «request_valid».
    def test_reject_unknown_or_malformed_fields(self):
        c = self.console
        req = dict(description="Запрос", manual=False, issued=100, deadline=130)
        for patch_value in ({"unknown": True}, {"scope": "other"}, {"target": 0}, {"target": False},
                            {"target": 2**64}, {"manual": 0}, {"description": ""},
                            {"description": "a"*9001}, {"metadata": {}}):
            self.assertFalse(c.request_valid(req | patch_value))

    # Демо: Проверка «test_manual_mode_waits_for_input». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «assertFalse», «assertTrue».
    def test_manual_mode_waits_for_input(self):
        self.controls("1")
        self.assertFalse(self.ask(manual=False))
        self.assertTrue(self.ask("Y", manual=False))
        self.assertFalse(self.ask(manual=False))

    # Демо: Проверка «test_auto_does_not_authorize_manual_request». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «assertTrue», «assertFalse».
    def test_auto_does_not_authorize_manual_request(self):
        self.controls("2")
        self.assertTrue(self.ask(manual=False))
        self.assertFalse(self.ask(manual=True))
        self.assertFalse(self.ask("2", manual=True))
        self.assertTrue(self.ask("Y", manual=True))

    # Демо: Проверка «test_revocation_precedes_auto». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «assertFalse», «assertEqual».
    def test_revocation_precedes_auto(self):
        self.controls("2")
        self.console.revoked.return_value = True
        self.assertFalse(self.ask(manual=False))
        self.assertEqual(self.console.approval_mode, "manual")

    # Демо: Проверка «test_revocation_during_wait». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertFalse», «assert_not_called», «ask».
    def test_revocation_during_wait(self):
        self.console.revoked.side_effect = lambda: self.ms >= 100_030
        self.assertFalse(self.ask("Y", first_after=100))
        self.console.restore_after_explicit_confirmation.assert_not_called()

    # Демо: Проверка «test_recheck_after_prompt». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertFalse», «assertEqual», «ask».
    def test_recheck_after_prompt(self):
        self.console.revoked.side_effect = [False, True]
        self.console.approval_mode = "auto"
        self.assertFalse(self.ask(manual=False))
        self.assertEqual(self.console.approval_mode, "manual")

    # Демо: Проверка «test_auto_checks_active_window». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «assertTrue», «assertFalse».
    def test_auto_checks_active_window(self):
        self.controls("2")
        self.assertTrue(self.ask(manual=False, target=222))
        self.assertFalse(self.ask(manual=False, target=111))
        self.console.restore_after_explicit_confirmation.assert_not_called()

    # Демо: Проверка «test_auto_detects_focus_change_at_completion». Подставляет тестовые данные и сверяет ожидаемое поведение через «controls», «assertFalse», «ask».
    def test_auto_detects_focus_change_at_completion(self):
        self.controls("2")
        self.console.foreground_window.side_effect = [222, 111]
        self.assertFalse(self.ask(manual=False, target=222))

    # Демо: Проверка «test_focus_requires_explicit_confirmation_and_successful_restore». Подставляет тестовые данные и сверяет ожидаемое поведение через «reset_mock», «assertEqual», «assert_called_once_with».
    def test_focus_requires_explicit_confirmation_and_successful_restore(self):
        c = self.console
        for restored, final in ((False, 111), (True, 222), (True, 111)):
            c.foreground_window.return_value = final
            c.restore_after_explicit_confirmation.reset_mock()
            c.restore_after_explicit_confirmation.return_value = restored
            self.assertEqual(self.ask("Y", target=111), restored and final == 111)
            c.restore_after_explicit_confirmation.assert_called_once_with(111)

    # Демо: Проверка «test_invalid_target_is_rejected_before_confirmation». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertFalse», «assert_not_called», «ask».
    def test_invalid_target_is_rejected_before_confirmation(self):
        c = self.console
        c._USER32.IsWindow.return_value = False
        self.assertFalse(self.ask("Y", target=111))
        c._USER32.IsWindow.return_value = True
        c.is_confirmation_window.return_value = True
        self.assertFalse(self.ask("Y", target=111))
        c.restore_after_explicit_confirmation.assert_not_called()

    # Демо: Проверка «test_unrelated_window_never_receives_focus». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertFalse», «ask».
    def test_unrelated_window_never_receives_focus(self):
        self.console.restore_after_explicit_confirmation = self.restore
        self.assertFalse(self.ask("Y", target=111))

    # Демо: Проверка «test_restore_only_from_console_and_check_result». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertTrue», «assert_called_once_with», «assertFalse».
    def test_restore_only_from_console_and_check_result(self):
        c = self.console
        c.is_confirmation_window.side_effect = lambda hwnd: hwnd == 222
        c.foreground_window.side_effect = [222, 111]
        self.assertTrue(self.restore(111))
        c._USER32.SetForegroundWindow.assert_called_once_with(111)
        c.foreground_window.side_effect = None
        self.assertFalse(self.restore(111))

    # Демо: Проверка «test_revoke_during_focus_restore». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertFalse», «ask».
    def test_revoke_during_focus_restore(self):
        c = self.console
        # Демо: На вход получает «target». Возвращает ответ месту вызова.
        def restore(target):
            c.revoked.return_value = True
            return True
        c.restore_after_explicit_confirmation.side_effect = restore
        self.assertFalse(self.ask("Y", target=222))

    # Демо: Проверка «test_expiry_during_focus_restore». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertFalse», «advance», «ask».
    def test_expiry_during_focus_restore(self):
        # Демо: На вход получает «target». Внутри обращается к «advance». Возвращает ответ месту вызова.
        def restore(target):
            self.advance(2)
            return True
        self.console.restore_after_explicit_confirmation.side_effect = restore
        self.assertFalse(self.ask("Y", target=222))

    # Демо: Проверка «test_resource_summary_scope_is_exact». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertTrue», «ask_resources», «clear».
    def test_resource_summary_scope_is_exact(self):
        self.assertTrue(self.ask_resources("Y"))
        for changes in ({"description": "Другая операция"}, {"manual": True}, {"target": 222},
                        {"metadata": {}}, {"extra": 1}):
            self.keys.clear()
            self.assertFalse(self.ask_resources("Y", **changes))

    # Демо: Проверка «test_printable_preview». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertEqual», «safe_text».
    def test_printable_preview(self):
        self.assertEqual(self.console.safe_text("abc\n\x1b\u202e"), "abc\\u000a\\u001b\\u202e")

    # Демо: Проверка «test_confirm_refuses_unavailable_console». Подставляет тестовые данные и сверяет ожидаемое поведение через «object», «assertFalse», «assert_not_called».
    def test_confirm_refuses_unavailable_console(self):
        c = self.console
        with patch.object(c, "available", return_value=False), patch.object(c, "Client") as client:
            self.assertFalse(c.confirm("Тест"))
            client.assert_not_called()

    # Демо: Проверка «test_confirm_requires_exact_reply». Подставляет тестовые данные и сверяет ожидаемое поведение через «object», «assertFalse», «assertEqual».
    def test_confirm_requires_exact_reply(self):
        c = self.console
        with patch.object(c, "available", return_value=True), patch.object(c, "Client") as client:
            conn = client.return_value.__enter__.return_value
            for reply in (b"yes", b"no", b"metadata_yes", b"resources_yes", b"yes "):
                conn.recv_bytes.return_value = reply
                self.assertEqual(c.confirm("Тест"), reply == b"yes")
                self.assertEqual(c.confirm(c.RESOURCE_DESCRIPTION, scope="resource_monitor"), reply == b"resources_yes")
            conn.poll.return_value = False
            self.assertFalse(c.confirm("Тест"))

    # Демо: Проверка «test_late_reply_is_rejected». Подставляет тестовые данные и сверяет ожидаемое поведение через «object», «assertFalse», «confirm».
    def test_late_reply_is_rejected(self):
        c = self.console
        with patch.object(c, "available", return_value=True), patch.object(c, "Client") as client:
            conn = client.return_value.__enter__.return_value
            conn.recv_bytes.side_effect = lambda size: self.advance(30) or b"yes"
            self.assertFalse(c.confirm("Тест"))

    # Демо: Проверка «test_ipc_failure_denies_action». Подставляет тестовые данные и сверяет ожидаемое поведение через «object», «assertFalse», «confirm».
    def test_ipc_failure_denies_action(self):
        c = self.console
        with patch.object(c, "available", return_value=True), patch.object(c, "Client", side_effect=OSError):
            self.assertFalse(c.confirm("Тест"))

    # Демо: Проверка «test_missing_local_key_refuses_before_connect». Подставляет тестовые данные и сверяет ожидаемое поведение через «object», «assertFalse», «assert_not_called».
    def test_missing_local_key_refuses_before_connect(self):
        c = self.console
        c.KEY = self.base / "missing.key"
        with patch.object(c, "available", return_value=True), patch.object(c, "Client") as client:
            self.assertFalse(c.confirm("Тест"))
            client.assert_not_called()

    # Демо: Проверка «test_only_exact_key_length». Подставляет тестовые данные и сверяет ожидаемое поведение через «write_bytes», «assertEqual», «bytes».
    def test_only_exact_key_length(self):
        c = self.console
        for length in (0, 15, 31, 33):
            c.KEY.write_bytes(bytes(length))
            with self.assertRaises(ValueError):
                c.read_key()
        c.KEY.write_bytes(bytes(32))
        self.assertEqual(c.read_key(), bytes(32))

    # Демо: Проверка «test_timeout_logs_no_request_data». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertFalse», «assert_called_once_with», «ask».
    def test_timeout_logs_no_request_data(self):
        self.assertFalse(self.ask(fields={"description":"PRIVATE", "manual":True, "target":None}))
        self.console.audit.assert_called_once_with("approval=blocked reason=expired")

    # Демо: Проверка «test_unknown_mode_cannot_be_saved». Подставляет тестовые данные и сверяет ожидаемое поведение через «assertFalse», «assertRaises», «set_mode».
    def test_unknown_mode_cannot_be_saved(self):
        with self.assertRaises(ValueError):
            self.console.set_mode("unknown")
        self.assertFalse(self.console.MODE_FILE.exists())

    # Демо: Проверка «test_legacy_timer_flags_do_not_grant_permission». Подставляет тестовые данные и сверяет ожидаемое поведение через «update», «assertFalse», «ask_resources».
    def test_legacy_timer_flags_do_not_grant_permission(self):
        c = self.console
        c._policy.update(rememberMetadata=True, resourceMonitorAutoApproveMs=3000, desktopAutoApproveMs=3000)
        self.assertFalse(self.ask_resources())
        self.assertFalse(self.ask(manual=False, wait_ms=5000))


if __name__ == "__main__":
    unittest.main()
