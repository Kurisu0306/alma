"""Routing, scope, and least-privilege regressions. Does not touch running sessions."""

import asyncio
import json
import shlex
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SRC = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SRC))
import agent
import core_bridge as bridge

ID = "11111111-1111-4111-8111-111111111111"
CAT = f'model_catalog_json="{agent.HOME}/.local/share/codex-private/homes/personal/model-catalogs/0.180.0/abcdef/catalog-01234.json"'


class Routing(unittest.TestCase):
    def wrapper(self, file, tmp):
        text = Path(file).read_text()
        import re
        return re.sub(r"(?m)^software_root=/[^\n]+$", "software_root=" + tmp, text)

    def test_personal_preserves_user_instructions(self):
        launcher = str(agent.BASE / "bin/codex-personal")
        for flags in [[], ["-c", 'developer_instructions="custom"'], ["-c", 'model_instructions_file="/tmp/custom"']]:
            for action in [[], ["resume", ID]]:
                args = [agent.BYPASS, *flags, *action]
                self.assertEqual(agent.command("codex", args), [launcher, *args])

    def test_local_display(self):
        for method, params in [
            ("terminal.run", {"argv": [], "cwd": "/tmp"}),
            ("terminal.attach", {"terminal": "t1b", "observe": True}),
            ("terminal.attach", {"terminal": "t1b", "observe": False, "history": 0}),
        ]:
            old = dict(params)
            req = {"method": method, "params": params}
            self.assertTrue(bridge.light_display(req))
            self.assertEqual(params, {**old, "display": {"fg": "#202124", "bg": "#ffffff"}})
            self.assertFalse(bridge.light_display(req))
        extra = {"cell": [9, 18], "cursor": "#303030"}
        params = {"display": {**extra, "bg": None, "fg": None}}
        self.assertTrue(bridge.light_display({"method": "terminal.run", "params": params}))
        self.assertEqual(params["display"], {**extra, **bridge.LIGHT})

    def test_other_displays_unchanged(self):
        for method, params in [
            ("terminal.run", {"on": "remote"}),
            ("terminal.attach", {"terminal": "remote/t1"}),
            ("terminal.attach", {"terminal": "named"}),
            ("terminal.attach", {"terminal": "t1", "display": {"fg": "#ffffff"}}),
            ("terminal.run", {"display": {"bg": "#000000"}}),
            ("terminal.read", {"terminal": "t1"}),
        ]:
            req = {"method": method, "params": params}
            before = json.dumps(req)
            self.assertFalse(bridge.light_display(req))
            self.assertEqual(json.dumps(req), before)

    @unittest.skipUnless((agent.BASE / "bin/codex").is_file(), "requires installed launcher")
    def test_real_launcher_default_and_overrides(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            b = root / "bin"
            b.mkdir()
            router = b / "codex"
            router.write_text(self.wrapper(agent.BASE / "bin/codex", tmp))
            for name in agent.ENTRIES:
                path = b / ("codex-" + name)
                path.write_text("#!/bin/sh\necho " + name + "\n")
                path.chmod(0o700)
            for default in ("", *agent.ENTRIES):
                result = subprocess.check_output(
                    ["/bin/bash", router, "resume", ID],
                    env={"PATH": "/bin:/usr/bin", "CODEX_DEFAULT_ENTRY": default, "CODEX_HOME": "/unrelated"},
                    text=True,
                )
                self.assertEqual(result.strip(), default or "personal")

    @unittest.skipUnless((agent.BASE / "bin/codex-personal").is_file(), "requires installed wrappers")
    def test_concrete_wrapper_prefixes(self):
        # Verify the deployed shell prefixes against the matching rules, with mock node and homes.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "scripts").mkdir()
            (root / "codex/current/bin").mkdir(parents=True)
            (root / "codex/current/bin/codex.js").touch()
            homes = root / "private/homes"
            for entry in agent.ENTRIES:
                (homes / entry).mkdir(parents=True)
            (root / "codex/homes").symlink_to(homes, target_is_directory=True)
            (root / "scripts/codex-local-state.py").write_text("")
            (root / "scripts/codex-personal-isolation.py").write_text(
                "import sys\nfrom pathlib import Path\n"
                "assert sys.argv[1:3] == ['--print-home', '--']\n"
                "print((Path(__file__).parents[1] / 'codex/homes/personal').resolve(strict=True))\n"
            )
            node = root / "codex/node"
            node.write_text(
                "#!/usr/bin/python3 -I\nimport sys,json,os\n"
                "print(json.dumps([os.environ['CODEX_HOME'], sys.argv[2:]]))\n"
            )
            node.chmod(0o700)
            for entry in agent.ENTRIES:
                path = agent.BASE / "bin" / ("codex-" + entry)
                script = self.wrapper(path, tmp)
                res = subprocess.check_output(
                    ["/bin/bash", "-c", script, "test", "resume", ID],
                    env={"HOME": tmp, "PATH": "/bin:/usr/bin"},
                    text=True,
                )
                home, args = json.loads(res)
                self.assertEqual(home, str((homes / entry).resolve()))
                self.assertEqual(args, agent.PREFIX[entry] + ["resume", ID])

    def test_replay_and_permission_changes(self):
        for entry in agent.ENTRIES:
            tail = ["-m", "demo", "-c", 'model_reasoning_effort="high"', "resume", ID]
            catalog = ["-c", CAT] if entry == "personal" else []
            raw = ["codex", *agent.PREFIX[entry], *catalog, *tail]
            view = agent.normalize("codex", raw, ID, lambda sid: True)
            self.assertEqual(view[1:3], [agent.TAG + entry + ".inherit", "--yolo"])
            expected = str(agent.BASE / "bin" / ("codex-" + entry))
            self.assertEqual(agent.command("codex", view[1:]), [expected, *tail])
            self.assertEqual(
                agent.command("codex", [view[1], *view[3:]]),
                [expected, "--ask-for-approval", "on-request", "--sandbox", "workspace-write", *tail],
            )
            self.assertEqual(
                agent.command("codex", [agent.BYPASS, agent.TAG + entry, *tail]),
                [expected, agent.BYPASS, *tail],
            )

    def test_do_not_strip_unrecognized_route_or_catalog(self):
        raw = [
            "codex",
            *agent.PREFIX["personal"],
            "-c",
            'model_catalog_json="/tmp/other.json"',
            "-c",
            'model_providers.OpenAI.base_url="https://invalid.example"',
            "resume",
            ID,
        ]
        self.assertEqual(
            agent.normalize("codex", raw, ID, lambda _: False)[2:], raw[1 + len(agent.PREFIX["personal"]) :]
        )
        raw[3] = 'model_provider="Other"'
        self.assertEqual(agent.normalize("codex", raw, ID), raw)
        self.assertRaises(ValueError, agent.command, "codex", [], "/tmp/unknown")
        self.assertRaises(
            ValueError, agent.command, "codex", [agent.TAG + "personal"], str(agent.HOMES / "company-dev")
        )

    def test_permission_policy_from_database(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(agent, "DB", Path(tmp) / "threads.sqlite"):
            self.assertFalse(agent.stored_full(ID))
            self.assertFalse(agent.DB.exists())
            with sqlite3.connect(agent.DB) as db:
                db.execute("CREATE TABLE threads (id, approval_mode, sandbox_policy)")
                for mode, profile, expected in [
                    ("never", "disabled", True),
                    ("on-request", "disabled", False),
                    ("never", "workspace-write", False),
                ]:
                    db.execute("DELETE FROM threads")
                    db.execute("INSERT INTO threads VALUES(?,?,?)", (ID, mode, json.dumps({"type": profile})))
                    db.commit()
                    self.assertEqual(agent.stored_full(ID), expected)
            for flags in (
                ["-a", "on-request"],
                ["-s", "read-only"],
                ["-c", 'sandbox_mode="workspace-write"'],
                ["--profile", "x"],
            ):
                result = agent.normalize(
                    "codex", ["codex", *agent.PREFIX["personal"], *flags], ID, lambda _: True
                )
                self.assertNotIn("--yolo", result)

    def test_data_is_not_an_alma_launcher(self):
        self.assertRaises(ValueError, agent.command, "codex", [], str(agent.HOMES / "company-data"))
        old = ["codex", *agent.PREFIX["company-data"], "resume", ID]
        view = agent.normalize("codex", old, ID, lambda _: True)
        self.assertEqual(view[1], agent.TAG + "company-data.inherit")
        self.assertRaises(ValueError, agent.command, "codex", view[1:])
        with patch.dict(agent.SETTINGS, {"excludedModelGroups": ["reserved"]}):
            for args in [["--model", "magpie/reserved/model"], ["--model=magpie/reserved/model:high"]]:
                self.assertRaises(ValueError, agent.command, "agy", args)
            self.assertEqual(agent.command("agy", ["--model", "magpie/reserved-dev/model"])[1:3], ["agy", "run"])

    def test_agy(self):
        mag = ["agy", "--settings", str(agent.MAGPIE), "--model", "magpie/demo:high", agent.SKIP]
        view = agent.normalize("agy", mag, "")
        cmd = agent.command("agy", view[1:] + [agent.SKIP, "--resume", ID])
        self.assertEqual(
            cmd,
            [
                str(agent.BASE / "bin/magpie"),
                "agy",
                "run",
                agent.SKIP,
                "--model",
                "magpie/demo:high",
                "--resume",
                ID,
            ],
        )
        self.assertEqual(
            agent.command("agy", [agent.TAG + "native", "--resume", ID]),
            [str(agent.HOME / ".local/bin/agy"), "--resume", ID],
        )

    def test_codex_swarm_default_requires_local_opt_in(self):
        for option in (None, False, "true"):
            with patch.dict(agent.SETTINGS, {"defaultCodexBypass": option}):
                command = agent.command("codex", ["--no-daemon"])
                self.assertEqual(command[1:], ["--ask-for-approval", "on-request", "--sandbox", "workspace-write"])

    @patch.dict(agent.SETTINGS, {"defaultCodexBypass": True})
    def test_codex_swarm_default_only_for_new_workers(self):
        tool = str(agent.BASE / "bin/codex-personal")
        ask = ["--ask-for-approval", "on-request", "--sandbox", "workspace-write"]
        for model in ([], ["--model", "gpt-example"]):
            args = ["--no-daemon", *model]
            self.assertEqual(agent.command("codex", args), [tool, agent.BYPASS, *model])
            self.assertEqual(agent.command("codex", [agent.TAG + "personal", *args]), [tool, *ask, *model])
            self.assertEqual(agent.command("codex", [*args, "resume", ID]), [tool, *ask, *model, "resume", ID])
            self.assertEqual(agent.command("codex", args, str(agent.HOMES / "personal")), [tool, *ask, *model])
            for explicit in (["--sandbox", "read-only"], ["-a", "on-request"], ["--profile", "restricted"],
                             ["-c", 'sandbox_mode="read-only"'], [agent.BYPASS]):
                self.assertEqual(agent.command("codex", [*args, *explicit]), [tool, *model, *explicit])

    def test_delayed_codex_launch_still_uses_ask(self):
        for fresh in ({}, {"t1": 10}):
            with patch.object(bridge, "FRESH", fresh), patch.object(bridge.time, "monotonic", return_value=56):
                for cmd in [b"codex\r", b"codex -m example -c 'model_reasoning_effort=high'\r",
                            b"codex resume 123\r"]:
                    routed = bridge.launch_bytes("t1", cmd)
                    self.assertEqual(routed, bridge.LAUNCHER + b" " + cmd)
                    argv = shlex.split(routed.decode())
                    self.assertEqual(agent.command(argv[1], argv[2:])[1:5],
                                     ["--ask-for-approval", "on-request", "--sandbox", "workspace-write"])
        bypass = b"codex --dangerously-bypass-approvals-and-sandbox\r"
        argv = shlex.split(bridge.launch_bytes("t1", bypass).decode())
        self.assertEqual(agent.command(argv[1], argv[2:])[1:], [agent.BYPASS])

    def test_only_local_one_shot_attach_rewrites_codex(self):
        from unittest.mock import AsyncMock, Mock

        async def send(**kwargs):
            params = dict(terminal="t1", observe=False, history=0)
            params.update(kwargs)
            def frame(channel, data):
                return bridge.HEADER.pack(channel, 0, len(data)) + data
            reader = asyncio.StreamReader()
            request = json.dumps(dict(method="terminal.attach", params=params)).encode()
            reader.feed_data(frame(0, request) + frame(1, b"codex\r"))
            reader.feed_eof()
            writer = Mock(drain=AsyncMock())
            await bridge.first_input(reader, writer)
            return writer.write.call_args.args[0][bridge.HEADER.size:]

        self.assertEqual(asyncio.run(send()), bridge.LAUNCHER + b" codex\r")
        for args in [dict(observe=True), dict(history=30), dict(on="remote"), dict(terminal="host/t1")]:
            self.assertEqual(asyncio.run(send(**args)), b"codex\r")

    def test_unrelated_data_is_untouched(self):
        for payload in [
            b"codex resume 123\n",
            b"echo hi\r",
            b"codex --alma-entry=personal\nmore\r",
            b"hello",
            b"\x1b[200~agy\x1b[201~",
        ]:
            self.assertEqual(bridge.launch_bytes("t1", payload), payload)
        cmd = b"codex --alma-entry=personal -c 'a=\"b c\"' resume 123\r"
        self.assertEqual(bridge.launch_bytes("t1", cmd), bridge.LAUNCHER + b" " + cmd)
        self.assertEqual(bridge.launch_bytes("remote/t1", cmd), cmd)
        select = b"CODEX_HOME=/demo/dev "
        self.assertEqual(
            bridge.launch_bytes("t1", select + cmd), select + bridge.LAUNCHER + b" --select-home " + cmd
        )
        self.assertEqual(
            bridge.reply("terminal.read", b'{"result":{"data":"codex"}}\n'), b'{"result":{"data":"codex"}}\n'
        )


if __name__ == "__main__":
    unittest.main()
