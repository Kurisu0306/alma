#!/usr/bin/python3 -I
"""Translate Alma restart flags back to the installed launchers. Never shell-evaluate arguments."""

import hashlib
import json
import os
import re
import sqlite3
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
HOME = Path.home()
HOMES = BASE / "codex/homes"
MAGPIE = HOME / ".gemini/antigravity-cli/magpie-settings.json"
DB = HOME / ".local/state/codex-sqlite/state_5.sqlite"
ENTRIES = ("personal", "company-dev")
TAG = "--alma-entry="
BYPASS = "--dangerously-bypass-approvals-and-sandbox"
SKIP = "--dangerously-skip-permissions"
UUID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
# Exact ordered prefixes of the three installed launchers. No wildcard provider overrides.
COMMON = ["-c", 'model_provider="OpenAI"']
STORE = ["-c", 'cli_auth_credentials_store="file"']
PREFIX = {
    "personal": [
        "--no-daemon",
        *COMMON,
        "-c",
        "model_providers.OpenAI.requires_openai_auth=true",
        "-c",
        'model_providers.OpenAI.wire_api="responses"',
        "-c",
        'chatgpt_base_url="https://chatgpt.com/backend-api/"',
        "-c",
        'forced_login_method="chatgpt"',
        *STORE,
    ],
}
# Private provider hosts are read from the installation, never from the repository.
ROUTES = Path(__file__).with_name("routes.local.json")
SETTINGS = json.loads(ROUTES.read_text()) if ROUTES.exists() else {}
HOSTS = SETTINGS.get("hosts", {})
# Recognize old data panes so a permission change cannot replay their
# provider arguments as Personal. ENTRIES rejects their tag on launch.
for entry, retries in [("company-dev", 12), ("company-data", 50)]:
    host = HOSTS.get(entry, entry + ".invalid")
    if not re.fullmatch(r"[a-zA-Z0-9.-]+", host):
        raise ValueError("Invalid provider name")
    capability = ["-c", 'model_providers.OpenAI.capabilities.remote_compaction="unsupported"']
    PREFIX[entry] = [
        *COMMON,
        "-c",
        f'model_providers.OpenAI.base_url="https://{host}"',
        *(capability if entry == "company-dev" else []),
        "-c",
        f"model_providers.OpenAI.request_max_retries={retries}",
        "-c",
        f"model_providers.OpenAI.stream_max_retries={retries}",
        "-c",
        'forced_login_method="api"',
        *STORE,
    ]
CATALOG = re.compile(
    r'model_catalog_json="(?:' + "|".join(re.escape(str(p)) for p in (
        HOMES, HOMES.resolve(),
        HOME / ".local/share/codex-private/homes",
        *(Path(p) for p in SETTINGS.get("catalogRoots", [])),
    )) + r')/personal/model-catalogs/[\w.-]+/[0-9a-f]+/catalog-[0-9a-f]+\.json"'
)
POLICY = (
    "-s",
    "--sandbox",
    "-a",
    "--ask-for-approval",
    "--yolo",
    BYPASS,
    "--approve-for-me",
    "--full-auto",
    "--permissions",
    "--permission-profile",
    "-p",
    "--profile",
)


def has_policy(args):
    return any(
        a.split("=", 1)[0] in POLICY
        or re.match(
            r"^(?:-c=?|--config=)?[\x22\x27 ]*(?:approval_policy|sandbox_mode|default_permissions|permissions|features\.guardian_approval)\b",
            a,
        )
        for a in args
    )


def stored_full(session):
    if not UUID.fullmatch(session):
        return False
    try:
        conn = sqlite3.connect(DB.as_uri() + "?mode=ro", uri=True, timeout=0.03)
        try:
            row = conn.execute(
                "SELECT approval_mode,sandbox_policy FROM threads WHERE id=?", (session,)
            ).fetchone()
            return bool(
                row
                and row[0] == "never"
                and json.loads(row[1]).get("type") in ("disabled", "danger-full-access")
            )
        finally:
            conn.close()
    except (sqlite3.Error, ValueError, AttributeError, TypeError):
        return False


def option(args, name):
    for i, a in enumerate(args):
        if a.startswith(name + "="):
            return a[len(name) + 1 :]
        if a == name and i + 1 < len(args):
            return args[i + 1]
    return ""


