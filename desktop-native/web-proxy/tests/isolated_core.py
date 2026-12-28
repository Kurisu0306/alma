"""Run real Alma and HC in a throwaway HOME. Stand-ins only, no account or model calls."""

import ctypes
import json
import os
import shlex
import shutil
import signal
import socket
import sqlite3
import subprocess as sp
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

SRC = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SRC))
import agent

ID = "11111111-1111-4111-8111-111111111111"
LAUNCHER = Path(sys.argv[1] if len(sys.argv) > 1 else "/opt/alma-server/bin/alma-server").resolve()
CORE = Path(shutil.which("hc")).resolve()
DISPLAY_PROBE = r"""
import os, select, termios, time, tty
from pathlib import Path

original = termios.tcgetattr(0)
reply = b""
try:
    tty.setraw(0)
    os.write(1, b"\033]10;?\007\033]11;?\007")
    end = time.monotonic() + 1
    while time.monotonic() < end and select.select([0], [], [], 0.2)[0]:
        part = os.read(0, 512)
        if not part:
            break
        reply += part
        if reply.count(b"\007") + reply.count(b"\033\\") >= 2:
            break
finally:
    termios.tcsetattr(0, termios.TCSANOW, original)
(Path.home() / "display.bin").write_bytes(reply)
"""
FAKE = r"""#include <stdio.h>
#include <unistd.h>
#include <string.h>
int main(int argc, char **argv) {
 if(argc==2 && !strcmp(argv[1],"--version")) {puts("codex-cli 0.180.0");return 0;}
 puts("OpenAI Codex (v0.180.0)\r\n\r\n› Write tests for @filename\r\n\r\n  ? for shortcuts   100% context left");
 fflush(stdout);sleep(180);return 0;
}
"""
SNAPSHOT = """
const ws=new WebSocket('ws://127.0.0.1:'+process.argv[1]+'/ws/herdr')
setTimeout(()=>process.exit(1),5000).unref()
ws.onmessage=e=>{
 const x=JSON.parse(e.data);if(!x.snapshot)return
 const out={}
 function walk(o){
   if(!o||typeof o!=='object')return
   if(o.pane_id&&o.agent)out[o.pane_id]=o.permission_mode
   Object.values(o).forEach(walk)
 }
 walk(x);console.log(JSON.stringify(out));ws.close()
}
"""


def install(root):
    for sub in ("bin", "mock", "alma", "run", "work", ".local/bin", ".local/state/codex-sqlite"):
        (root / sub).mkdir(mode=0o700, parents=True, exist_ok=True)
    for exe in ["hc", "herdr-core"]:
        (root / "bin" / exe).symlink_to(CORE)
    for module in ("agent.py", "core_bridge.py"):
        shutil.copy(SRC / module, root / "alma" / module)
    sp.run(["/usr/bin/gcc", "-x", "c", "-o", root / "mock/codex", "-"], input=FAKE, text=True, check=True)
    (root / "alma/routes.local.json").write_text(json.dumps({"hosts": agent.HOSTS, "defaultCodexBypass": True}))
    shutil.copy(root / "mock/codex", root / "mock/agy")
    (root / "mock/display.py").write_text(DISPLAY_PROBE)

    def script(target, body):
        p = root / target
        p.write_text("#!/bin/bash\nset -eu\n" + body + "\n")
        p.chmod(0o700)

    for entry in agent.ENTRIES:
        (root / "codex/homes" / entry).mkdir(parents=True)
        script(
            "bin/codex-" + entry,
            'if [[ " $* " == *" -m example "* ]]; then /usr/bin/python3 -I "$HOME/mock/display.py"; fi\n'
            'echo "'
            + entry
            + ' $*" >> "$HOME/start.log"\nexec "$HOME/mock/codex" '
            + shlex.join(agent.PREFIX[entry])
            + ' "$@"',
        )
    # Simulate an interactive bare launch from hc-tui.
    (root / "bin/codex").symlink_to(root / "bin/codex-personal")
    script(
        "bin/magpie",
        '''echo "magpie $*" >> "$HOME/start.log"
shift 2
exec "$HOME/mock/agy" --settings "$HOME/.gemini/antigravity-cli/magpie-settings.json" "$@"''',
    )
    script(
        ".local/bin/agy",
        '''echo "native $*" >> "$HOME/start.log"
exec "$HOME/mock/agy" "$@"''',
    )
    (root / "bin/agy").symlink_to(root / ".local/bin/agy")
    with sqlite3.connect(root / ".local/state/codex-sqlite/state_5.sqlite") as db:
        db.execute("CREATE TABLE threads (id, approval_mode, sandbox_policy)")
        db.execute("INSERT INTO threads VALUES(?,?,?)", (ID, "never", '{"type":"disabled"}'))


