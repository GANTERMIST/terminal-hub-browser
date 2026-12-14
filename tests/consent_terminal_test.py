"""Проверки локального согласия без консоли, IPC, пользовательской политики и файлов журнала."""
import importlib.util
import math
import unittest
from collections import deque
from pathlib import Path
from unittest.mock import MagicMock, Mock, patch


SOURCE = Path(__file__).resolve().parents[1] / "agent" / "consent_terminal.py"
RESOURCE_REQUEST = dict(scope="resource_monitor", manual=False, target=None,
                        description="Загрузка CPU, GPU и памяти")


class ConsentTerminalTest(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("test_console", SOURCE)
        self.console = c = importlib.util.module_from_spec(spec)
        with (patch.object(Path, "read_text", return_value='{"desktopAutoApproveMs":null}'),
              patch("ctypes.WinDLL", return_value=MagicMock()),
              patch.dict("os.environ", LOCALAPPDATA=r"C:\test")):
            spec.loader.exec_module(c)
        c.ctypes = MagicMock()
        c.BASE = MagicMock()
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

    def advance(self, seconds):
        self.ms += round(seconds * 1000)

    def controls(self, keys):
        self.keys.extend((self.ms, key) for key in keys)
        self.console.controls()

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

    def ask_resources(self, keys="", **updates):
        return self.ask(keys, fields=RESOURCE_REQUEST | updates, wait_ms=3500)

    def test_resources_require_local_timer_and_wait_three_seconds(self):
        c = self.console
        self.assertEqual(c.RESOURCE_APPROVE_AFTER, math.inf)
        c.RESOURCE_APPROVE_AFTER = 3
        self.assertFalse(self.ask_resources())
        self.controls("2\r")
        end = c.time.monotonic() + 18000
        self.assertEqual(c.full_until, end)
        start = self.ms
        self.assertTrue(self.ask_resources())
        self.assertEqual(self.ms - start, 3000)
        self.assertTrue(self.ask_resources())
        self.assertEqual(c.full_until, end)

    def test_resource_timer_does_not_cover_other_requests(self):
        c = self.console
        c.RESOURCE_APPROVE_AFTER = 3
        self.controls("2\r")
        self.assertFalse(self.ask(manual=False, wait_ms=3500))
        self.assertFalse(self.ask(manual=True, wait_ms=3500))
        for field in RESOURCE_REQUEST:
            with self.subTest(missing=field):
                incomplete = RESOURCE_REQUEST.copy()
                del incomplete[field]
                self.assertFalse(self.ask(fields=incomplete, wait_ms=3500))
        for changes in (dict(scope="window_focus"), dict(description="Другая операция"),
                        dict(manual=True), dict(manual=0), dict(target=222)):
            with self.subTest(changes=changes):
                self.assertFalse(self.ask_resources(**changes))
        self.assertTrue(self.ask_resources())
        c.restore_after_explicit_confirmation.assert_not_called()

    def test_resource_denial_and_help_cancel_one_countdown(self):
        self.console.RESOURCE_APPROVE_AFTER = 3
        self.controls("2\r")
        for key in ("N", "\x1b", "?", "2"):
            with self.subTest(key=key):
                self.assertFalse(self.ask_resources(key))
        self.assertTrue(self.ask_resources())

    def test_resource_timer_revocation_stops_pending_and_future_requests(self):
        c = self.console
        c.RESOURCE_APPROVE_AFTER = 3
        self.controls("2\r")
        self.assertFalse(self.ask_resources("1"))
        self.assertFalse(c.full_until)
        self.assertFalse(self.ask_resources())
        self.controls("2\r")
        revoke_at = self.ms + 2990
        c.revoked.side_effect = lambda: self.ms >= revoke_at
        self.assertFalse(self.ask_resources())
        self.assertFalse(c.full_until)

    def test_resource_timer_respects_both_deadlines(self):
        c = self.console
        c.RESOURCE_APPROVE_AFTER = 3
        self.controls("2\r")
        self.assertFalse(self.ask(fields=RESOURCE_REQUEST, wait_ms=3000))
        self.advance(c.full_until - c.time.monotonic() - 2)
        self.assertFalse(self.ask_resources())
        self.assertFalse(c.full_until)
        self.assertFalse(self.ask_resources())

    def test_legacy_desktop_timer_cannot_approve_resource_monitor(self):
        c = self.console
        c.AUTO_APPROVE_AFTER = 0.1
        self.controls("2\r")
        self.assertFalse(self.ask_resources())
        self.assertTrue(self.ask(manual=False))

    def test_help_in_manual_profile_does_not_arm_future_requests(self):
        self.controls("?2?\r")
        self.console.print.assert_any_call("Профиль требует ручного подтверждения. Таймер отключён.", flush=True)
        self.assertFalse(self.console.pending_until)
        self.assertFalse(self.console.full_until)
        self.assertFalse(self.ask("2?\r"))
        self.assertTrue(self.ask("?2\r"))
        self.console.print.assert_called_with("РАЗРЕШЕНО ОДИН РАЗ", flush=True)
        self.assertFalse(self.ask("\r"))

    def test_help_cancels_timer_selection(self):
        c = self.console
        c.AUTO_APPROVE_AFTER = 0.1
        for key in ("?", "\xe0K", "\x00;"):
            self.controls("2" + key + "\r")
            self.assertFalse(c.pending_until)
            self.assertFalse(c.full_until)

    def test_help_does_not_extend_deadline_or_timer(self):
        c = self.console
        c.AUTO_APPROVE_AFTER = 0.1
        self.controls("3\r")
        end = c.full_until
        self.advance(65)
        self.controls("?")
        c.print.assert_any_call("Осталось 13 мин 55 с. Таймер общий для подключений к этой консоли.", flush=True)
        start = self.ms
        self.assertFalse(self.ask("?", manual=False, wait_ms=500))
        self.assertEqual(self.ms - start, 500)
        c.print.assert_called_with("СРОК ЗАПРОСА ИСТЁК", flush=True)
        self.assertEqual(c.full_until, end)
        self.assertTrue(self.ask(manual=False))
        c.print.assert_called_with("РАЗРЕШЕНО ПО ТАЙМЕРУ", flush=True)
        self.assertFalse(self.ask("?"))

    def test_rejection_and_revocation_have_distinct_messages(self):
        self.assertFalse(self.ask("n"))
        self.console.print.assert_called_with("ОТКЛОНЕНО", flush=True)
        self.assertFalse(self.ask("1"))
        self.console.print.assert_called_with("СОГЛАСИЕ ОТОЗВАНО", flush=True)

    def test_one_request_only(self):
        self.assertTrue(self.ask("2\r"))
        self.assertFalse(self.console.full_until)
        self.assertFalse(self.console.pending_until)
        self.assertFalse(self.ask("\r"))
        self.assertFalse(self.ask())
        self.console.restore_after_explicit_confirmation.assert_not_called()

    def test_enter_window_and_request_deadline(self):
        self.assertTrue(self.ask("2\r", enter_after=7900, wait_ms=9000))
        self.assertFalse(self.ask("2\r", enter_after=8000, wait_ms=9000))
        self.assertFalse(self.ask("2\r", enter_after=1000, wait_ms=500))
        self.assertFalse(self.console.pending_until)

    def test_stale_input_does_not_authorize(self):
        self.keys.extend((self.ms, key) for key in "2\r")
        self.assertFalse(self.ask())
        self.assertFalse(self.ask("2"))
        self.assertFalse(self.ask("\r"))

    def test_manual_request_cannot_use_timer(self):
        c = self.console
        c.AUTO_APPROVE_AFTER = 0.1
        c.full_until = 200
        self.assertFalse(self.ask())
        self.assertTrue(self.ask("2\r", enter_after=300))
        self.assertFalse(self.ask())
        self.assertLessEqual(c.full_until, 200)

    def test_denial_cancels_pending_confirmation(self):
        for deny in ("1", "N", "\x1b"):
            with self.subTest(key=deny):
                self.assertFalse(self.ask("2" + deny + "\r", target=111))
                self.assertFalse(self.console.pending_until)
                self.assertFalse(self.console.full_until)
                self.advance(0.1)
                self.controls("")
        self.console.restore_after_explicit_confirmation.assert_not_called()

    def test_revocation_between_keys(self):
        c = self.console
        c.AUTO_APPROVE_AFTER = 0.1
        c.full_until = 200
        c.revoked.side_effect = lambda: self.ms >= 100_050
        self.assertFalse(self.ask("2\r", target=111, enter_after=100))
        self.assertFalse(c.pending_until)
        self.assertFalse(c.full_until)
        c.restore_after_explicit_confirmation.assert_not_called()

    def test_focus_requires_explicit_confirmation_and_successful_restore(self):
        c = self.console
        c.AUTO_APPROVE_AFTER = 0.1
        c.full_until = 200
        self.assertFalse(self.ask(manual=False, target=111))
        c.restore_after_explicit_confirmation.assert_not_called()
        for keys in ("Y", "2\r"):
            for restored in (True, False):
                with self.subTest(keys=keys, restored=restored):
                    restore = c.restore_after_explicit_confirmation
                    restore.reset_mock()
                    restore.return_value = restored
                    self.assertEqual(self.ask(keys, manual=False, target=111, first_after=200), restored)
                    restore.assert_called_once_with(111)
                    self.assertLessEqual(c.full_until, 200)

    def test_invalid_target_is_rejected_before_confirmation(self):
        c = self.console
        c._USER32.IsWindow.return_value = False
        self.assertFalse(self.ask("2\r", target=111))
        c._USER32.IsWindow.return_value = True
        c.is_confirmation_window.return_value = True
        self.assertFalse(self.ask("Y", target=111))
        c.restore_after_explicit_confirmation.assert_not_called()

    def test_unrelated_window_never_receives_focus(self):
        c = self.console
        c.restore_after_explicit_confirmation = self.restore
        self.assertFalse(self.ask("2\r", target=111))
        c._USER32.SetForegroundWindow.assert_not_called()

    def test_restore_only_from_console_and_check_result(self):
        c = self.console
        c.is_confirmation_window.side_effect = lambda hwnd: hwnd == 222
        c.foreground_window.side_effect = [222, 111]
        self.assertTrue(self.restore(111))
        c._USER32.SetForegroundWindow.assert_called_once_with(111)
        c.foreground_window.side_effect = None
        self.assertFalse(self.restore(111))

    def test_revoke_during_focus_restore(self):
        c = self.console
        def restore(target):
            c.revoked.return_value = True
            return True
        c.restore_after_explicit_confirmation.side_effect = restore
        self.assertFalse(self.ask("2\r", target=111))

    def test_interrupted_shortcut_and_single_enter(self):
        for keys in ("\r", "2x\r", "2\xe0K\r"):
            with self.subTest(keys=keys):
                self.assertFalse(self.ask(keys))

    def test_brief_focus_change_disables_auto_approval_for_this_request(self):
        c = self.console
        c.AUTO_APPROVE_AFTER = 0.1
        c.full_until = 200
        c.foreground_window.side_effect = lambda: 222 if 100_020 <= self.ms < 100_070 else 111
        self.assertFalse(self.ask(manual=False, target=111))
        self.assertTrue(self.ask(manual=False, target=111))
        c.restore_after_explicit_confirmation.assert_not_called()

    def test_manual_request_with_target_rechecks_deadline_after_restore(self):
        def restore(target):
            self.advance(1)
            return True

        c = self.console
        c.restore_after_explicit_confirmation.side_effect = restore
        self.assertFalse(self.ask("2\r", target=111, wait_ms=500))
        c.restore_after_explicit_confirmation.assert_called_once_with(111)

    def test_no_timer_when_policy_is_manual(self):
        self.assertEqual(self.console.AUTO_APPROVE_AFTER, math.inf)
        self.controls("2")
        self.assertFalse(self.console.pending_until)
        self.controls("\r")
        self.assertFalse(self.console.full_until)
        self.assertFalse(self.ask(manual=False))

    def test_timer_only_for_ordinary_requests_and_expires(self):
        c = self.console
        c.AUTO_APPROVE_AFTER = 0.1
        self.controls("2")
        self.assertFalse(c.full_until)
        self.advance(8)
        self.controls("\r")
        self.assertFalse(c.full_until)
        self.controls("2\r")
        self.assertEqual(c.full_until, c.time.monotonic() + 18000)
        self.assertTrue(self.ask(manual=False))
        self.advance(18000)
        self.controls("")
        self.assertFalse(c.full_until)
        self.assertFalse(self.ask(manual=False))

    def test_timer_revocation(self):
        c = self.console
        c.AUTO_APPROVE_AFTER = 0.1
        self.controls("2\r")
        self.assertTrue(c.full_until)
        c.revoked.return_value = True
        self.controls("2\r")
        c.revoked.return_value = False
        self.controls("")
        self.assertFalse(c.full_until)
        self.assertFalse(c.pending_until)
        self.assertFalse(self.ask(manual=False))


if __name__ == "__main__":
    unittest.main()
