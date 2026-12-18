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


class MenuTest(unittest.TestCase):
    # Одинаковые тестовые часы, клавиатура и временное хранилище во всех проверках согласия.
    setUp = fixture.ExtendedConsentTest.setUp
    controls = fixture.ExtendedConsentTest.controls
    ask = fixture.ExtendedConsentTest.ask
    ask_resources = fixture.ExtendedConsentTest.ask_resources
    advance = fixture.ExtendedConsentTest.advance

    def test_request_defaults_to_refusal(self):
        for keys in (ENTER, UP + ENTER, DOWN + UP + ENTER, DOWN + ESC):
            self.keys.clear()
            self.assertFalse(self.ask(keys))

    def test_explicit_yes_only_once(self):
        self.assertTrue(self.ask(CONFIRM))
        self.assertFalse(self.ask())

    def test_manual_operation_ignores_auto(self):
        self.controls("2")
        self.assertFalse(self.ask())
        self.assertTrue(self.ask(CONFIRM))
        self.assertFalse(self.ask())

    def test_cancel_does_not_change_mode(self):
        self.controls("1")
        self.controls(ENTER + ESC)
        self.assertFalse(self.console.menu)
        self.assertEqual(self.console.load_mode(), "manual")

    def test_history_is_read_only(self):
        self.controls("1")
        with patch.object(self.console, "history") as show:
            self.controls(ENTER + DOWN + DOWN + ENTER)
            self.controls("3")
            self.assertEqual(show.call_count, 2)
        self.assertEqual(self.console.load_mode(), "manual")

    def test_arrow_bounds_and_escape(self):
        self.controls(ENTER + UP + UP)
        self.assertEqual(self.console.selection, 0)
        self.controls(DOWN * 4)
        self.assertEqual(self.console.selection, 2)
        self.controls(ESC)
        self.assertFalse(self.console.menu)
        self.assertEqual(self.console.selection, 0)

    def test_menu_switches_modes(self):
        self.controls(ENTER + ENTER)
        self.assertEqual(self.console.load_mode(), "auto")
        self.controls(ENTER + DOWN + ENTER)
        self.assertEqual(self.console.load_mode(), "manual")

    def test_pending_request_discards_idle_selection(self):
        self.controls(ENTER + DOWN)
        self.assertTrue(self.console.menu)
        self.assertFalse(self.ask(ENTER))
        self.assertFalse(self.console.menu)

    def test_shortcut_revokes_during_request(self):
        self.controls("2")
        self.assertFalse(self.ask("1", manual=True))
        self.assertEqual(self.console.load_mode(), "manual")

    def test_metadata_never_gains_a_saved_grant(self):
        self.controls("2")
        self.assertTrue(self.ask(CONFIRM, fields=metadata()))
        self.assertFalse(self.ask(fields=metadata()))
        self.assertFalse((self.base / "extended-consent.json").exists())

    def test_expired_input_does_not_change_mode(self):
        self.controls("1")
        self.assertFalse(self.ask("2", wait_ms=10, first_after=100))
        self.assertEqual(self.console.load_mode(), "manual")

    def test_request_only_draws_two_choices(self):
        self.assertFalse(self.ask())
        self.assertEqual(self.console.panel.choices.call_args.args[1], ("Отклонить", "Разрешить один раз"))


if __name__ == "__main__":
    unittest.main()
