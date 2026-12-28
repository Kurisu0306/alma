#!/usr/bin/python3 -IB
"""Private Alma-only view of the local HC socket. See README for supported protocol."""

import asyncio
import functools
import json
import os
import re
import stat
import struct
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent

STATE = Path.home() / ".local/state"
UPSTREAM = STATE / "herdr-core/default/default.sock"
SOCKET = STATE / "alma-core/view.sock"
LAUNCHER = os.fsencode(Path(__file__).resolve().with_name("agent.py"))
HEADER = struct.Struct("<IBI")
LOCAL = re.compile(r"t[0-9a-z]+")
LIGHT = {"fg": "#202124", "bg": "#ffffff"}
# An Alma start is a single command terminated by CR in a non-observing, zero-history attach.
START = re.compile(rb"(?P<env>CODEX_HOME=[\w/.-]+ )?(?P<kind>codex|agy)(?P<args> [^\x00-\x1f]*)?\r")
FRESH = {}
SERVING = set()


def light_display(req):
    """Use Alma's light palette for local OSC 10/11 queries, including before the first viewer."""
    method = req.get("method")
    p = req.get("params")
    if method not in ("terminal.run", "terminal.attach") or not isinstance(p, dict) or p.get("on"):
        return False
    if method == "terminal.attach":
        addr = p.get("terminal")
        if not isinstance(addr, str) or not LOCAL.fullmatch(addr):
            return False
    display = p.get("display")
    if display is None:
        display = {}
    # An explicit foreground or background indicates a viewer-selected palette.
    if not isinstance(display, dict) or display.get("fg") is not None or display.get("bg") is not None:
        return False
    p["display"] = {**display, **LIGHT}
    return True


@functools.lru_cache(maxsize=512)
def full(session, tick):
    return agent.stored_full(session)


def edit_terminal(term):
    fg = term.get("foreground") or {}
    if not LOCAL.fullmatch(term.get("address", "")) or fg.get("name") not in ("codex", "agy"):
        return False
    session = (term.get("labels") or {}).get("alma.session", "").removeprefix("codex:id:")
    argv = fg.get("argv") or []
    if not all(isinstance(a, str) for a in argv):
        return False
    new = agent.normalize(fg["name"], argv, session, lambda sid: full(sid, int(time.monotonic() / 5)))
    if new == argv:
        return False
    fg["argv"] = new
    return True


def reply(method, line):
    if method not in ("terminal.list", "terminal.get", "terminal.run"):
        return line
    try:
        result = json.loads(line)
        data = result["result"]
        if method == "terminal.run":
            now = time.monotonic()
            FRESH[data["address"]] = now
            for addr, stamp in list(FRESH.items()):
                if now - stamp > 45:
                    FRESH.pop(addr, None)
        elif method == "terminal.list":
            changed = [edit_terminal(term) for term in data["terminals"]]
            if any(changed):
                return json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"
        elif edit_terminal(data):
            return json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"
    except (KeyError, ValueError, TypeError, AttributeError):
        pass
    return line


def launch_bytes(addr, payload):
    """Keep Alma's exact quoting. No command parsing or interpolation of agent arguments."""
    match = START.fullmatch(payload)
    if not match or not LOCAL.fullmatch(addr):
        return payload
    args = match["args"] or b""
    fresh = time.monotonic() - FRESH.pop(addr, -100) < 45
    # A workspace shell can wait indefinitely for its first prompt, including
    # across a bridge restart. Codex needs the launcher to enforce Ask even
    # without a selected home. Only agy uses freshness for native launches.
    if match["kind"] != b"codex" and not (fresh or match["env"] or b" --alma-entry=" in args or b" --model magpie/" in args):
        return payload
    pos = match.start("kind")
    # Only an explicit assignment made by Alma selects an account. A shell
    # might have inherited a different CODEX_HOME from its parent.
    select = b" --select-home" if match["env"] else b""
    return payload[:pos] + LAUNCHER + select + b" " + payload[pos:]


async def copy(reader, writer):
    while data := await reader.read(65536):
        writer.write(data)
        await writer.drain()
    writer.write_eof()


async def first_input(reader, writer):
    # HC generation 1 framed mode. Set the viewer palette in the attach request.
    # Only inspect command bytes on a one-shot local attach.
    addr = ""
    for _ in range(8):
        header = await reader.readexactly(HEADER.size)
        channel, kind, n = HEADER.unpack(header)
        if n > 65536:
            writer.write(header)
            break
        data = await reader.readexactly(n)
        passthrough = False
        if channel == 0 and kind == 0:
            try:
                req = json.loads(data)
                p = req["params"]
                if light_display(req):
                    data = json.dumps(req, ensure_ascii=False, separators=(",", ":")).encode()
                if (req["method"] == "terminal.attach" and not p.get("on")
                        and p.get("observe") is False and p.get("history") == 0):
                    addr = p["terminal"]
                else:
                    passthrough = True
            except (ValueError, TypeError, KeyError, AttributeError):
                passthrough = True
        elif channel and kind == 0:
            if addr:
                data = launch_bytes(addr, data)
            passthrough = True
        writer.write(HEADER.pack(channel, kind, len(data)) + data)
        await writer.drain()
        if passthrough:
            break
    await copy(reader, writer)


async def connection(client, out):
    task_ref = asyncio.current_task()
    SERVING.add(task_ref)
    tasks = []
    upstream = None
    try:
        initial = await client.readline()
        if not initial:
            return
        req = json.loads(initial)
        method = req.get("method")
        if light_display(req):
            initial = json.dumps(req, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"
        framed = method == "hello" and (req.get("params") or {}).get("framed")
        incoming, upstream = await asyncio.open_unix_connection(UPSTREAM, limit=64 << 20)
        upstream.write(initial)
        await upstream.drain()
        tasks.append(asyncio.create_task((first_input if framed else copy)(client, upstream)))
        if method in ("terminal.list", "terminal.get", "terminal.run"):
            line = await incoming.readline()
            out.write(reply(method, line))
            await out.drain()
        tasks.append(asyncio.create_task(copy(incoming, out)))
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        if tasks[0] in done and not tasks[0].exception():
            # A half-close after sending a request still expects a response.
            await tasks[1]
    except (OSError, asyncio.IncompleteReadError, ValueError):
        pass
    finally:
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        if upstream:
            upstream.close()
        out.close()
        SERVING.discard(task_ref)


async def main():
    os.umask(0o077)
    SOCKET.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = SOCKET.parent.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        sys.exit("Expected private socket directory")
    if SOCKET.is_socket():
        try:
            _, writer = await asyncio.open_unix_connection(SOCKET)
        except ConnectionRefusedError:
            SOCKET.unlink()
        else:
            writer.close()
            sys.exit("Alma core bridge already running")
    async with await asyncio.start_unix_server(connection, SOCKET, limit=64 << 20) as server:
        print("Alma core bridge ready", flush=True)
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