def run(root):
    install(root)
    env = {
        "HOME": str(root),
        "USER": "tester",
        "LOGNAME": "tester",
        "SHELL": "/bin/bash",
        "LANG": "C.UTF-8",
        "PATH": f"{root}/bin:/usr/bin:/bin",
        "ALMA_DATA_DIR": str(root / "alma-data"),
        "XDG_CONFIG_HOME": str(root / ".config"),
        "XDG_DATA_HOME": str(root / ".local/share"),
        "XDG_CACHE_HOME": str(root / ".cache"),
        "XDG_RUNTIME_DIR": str(root / "run"),
        "XDG_STATE_HOME": str(root / ".local/state"),
        "HC_SESSION": "default",
        "ALMA_AUTO_UPDATE": "0",
        "ALMA_TOOL_APPROVAL": "deny",
        "ALMA_HERDR_SLEEP": "0",
        "ALMA_HERDR_AUTOSTART": "0",
        "HERDR_SOCKET_PATH": str(root / "none.sock"),
        "HTTP_PROXY": "http://127.0.0.1:1",
        "HTTPS_PROXY": "http://127.0.0.1:1",
        "NO_PROXY": "127.0.0.1,localhost",
        "ALMA_SERVER_SUPERVISED": "1",
    }

    def hc(*args):
        return json.loads(sp.check_output([root / "bin/hc", *args], env=env, cwd=root / "work", timeout=6))

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    assert port not in (23001, 23002)

    def req(route, body=None):
        r = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/herdr/" + route,
            json.dumps(body).encode() if body else None,
            {"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(r, timeout=20) as res:
            return json.load(res)

    def snapshot():
        return json.loads(
            sp.check_output(
                ["/opt/alma-server/runtime/node", "-e", SNAPSHOT, str(port)], env=env, text=True, timeout=7
            )
        )

    def last():
        return (root / "start.log").read_text().splitlines()[-1]

    def cycle(pane, app, expected):
        for mode in ["ask", "bypass"]:
            r = req("permission-mode", {"pane_id": pane, "mode": mode, "session_id": ID, "agent": app})
            assert r["result"]["permission_mode"] == mode, r
            s = last()
            assert (
                s.startswith(expected + " ")
                and ID in s
                and "model_provider=" not in s
                and "--alma-entry" not in s
            ), s
            if app == "codex":
                assert "developer_instructions=" not in s and "model_instructions_file=" not in s, s
                assert ("--ask-for-approval on-request --sandbox workspace-write" in s) == (mode == "ask"), s
                assert (agent.BYPASS in s) == (mode == "bypass"), s
            else:
                assert s.count(agent.SKIP) == int(mode == "bypass"), s
            assert snapshot()[pane] == mode
        print(expected, "Ask ↔ Bypass with resume OK", flush=True)

    def launch(agent, account=None, args=None, mode="bypass"):
        payload = {
            "id": "test-" + str(time.time_ns()),
            "workspace_id": wid,
            "prompt": "",
            "agent": agent,
            "args": args or [],
        }
        if mode is not None:
            payload["permission_mode"] = mode
        if account:
            payload["account"] = account
        result = req("launch", payload)
        assert result["state"] == "done", result
        return result["pane_id"]

    children = []
    sock = root / "run/herdr-core/default.sock"
    try:
        hc("server", "start")
        assert sock.is_socket() and hc("ls")["terminals"] == []
        t = hc(
            "run", "--bg", "--label", "herdr.space=probe", "--label", "herdr.tab=probe", "/bin/bash", "--norc"
        )["address"]
        hc("label", t, "alma.session=codex:id:" + ID, "alma.session.by=codex-3")
        hc("send", t, "codex resume " + ID)
        (root / ".local/state/herdr-core/default/default.sock").symlink_to(sock)
        bridge = root / ".local/state/alma-core/view.sock"
        children.append(sp.Popen([root / "alma/core_bridge.py"], env=env, cwd=root, start_new_session=True))
        for _ in range(40):
            if bridge.is_socket():
                break
            time.sleep(0.05)
        assert bridge.is_socket()
        with (root / "server.log").open("w") as log:
            children.append(
                sp.Popen(
                    [LAUNCHER, "serve", "--port", str(port)],
                    env=dict(env, HC_SOCKET=str(bridge)),
                    cwd=root,
                    stdout=log,
                    stderr=sp.STDOUT,
                    start_new_session=True,
                )
            )
        for _ in range(65):
            time.sleep(0.1)
            try:
                w = req("workspaces")["workspaces"]
                if w and w[0]["chats"][0]["agent"] == "codex":
                    break
            except OSError:
                pass
        assert all(str(root) in ws["folder"] for ws in w)
        wid = w[0]["workspace_id"]
        models = req("models?agent=codex&fast=1")
        assert isinstance(models["models"], list) and isinstance(models["efforts"], list)
        assert models["launch"]["model"] == ["-m", "{model}"]
        assert models["launch"]["effort"] == ["-c", "model_reasoning_effort={effort}"]
        print("Codex picker and launch contract OK", flush=True)
        assert req("accounts")["accounts"] == []
        accounts = {
            e: req("accounts", {"agent": "codex", "name": e, "dir": str(root / "codex/homes" / e)})["account"][
                "id"
            ]
            for e in agent.ENTRIES
        }
        time.sleep(0.8)
        modes = snapshot()
        assert modes["hc:" + t] == "bypass", modes
        r = req("restart-agent", {"pane_id": "hc:" + t, "agent": "codex", "session_id": ID})
        assert "error" not in r and last() == "personal resume " + ID, (r, last())
        print("Inherited Full Access, no privilege flags or credential flags replayed", flush=True)
        cycle("hc:" + t, "codex", "personal")
        launch("codex", args=["-m", "example", "-c", "model_reasoning_effort=persistent"])
        assert "developer_instructions=" not in last() and "model_instructions_file=" not in last(), last()
        assert last().startswith("personal ") and "-m example -c model_reasoning_effort=persistent" in last(), last()
        colors = (root / "display.bin").read_bytes()
        assert b"]10;rgb:2020/2121/2424" in colors and b"]11;rgb:ffff/ffff/ffff" in colors, colors
        print("Local terminal OSC 10/11 light palette OK", flush=True)
        launch("codex", accounts["company-dev"], args=["-m", "gpt-example", "-c", "model_reasoning_effort=high"])
        assert last().startswith("company-dev ") and "-m gpt-example -c model_reasoning_effort=high" in last(), last()
        print("Default Personal and Company Dev routes OK", flush=True)
        launch("codex", mode="ask")
        assert last() == "personal --ask-for-approval on-request --sandbox workspace-write", last()
        launch("codex", args=["--no-daemon", "--model", "gpt-example"], mode=None)
        assert last() == "personal " + agent.BYPASS + " --model gpt-example", last()
        print("Explicit Web Ask and untagged Swarm default OK", flush=True)
        for model, entry in [("magpie/example/model:xhigh", "magpie"), ("gemini-example", "native")]:
            pane = launch("agy", args=["--model", model])
            assert last().startswith(entry + " "), last()
            cycle(pane, "agy", entry)
            assert model in last()
    finally:
        for child in reversed(children):
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(4)
                except sp.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
        if sock.is_socket():
            for tty in hc("ls")["terminals"]:
                if tty["cwd"].startswith(str(root)):
                    hc("kill", tty["address"])
            hc("server", "stop")
        for _ in range(40):
            try:
                if os.waitpid(-1, os.WNOHANG)[0] == 0:
                    time.sleep(0.05)
            except ChildProcessError:
                break


if __name__ == "__main__":
    def interrupt(signum, frame):
        raise TimeoutError("isolated check interrupted")

    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGALRM, interrupt)
    signal.alarm(180)
    ctypes.CDLL(None).prctl(36, 1, 0, 0, 0)
    with tempfile.TemporaryDirectory(prefix="alma-", dir="/var/tmp") as tmp:
        run(Path(tmp))
