"""Навигация в локальном меню на временном профиле, без реального ввода и IPC."""
import unittest
from unittest.mock import patch

import extended_consent_test as fixture
from extended_consent_test import metadata


ENTER = "\r"
ESC = "\x1b"
UP = "\xe0H"
DOWN = "\xe0P"
CONFIRM = DOWN + ENTER
EXTENDED = ENTER + DOWN + ENTER
TIMER = ENTER + 2 * DOWN + ENTER
REMEMBER = 2 * DOWN + ENTER


class MenuTest(unittest.TestCase):
    # Одинаковые тестовые часы, клавиатура и временное хранилище во всех проверках согласия.
    setUp = fixture.ExtendedConsentTest.setUp
    restart = fixture.ExtendedConsentTest.restart
    controls = fixture.ExtendedConsentTest.controls
    ask = fixture.ExtendedConsentTest.ask
    ask_resources = fixture.ExtendedConsentTest.ask_resources
    advance = fixture.ExtendedConsentTest.advance

    def enable(self):
        self.controls(EXTENDED)
        self.assertFalse(self.console.extended)
        self.controls(CONFIRM)
        self.assertTrue(self.console.extended)
        self.assertFalse(self.console.full_until)

    def test_default_actions_never_grant_access(self):
        self.controls(ENTER * 4 + ESC * 2)
        self.assertFalse(self.console.extended)
        self.assertFalse(self.console.full_until)
        for keys in (ENTER, UP + ENTER, DOWN + UP + ENTER, DOWN + ESC):
            with self.subTest(keys=keys):
                self.assertFalse(self.ask(keys))
        self.assertFalse(self.state.exists())

    def screen(self):
        return "\n".join(" ".join(map(str, call.args)) for call in self.console.print.call_args_list)

    def test_first_item_shows_status_without_changing_permissions(self):
        self.console.print.reset_mock()
        self.controls(ENTER)
        self.assertIn("Состояние и разрешения", self.screen())
        with patch.object(self.console, "show_scope", wraps=self.console.show_scope) as show_scope:
            self.controls(ENTER)
            show_scope.assert_called_once()
        self.assertFalse(self.console.extended)
        self.assertFalse(self.console.full_until)
        self.assertFalse(self.state.exists())

    def test_request_menu_only_offers_applicable_choices(self):
        self.enable()
        self.console.print.reset_mock()
        self.assertFalse(self.ask(ESC, fields=dict(description="Команда PowerShell", manual=True, target=None)))
        screen = self.screen()
        self.assertIn("Разрешить", screen)
        self.assertNotIn("Разрешить и запомнить", screen)
        self.assertNotIn("2 + Enter", screen)
        self.console.print.reset_mock()
        self.assertFalse(self.ask(ESC, fields=metadata()))
        self.assertIn("Разрешить и запомнить", self.screen())
        self.assertNotIn("2 + Enter", self.screen())

    def test_history_and_back_are_read_only(self):
        with patch.object(self.console, "history") as history:
            self.controls(TIMER + ESC + ESC)
            self.controls(ENTER + 3 * DOWN + ENTER)
            history.assert_called_once_with()
        self.assertFalse(self.console.extended)
        self.assertFalse(self.console.full_until)
        self.assertFalse(self.state.exists())

    def test_cancel_is_default_for_mode_and_timer(self):
        for keys in (EXTENDED, TIMER + ENTER):
            for cancel in (ENTER, ESC, DOWN + UP + ENTER):
                with self.subTest(keys=keys, cancel=cancel):
                    self.restart()
                    self.controls(keys + cancel)
                    self.assertFalse(self.console.extended)
                    self.assertFalse(self.console.full_until)
                    self.assertFalse(self.state.exists())

    def test_all_timer_durations_need_confirmation(self):
        for index, seconds in enumerate((900, 3600, 10800, 18000)):
            with self.subTest(seconds=seconds):
                self.restart()
                self.controls(TIMER + index * DOWN + ENTER)
                self.assertFalse(self.console.full_until)
                self.controls(CONFIRM)
                self.assertEqual(self.console.full_until, self.console.time.monotonic() + seconds)
                self.assertFalse(self.console.extended)
                self.assertFalse(self.ask())
                self.assertTrue(self.ask_resources())
                self.advance(seconds)
                self.controls("")
                self.assertFalse(self.console.full_until)
                self.assertFalse(self.ask_resources())

    def test_pressing_arrows_interrupts_automatic_approval(self):
        self.controls(TIMER + ENTER + CONFIRM)
        self.assertTrue(self.console.full_until)
        self.assertFalse(self.ask_resources(DOWN))
        self.assertFalse(self.ask_resources(UP + ENTER))
        self.assertTrue(self.ask_resources())

    def test_pending_request_discards_idle_menu_selection(self):
        self.controls(EXTENDED + DOWN)
        self.assertFalse(self.ask(ENTER))
        self.controls(ENTER)
        self.assertFalse(self.console.extended)
        self.assertFalse(self.console.full_until)

    def test_manual_operation_only_applies_once(self):
        self.enable()
        self.assertTrue(self.ask(CONFIRM, target=111))
        self.console.restore_after_explicit_confirmation.assert_called_once_with(111)
        self.assertFalse(self.ask(target=111))
        self.assertFalse(self.console.decisions())
        self.console.restore_after_explicit_confirmation.return_value = False
        self.assertFalse(self.ask(CONFIRM, target=111))

    def test_saving_requires_separate_explicit_choice(self):
        self.enable()
        for keys in (REMEMBER, REMEMBER + ENTER, REMEMBER + ESC, REMEMBER + DOWN + UP + ENTER):
            with self.subTest(keys=keys):
                self.assertFalse(self.ask(keys, fields=metadata()))
                self.assertFalse(self.ask(fields=metadata()))
        self.assertTrue(self.ask(CONFIRM, fields=metadata()))
        self.assertFalse(self.ask(fields=metadata()))
        self.assertTrue(self.ask(REMEMBER + CONFIRM, fields=metadata()))
        self.restart()
        self.assertTrue(self.ask(fields=metadata()))
        self.assertFalse(self.ask(fields=metadata("file_info")))
        self.assertFalse(self.ask())

    def test_return_to_manual_mode_revokes_saved_decisions_and_timer(self):
        self.enable()
        self.assertTrue(self.ask_resources(REMEMBER + CONFIRM))
        self.assertTrue(self.ask_resources())
        self.controls(TIMER + ENTER + CONFIRM)
        self.assertTrue(self.console.full_until)
        self.controls(ENTER + 4 * DOWN + ENTER)
        self.assertFalse(self.console.full_until)
        self.assertFalse(self.console.extended)
        self.restart()
        self.assertFalse(self.ask_resources())

    def test_expired_input_cannot_save_consent(self):
        self.enable()
        # Открываем экран сохранения вовремя, но последний Enter поступает после срока.
        self.keys.extend((self.ms + 10, key) for key in REMEMBER)
        self.assertFalse(self.ask(CONFIRM, fields=metadata(), wait_ms=500, first_after=20, enter_after=600))
        self.keys.clear()
        self.assertFalse(self.ask(fields=metadata()))
        self.assertFalse(self.console.decisions())


if __name__ == "__main__":
    unittest.main()
