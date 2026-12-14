"""Проверки локального запоминания на тестовом профиле и во временном каталоге."""
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

import consent_terminal_test as console_tests


def metadata(tool="list_files", preview='{"path":"folder"}'):
    return dict(scope="workspace_metadata", metadata={"tool": tool, "preview": preview},
                manual=True, target=None, description="Метаданные рабочей папки Codex")


class ExtendedConsentTest(unittest.TestCase):
    # Используем те же тестовые часы и клавиатуру без повторного запуска базового набора.
    advance = console_tests.ConsentTerminalTest.advance
    controls = console_tests.ConsentTerminalTest.controls
    ask = console_tests.ConsentTerminalTest.ask
    ask_resources = console_tests.ConsentTerminalTest.ask_resources

    def setUp(self):
        self.base = Path(self.enterContext(TemporaryDirectory()))
        self.state = self.base / "extended-consent.json"
        self.enterContext(patch.dict("os.environ", USERPROFILE=str(self.base), LOCALAPPDATA=str(self.base)))
        self.enterContext(patch.object(sys, "path", [str(console_tests.SOURCE.parent), *sys.path]))
        self.restart()

    def restart(self, key=b"t" * 32, **policy):
        console_tests.ConsentTerminalTest.setUp(self)
        c = self.console
        c.BASE = self.base
        c.KEY = self.base / "console-consent.key"
        c.read_key = Mock(return_value=key)
        c._policy.update(rememberMetadata=True, rememberWorkspace=False,
                         actions=["call_local_mcp", "resource_monitor"],
                         localTools={"codex": ["file_info", "list_files", "search_files"]},
                         resourceMonitorAutoApproveMs=3000)
        c._policy.update(policy)
        c.RESOURCE_APPROVE_AFTER = 3
        c.restore_extended()

    def enable(self):
        self.controls("6\r")
        self.assertTrue(self.console.extended)
        self.assertFalse(self.console.full_until)

    def test_separate_explicit_choices_for_mode_and_grant(self):
        self.assertFalse(self.console.extended)
        self.assertFalse(self.ask("6\r", fields=metadata()))
        self.controls("6")
        self.advance(8)
        self.controls("\r")
        self.assertFalse(self.console.extended)
        self.controls("6\x1b\r")
        self.assertFalse(self.console.extended)
        self.enable()
        self.assertFalse(self.ask(fields=metadata()))
        self.assertFalse(self.ask_resources())

    def test_once_is_still_once(self):
        self.enable()
        for keys in ("Y", "2\r", "6Y", "62\r"):
            with self.subTest(keys=keys):
                self.assertTrue(self.ask(keys, fields=metadata()))
                self.assertFalse(self.ask(fields=metadata()))
                self.assertTrue(self.ask_resources(keys))
                self.assertFalse(self.ask_resources())

    def test_exact_tool_and_arguments_survive_restart(self):
        self.enable()
        for request in (metadata(), metadata("file_info"), metadata("search_files", '{"query":"report42"}')):
            with self.subTest(request=request):
                self.assertFalse(self.ask(fields=request))
                self.assertTrue(self.ask("6\r", fields=request))
                self.assertTrue(self.ask(fields=request))
        for value in (b"folder", b"report42"):
            self.assertNotIn(value, self.state.read_bytes())
        self.restart()
        self.assertTrue(self.console.extended)
        self.assertTrue(self.ask(fields=metadata()))
        self.assertTrue(self.ask(fields=metadata("file_info")))
        self.assertTrue(self.ask(fields=metadata("search_files", '{"query":"report42"}')))
        self.assertFalse(self.ask(fields=metadata("list_files", '{"path":"folder2"}')))
        self.assertFalse(self.ask(fields=metadata("search_files", '{"query":"report"}')))
        self.assertFalse(self.ask_resources())

    def test_resource_grant_is_separate(self):
        self.enable()
        self.assertTrue(self.ask_resources("6\r"))
        self.restart()
        self.assertTrue(self.ask_resources())
        self.assertFalse(self.ask(fields=metadata()))
        self.assertFalse(self.ask_resources(manual=True))
        self.assertFalse(self.ask_resources(target=222))
        self.assertFalse(self.ask_resources(description="Другая операция"))
        self.assertFalse(self.ask_resources(metadata=metadata()["metadata"]))

    def test_manual_and_desktop_requests_cannot_be_remembered(self):
        self.enable()
        self.assertTrue(self.ask("6\r", fields=metadata()))
        self.assertTrue(self.ask_resources("6\r"))
        for request in (dict(description="Команда PowerShell", manual=True, target=None),
                        dict(description=metadata()["description"], manual=True, target=None),
                        dict(description="Ввод текста", manual=False, target=222),
                        dict(description="Снимок экрана", manual=False, target=None)):
            with self.subTest(request=request):
                self.assertFalse(self.ask("6\r", fields=request))
                self.assertFalse(self.ask(fields=request))
        self.console.restore_after_explicit_confirmation.assert_not_called()

    def test_unrelated_metadata_requests_do_not_match(self):
        self.enable()
        self.assertTrue(self.ask("6\r", fields=metadata()))
        for update in (dict(manual=False), dict(target=222), dict(description="Другая операция"),
                       dict(metadata=None), dict(extra=True), dict(scope="resource_monitor")):
            with self.subTest(update=update):
                self.assertFalse(self.ask(fields=metadata() | update))
        for tool in ("read_file", "view_image", "write_file", "run_command"):
            with self.subTest(tool=tool):
                self.assertFalse(self.ask("6\r", fields=metadata(tool)))
                self.keys.clear()
                self.assertFalse(self.ask(fields=metadata(tool)))

    def test_decline_cancel_and_expiry_do_not_persist(self):
        self.enable()
        for keys in ("N", "\x1b", "6N", "6\x1b", "6?\r", "6x\r", "6"):
            with self.subTest(keys=keys):
                self.assertFalse(self.ask(keys, fields=metadata()))
                self.assertFalse(self.ask(fields=metadata()))
        self.assertFalse(self.ask("6\r", fields=metadata(), enter_after=8000, wait_ms=9000))
        self.assertFalse(self.ask("6\r", fields=metadata(), enter_after=1500, wait_ms=500))
        self.restart()
        self.assertFalse(self.ask(fields=metadata()))

    def test_revoke_clears_all_grants_even_after_reenable(self):
        self.enable()
        self.assertTrue(self.ask("6\r", fields=metadata()))
        self.assertTrue(self.ask_resources("6\r"))
        self.controls("1")
        self.assertFalse(self.console.extended)
        self.restart()
        self.assertFalse(self.console.extended)
        self.enable()
        self.assertFalse(self.ask(fields=metadata()))
        self.assertFalse(self.ask_resources())

    def test_revoke_between_keys(self):
        self.enable()
        self.console.revoked.side_effect = lambda: self.ms >= 100_050
        self.assertFalse(self.ask("6\r", fields=metadata(), enter_after=100))
        self.restart()
        self.assertFalse(self.console.extended)
        self.assertFalse(self.ask(fields=metadata()))

    def test_profile_changes_and_different_keys_invalidate_grants(self):
        self.enable()
        self.assertTrue(self.ask("6\r", fields=metadata()))
        original = self.state.read_bytes()
        for params in (dict(key=b"u" * 32), dict(rememberMetadata=False), dict(rememberWorkspace=True),
                       dict(resourceMonitorAutoApproveMs=4000),
                       dict(actions=["resource_monitor"]), dict(localTools={"codex": ["file_info"]})):
            with self.subTest(fields=list(params)):
                self.state.write_bytes(original)
                self.restart(**params)
                self.assertFalse(self.console.extended)
                self.assertFalse(self.ask(fields=metadata()))

    def test_save_failure_leaves_previous_grants_unchanged(self):
        self.enable()
        self.assertTrue(self.ask_resources("6\r"))
        previous = self.state.read_bytes()
        with patch.object(self.console.os, "replace", side_effect=PermissionError()):
            self.assertTrue(self.ask("6\r", fields=metadata()))
        self.assertEqual(previous, self.state.read_bytes())
        self.assertFalse(list(self.base.glob("*.tmp")))
        self.restart()
        self.assertFalse(self.ask(fields=metadata()))
        self.assertTrue(self.ask_resources())

    def test_request_expiring_during_save_does_not_persist(self):
        self.enable()
        save = self.console.save_decisions

        def delayed_save(grants):
            self.advance(2)
            return save(grants)

        self.console.save_decisions = delayed_save
        self.assertFalse(self.ask("6\r", fields=metadata()))
        self.restart()
        self.assertFalse(self.ask(fields=metadata()))

    def test_timer_does_not_remember_automatically(self):
        self.enable()
        self.controls("3\r")
        self.assertTrue(self.ask_resources())
        self.assertFalse(self.ask(fields=metadata()))
        self.restart()
        self.assertTrue(self.console.extended)
        self.assertFalse(self.ask_resources())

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

    def test_invalid_metadata_is_rejected_even_with_one_time_consent(self):
        self.enable()
        for preview in ('{"path":"../test"}', '{"path":"C:/test"}', '{"path":"CON"}',
                        '{"path":"a","path":"b"}', '{"path":"a","extra":true}', '[]', 'bad'):
            self.assertFalse(self.ask("Y", fields=metadata(preview=preview)))
            self.keys.clear()

    def test_broken_state_does_not_authorize(self):
        self.enable()
        self.assertTrue(self.ask("6\r", fields=metadata()))
        for value in (b"", b"\xff", b"{", b"[]", b'{"extended":true}', b"x" * 100_000):
            with self.subTest(length=len(value)):
                self.state.write_bytes(value)
                self.restart()
                self.assertFalse(self.console.extended)
                self.assertFalse(self.ask(fields=metadata()))


if __name__ == "__main__":
    unittest.main()