def normalize(name, argv, session, full=stored_full):
    """Only adjust the foreground metadata exposed to Alma. Never mutate Core's records."""
    if not argv or Path(argv[0]).name != name:
        return argv
    args = argv[1:]
    if name == "codex":
        for entry, prefix in PREFIX.items():
            if args[: len(prefix)] == prefix:
                args = args[len(prefix) :]
                break
        else:
            return argv
        if entry == "personal" and len(args) >= 2 and args[0] == "-c" and CATALOG.fullmatch(args[1]):
            args = args[2:]
        if not session and len(args) >= 2 and args[-2] == "resume" and UUID.fullmatch(args[-1]):
            session = args[-1]
        # A missing --yolo on the next invocation means the user chose Ask.
        # Only synthesize it when the actual session policy confirms both parts.
        if not has_policy(args) and full(session):
            return [argv[0], TAG + entry + ".inherit", "--yolo", *args]
        return [argv[0], TAG + entry, *args]
    if name == "agy":
        magpie = option(args, "--settings") == str(MAGPIE) or option(args, "--model").startswith("magpie/")
        return [argv[0], TAG + ("magpie" if magpie else "native"), *args]
    return argv


def command(name, args, account=""):
    tags = [a[len(TAG) :] for a in args if a.startswith(TAG)]
    if len(tags) > 1:
        raise ValueError("Repeated Alma entry")
    tag = tags[0] if tags else ""
    args = [a for a in args if not a.startswith(TAG)]
    if name == "codex":
        # A running pre-rollback pane can replay its old -c override on restart.
        # Drop only that exact value, preserving the user's own Codex settings.
        for i in range(len(args) - 1):
            if args[i] == "--":
                break
            if args[i] == "-c" and args[i + 1].startswith("developer_instructions="):
                if hashlib.sha256(args[i + 1].encode()).hexdigest() == (
                    "391014053ef469725c59c71f47d7da9e3b9e9b161a37162ba6360472de02093a"
                ):
                    del args[i:i + 2]
                    break
        entry = tag.removesuffix(".inherit")
        if account:
            choice = next((e for e in ENTRIES if Path(account).resolve() == (HOMES / e).resolve()), None)
            if not choice or (entry and choice != entry):
                raise ValueError("Unknown or conflicting Alma Codex account")
            entry = choice
        entry = entry or "personal"
        if entry not in ENTRIES:
            raise ValueError("Unknown Codex entry")
        # Alma's task/Swarm launch prepends --no-daemon, unlike a fresh Web
        # Ask (bare argv) or a replay (tagged and/or resume). Recognize only
        # the worker shapes emitted by MemberArgs, never arbitrary commands.
        new_worker = SETTINGS.get("defaultCodexBypass") is True and not (tag or account) and (
            args == ["--no-daemon"]
            or (len(args) == 3 and args[:2] == ["--no-daemon", "--model"] and not args[2].startswith("-"))
        )
        if entry == "personal":
            args = [a for a in args if a != "--no-daemon"]
        if tag.endswith(".inherit") and "--yolo" in args:
            # The display-only hint never grants extra rights on replay.
            args.remove("--yolo")
        elif not has_policy(args):
            if new_worker:
                args = [BYPASS, *args]
            else:
                args = ["--ask-for-approval", "on-request", "--sandbox", "workspace-write", *args]
        return [str(BASE / "bin" / ("codex-" + entry)), *args]
    if name != "agy" or tag not in ("", "magpie", "native"):
        raise ValueError("Unknown Alma agent")
    settings = option(args, "--settings")
    model = option(args, "--model")
    magpie = tag == "magpie" or settings == str(MAGPIE) or model.startswith("magpie/")
    if args.count(SKIP) > 1:
        args = [SKIP] + [a for a in args if a != SKIP]
    if magpie:
        if any(model.startswith("magpie/" + group + "/") for group in SETTINGS.get("excludedModelGroups", [])):
            raise ValueError("Unavailable Alma model group")
        if settings and settings != str(MAGPIE):
            raise ValueError("Conflicting Magpie settings")
        # Magpie supplies the connection and its current settings on every launch.
        if "--settings" in args:
            pos = args.index("--settings")
            del args[pos : pos + 2]
        args = [a for a in args if a != "--settings=" + str(MAGPIE)]
        return [str(BASE / "bin/magpie"), "agy", "run", *args]
    return [str(HOME / ".local/bin/agy"), *args]


if __name__ == "__main__":
    try:
        name, *args = sys.argv[1:]
        account = ""
        if name == "--select-home":
            name, *args = args
            account = os.environ.get("CODEX_HOME", "")
            if name != "codex" or not account:
                raise ValueError("Missing Codex account")
        cmd = command(name, args, account)
        if name == "agy":
            os.environ.pop("GEMINI_API_KEY", None)
            os.environ.pop("GOOGLE_GEMINI_BASE_URL", None)
        os.execv(cmd[0], cmd)
    except (OSError, ValueError) as e:
        sys.exit(f"Alma launcher: {e}")
