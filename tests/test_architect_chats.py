"""Architect history and resume contracts with isolated boards and fake CLIs."""
import concurrent.futures
import json
import os
import subprocess
import sys
import unittest
import uuid

from tests.test_launcher import (
    FAKE_CLI_TEMPLATE, LauncherWorkspaceMixin, POLLUTED_SESSION_ENV, make_executable,
)


class ArchitectChatTests(LauncherWorkspaceMixin, unittest.TestCase):
    def setUp(self):
        self.ws = self.make_workspace()
        self.run_orch(self.ws, "init")
        self.history = self.ws["kit"] / "state/architect-chats.json"

    def cli(self, *args, **env):
        return subprocess.run(
            [sys.executable, str(self.ws["kit"] / "bin/orch")] + list(args),
            env=dict(self.ws["env"], **env), capture_output=True, text=True, timeout=10,
        )

    def chats(self):
        return json.loads(self.run_orch(self.ws, "architect-chat", "list", "--json").stdout)

    def save(self, provider, chat_id, title=""):
        self.run_orch(self.ws, "architect-chat", "save", "--provider", provider,
                      "--id", chat_id, "--title", title)

    def launch(self, *goals, **env):
        return subprocess.run(
            ["/bin/bash", str(self.ws["kit"] / "bin/architect"), "chat-test"] + list(goals),
            cwd=str(self.ws["proj"]), env=dict(self.ws["env"], FAKE_CLI_MODE="exit", **env),
            capture_output=True, text=True, input="", timeout=30,
        )

    def install_chat_cli(self, provider, command=None):
        name = "agy" if provider == "gemini" else provider
        source = FAKE_CLI_TEMPLATE.format(python=sys.executable, name=name)
        hook = '''
chat_id = os.environ.get("FAKE_CHAT_ID", "fresh-chat")
if NAME == "codex":
    os.environ["CODEX_THREAD_ID"] = chat_id
elif NAME == "agy":
    os.environ["ANTIGRAVITY_CONVERSATION_ID"] = chat_id
subprocess.run([sys.executable, str(Path(os.environ["ORCH_HOME"]) / "bin/orch"),
                "status", "--plain"], check=True, stdout=subprocess.DEVNULL)
'''
        source = source.replace('mode = os.environ.get("FAKE_CLI_MODE", "result")', hook + '\nmode = "exit"')
        make_executable(self.ws["fake_bin"] / (command or name), source)

    def test_save_refresh_list_and_forget_metadata_only(self):
        self.save("claude", "first", "  First\r\n goal\t" + "x" * 100)
        first = self.chats()[0]
        self.assertEqual(set(first), {"id", "provider", "title", "started", "last"})
        self.assertEqual(first["title"], ("First goal " + "x" * 100)[:80])
        self.assertGreater(first["started"], 0)
        self.assertEqual(first["started"], first["last"])
        self.save("codex", "second")
        self.assertEqual([chat["id"] for chat in self.chats()], ["second", "first"])
        self.save("claude", "first", "Replacement title")
        refreshed = self.chats()[0]
        self.assertEqual(refreshed["title"], first["title"])
        self.assertEqual(refreshed["started"], first["started"])
        self.assertGreater(refreshed["last"], first["last"])
        self.assertIn("first  claude  First goal", self.cli("architect-chat", "list").stdout)
        snap = json.loads(self.cli("snapshot", "--json").stdout)
        self.assertEqual(snap["architect"]["chats"], self.chats())
        sentinel = self.ws["home"] / "provider-chat-sentinel"
        sentinel.write_text("leave provider storage alone")
        self.run_orch(self.ws, "architect-chat", "forget", "first")
        self.assertEqual([chat["id"] for chat in self.chats()], ["second"])
        self.run_orch(self.ws, "architect-chat", "forget", "missing")
        self.assertEqual(sentinel.read_text(), "leave provider storage alone")
        self.save("codex", "second", "New goal")
        self.assertEqual(self.chats()[0]["title"], "New goal")  # An untitled chat gets its first goal.

    def test_keeps_fifty_newest_and_refresh_does_not_duplicate(self):
        for i in range(53):
            self.save("codex", "chat-%02d" % i)
        self.assertEqual([chat["id"] for chat in self.chats()],
                         ["chat-%02d" % i for i in range(52, 2, -1)])
        self.save("codex", "chat-03")
        self.assertEqual(self.chats()[0]["id"], "chat-03")
        self.assertEqual(len(json.loads(self.history.read_text())), 50)

    def test_concurrent_saves_keep_all_records(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(lambda i: self.save("codex", "concurrent-%d" % i), range(12)))
        self.assertEqual({chat["id"] for chat in self.chats()},
                         {"concurrent-%d" % i for i in range(12)})

    def test_ids_reject_options_paths_and_malformed_values(self):
        self.save("gemini", "valid.A_0-9")
        before = self.history.read_bytes()
        for chat_id in ("", "--last", "-x", ".hidden", "../chat", "a/b", "a\\b", "a b",
                        "a\n", "\u00e9", "a" * 129):
            with self.subTest(chat_id=chat_id):
                result = self.cli("architect-chat", "save", "--provider", "codex", "--id=" + chat_id)
                self.assertNotEqual(result.returncode, 0)
                result = self.cli("architect-chat", "forget", "--", chat_id)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.history.read_bytes(), before)
        self.save("codex", "A" * 128)
        self.assertEqual(len(self.chats()), 2)
        self.assertNotEqual(self.cli("architect-chat", "save", "--provider", "agy", "--id", "test").returncode, 0)

    def test_damaged_history_is_empty_and_repaired_by_save(self):
        self.save("claude", "example")
        valid = self.chats()[0]
        bad_records = [dict(valid, id="--last"), dict(valid, provider="unknown"),
                       dict(valid, title=None), dict(valid, started=True),
                       dict(valid, last=float("nan")), dict(valid, last="yesterday"),
                       dict(valid, title="x\ny"), dict(valid, title="x" * 81), {}]
        contents = [b"broken {", b"\xff", b"null", b"{}", b"[42]", b'"text"']
        contents += [json.dumps([record]).encode() for record in bad_records]
        for content in contents:
            with self.subTest(content=content):
                self.history.write_bytes(content)
                self.assertEqual(self.chats(), [])
                self.assertEqual(json.loads(self.cli("snapshot", "--json").stdout)["architect"]["chats"], [])
                self.save("gemini", "recovered")
                self.assertEqual([chat["id"] for chat in self.chats()], ["recovered"])

    def test_auto_capture_uses_actual_environment_on_any_board_call(self):
        for provider, variable in (("claude", "CLAUDE_CODE_SESSION_ID"), ("codex", "CODEX_THREAD_ID"), ("gemini", "ANTIGRAVITY_CONVERSATION_ID")):
            for command in (("hb", "architect", "--status", "idle"), ("architect", "--json"),
                            ("snapshot", "--json"), ("ls", "--json"), ("--help",)):
                with self.subTest(provider=provider, command=command):
                    chat_id = provider + "-" + command[0].strip("-")
                    result = self.cli(*command, ORCH_AGENT="architect", ORCH_ARCHITECT_TITLE="Goal\ntext",
                                      **{variable: chat_id})
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(self.chats()[0]["id"], chat_id)
                    self.assertEqual(self.chats()[0]["provider"], provider)
                    self.assertEqual(self.chats()[0]["title"], "Goal text")

    def test_workers_and_invalid_environment_ids_are_never_captured(self):
        for agent in ("codex", "gemini", "sonnet", "local", "user", "claude"):
            result = self.cli("hb", "architect", "--status", "idle", ORCH_AGENT=agent,
                              CODEX_THREAD_ID="worker-codex", ANTIGRAVITY_CONVERSATION_ID="worker-agy",
                              ORCH_ARCHITECT_PROVIDER="codex")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(self.chats(), [])
        for variable in ("CODEX_THREAD_ID", "ANTIGRAVITY_CONVERSATION_ID"):
            for chat_id in ("--last", "../chat", "bad\n", "x" * 129):
                result = self.cli("ls", "--json", ORCH_AGENT="architect", **{variable: chat_id})
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.chats(), [])

    def test_new_chat_is_saved_for_each_provider_in_terminal_and_app(self):
        for frontend in ("tmux", "app"):
            for provider in ("claude", "codex", "gemini"):
                with self.subTest(frontend=frontend, provider=provider):
                    self.run_orch(self.ws, "architect", provider)
                    self.install_chat_cli(provider)
                    chat_id = provider + "-" + frontend
                    self.history.write_text("damaged")
                    result = self.launch("First goal", ORCH_FRONTEND=frontend,
                                         FAKE_CHAT_ID=chat_id, **POLLUTED_SESSION_ENV)
                    self.assertEqual(result.returncode, 0, (result.stdout, result.stderr))
                    record = self.read_records(self.ws)[-1]
                    for key in POLLUTED_SESSION_ENV:
                        self.assertNotIn(key, record["env"])
                    chats = self.chats()
                    self.assertEqual(len(chats), 1)
                    if provider == "claude":
                        chat_id = record["argv"][record["argv"].index("--session-id") + 1]
                        self.assertEqual(str(uuid.UUID(chat_id)), chat_id)
                    self.assertEqual((chats[0]["id"], chats[0]["provider"], chats[0]["title"]),
                                     (chat_id, provider, "First goal"))

    def test_claude_chat_without_a_goal_is_saved_by_its_first_board_call(self):
        self.run_orch(self.ws, "architect", "claude")
        result = self.launch(ORCH_FRONTEND="app")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--session-id", self.read_records(self.ws)[-1]["argv"])
        self.assertEqual(self.chats(), [])
        self.cli("hb", "architect", "--status", "idle", ORCH_AGENT="architect",
                 ORCH_ARCHITECT_PROVIDER="claude", CLAUDE_CODE_SESSION_ID="used-chat")
        self.assertEqual([chat["id"] for chat in self.chats()], ["used-chat"])

    def without_settings(self, argv, provider="codex"):
        """The arguments without the ones that give Codex its project, which must be there."""
        kept, passed = [], []
        for arg in argv:
            if arg.startswith("shell_environment_policy.set."):
                self.assertEqual(kept.pop(), "-c")
                passed.append(arg)
            else:
                kept.append(arg)
        home = "shell_environment_policy.set.ORCH_HOME=" + json.dumps(str(self.ws["kit"]))
        self.assertEqual(home in passed, provider == "codex")
        return kept

    def test_resume_arguments_for_all_providers_and_custom_commands(self):
        for provider, name in (("claude", "claude"), ("codex", "codex"), ("gemini", "agy")):
            for custom in (False, True):
                for goal in ("", "Continue the previous goal", "--literal-goal"):
                    with self.subTest(provider=provider, custom=custom, goal=goal):
                        self.run_orch(self.ws, "architect", "gemini" if provider != "gemini" else "codex",
                                      "--model", "other-model", "--effort", "high")
                        chat_id = provider + "-saved"
                        self.save(provider, chat_id, "Original goal")
                        before = self.chats()[0]
                        env = {"ORCH_FRONTEND": "app", "ORCH_ARCHITECT_RESUME": chat_id}
                        if custom:
                            command = name + "-wrapper"
                            make_executable(self.ws["fake_bin"] / command,
                                            FAKE_CLI_TEMPLATE.format(python=sys.executable, name=name))
                            env["ARCHITECT_" + provider.upper() + "_CMD"] = command + " --model custom-model"
                        result = self.launch(*([goal] if goal else []), **env)
                        self.assertEqual(result.returncode, 0, (result.stdout, result.stderr))
                        record = self.read_records(self.ws)[-1]
                        self.assertEqual(record["cli"], name)
                        argv = self.without_settings(record["argv"], provider)
                        flag = {"claude": "--resume", "codex": "resume", "gemini": "--conversation"}[provider]
                        self.assertEqual(argv[argv.index(flag) + 1], chat_id)
                        self.assertNotIn("--session-id", argv)
                        # Claude needs its instructions on every start, the others keep them in the chat.
                        self.assertEqual("--append-system-prompt" in argv, provider == "claude")
                        self.assertNotIn("--last", argv)
                        self.assertNotIn("--continue", argv)
                        self.assertNotIn("other-model", argv)
                        self.assertNotIn("--effort", argv)
                        self.assertNotIn("model_reasoning_effort=high", argv)
                        self.assertEqual(any("orchestrator" in arg for arg in argv), provider == "claude")
                        if goal:
                            self.assertEqual(argv[-1], goal)
                            self.assertEqual(argv[-2], "--prompt-interactive" if provider == "gemini" else "--")
                        else:
                            self.assertEqual(argv[-1], chat_id)
                            self.assertNotIn("--prompt-interactive", argv)
                        if custom:
                            self.assertEqual(argv[:2], ["--model", "custom-model"])
                        elif provider == "codex":
                            self.assertEqual(argv[:5], ["--sandbox", "workspace-write",
                                                       "--ask-for-approval", "on-request", "resume"])
                        after = self.chats()[0]
                        self.assertEqual(after["started"], before["started"])
                        self.assertEqual(after["title"], "Original goal")
                        self.assertGreater(after["last"], before["last"])
                        self.assertNotEqual(json.loads(self.cli("architect", "--json").stdout)["provider"], provider)

    def test_resume_keeps_same_provider_options_and_external_directory(self):
        self.run_orch(self.ws, "architect", "codex", "--model", "chosen", "--effort", "high")
        self.save("codex", "saved")
        result = self.launch("Next", ORCH_FRONTEND="app", ORCH_ARCHITECT_RESUME="saved",
                             ORCH_PROJECT_ROOT=str(self.ws["home"]))
        self.assertEqual(result.returncode, 0, result.stderr)
        argv = self.without_settings(self.read_records(self.ws)[-1]["argv"])
        self.assertEqual(argv[4:], ["resume", "--model", "chosen", "-c", "model_reasoning_effort=high",
                                    "--add-dir", str(self.ws["kit"]), "saved", "--", "Next"])

    def test_unknown_and_invalid_resume_refused_before_team_or_provider_starts(self):
        self.save("claude", "known")
        before = self.history.read_bytes()
        for chat_id in ("unknown", "", "--last", "../chat", "a\nb", "x" * 129):
            result = self.launch(ORCH_ARCHITECT_RESUME=chat_id)
            self.assertEqual(result.returncode, 4, (chat_id, result.stderr))
            self.assertIn("Unknown or invalid architect chat id", result.stderr)
            self.assertEqual(self.read_records(self.ws), [])
            self.assertEqual(self.history.read_bytes(), before)
            self.assertFalse((self.ws["kit"] / "state/team.json").exists())
        self.history.write_text("broken")
        result = self.launch(ORCH_ARCHITECT_RESUME="known")
        self.assertEqual(result.returncode, 4)
        self.assertEqual(self.read_records(self.ws), [])


if __name__ == "__main__":
    unittest.main()
