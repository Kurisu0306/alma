#!/usr/bin/env python3
"""Build a committed Web client, deploy to an existing private install and record its revision."""
import argparse
import fcntl
import hashlib
import json
import os
import shutil
import subprocess as sp
import tempfile
from pathlib import Path

SRC = Path(__file__).resolve().parent
NATIVE = SRC.parent


def git(*args):
    return sp.check_output(["git", *args], cwd=SRC, text=True).strip()


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_clean(rev):
    if git("rev-parse", "HEAD") != rev or git("status", "--porcelain", "--untracked-files=normal"):
        raise SystemExit("Deploy a clean, committed checkout")


def verify(dest):
    record = json.loads((dest / ".web-release.json").read_text())
    print("Deployed", record["revision"])
    for name, expected in record["sha256"].items():
        if not (dest / name).is_file() or digest(dest / name) != expected:
            raise SystemExit(f"Local change detected in {name}")
    return record


def install(dest):
    revision = git("rev-parse", "HEAD")
    check_clean(revision)
    files = [Path(name) for name in git("ls-files").splitlines()
             if (name.startswith("bin/") or name.endswith((".js", ".cjs", ".py"))) and name not in ("deploy.py", "tests/test_deploy.py")]
    manifest, link = dest / ".web-release.json", dest / "dist/web"
    previous = verify(dest)["sha256"] if manifest.exists() else {}
    retired = ("picker-plan.cjs", "workspace-picker.cjs", "tests/workspace-picker.test.cjs")
    if link.exists() and not link.is_symlink():
        raise SystemExit("Existing dist/web is not a managed link")
    for folder in ["dist", "backup", "tests", "bin"]:
        if (dest / folder).is_symlink():
            raise SystemExit("Refusing symlinked installation folder")
        (dest / folder).mkdir(exist_ok=True)
    sp.run(["node", "--test", *sorted(SRC.glob("tests/*.test.cjs"))], cwd=SRC, check=True)
    sp.run(["python3", "-B", "tests/test_agents.py"], cwd=SRC, check=True)
    build = Path(tempfile.mkdtemp(dir=link.parent, prefix=revision[:12] + "-"))
    sp.run(["go", "run", "./cmd/almapack", "-web-only", build / "site"], cwd=NATIVE, check=True)
    check_clean(revision)
    backup = Path(tempfile.mkdtemp(dir=dest / "backup", prefix="pre-web-"))
    old = os.readlink(link) if link.is_symlink() else None
    replaced = []
    try:
        with tempfile.TemporaryDirectory(dir=dest) as stage:
            stage = Path(stage)
            # Retire only verified files from the previous managed release.
            for name in retired:
                if name not in previous:
                    continue
                path = dest / name
                if path.is_symlink() or digest(path) != previous[name]:
                    raise ValueError(f"Unexpected retired file {name}")
                (backup / name).parent.mkdir(parents=True, exist_ok=True)
                os.replace(path, backup / name)
                replaced.append(name)
            for name in files:
                path = dest / name
                if path.is_symlink() or (SRC / name).is_symlink():
                    raise ValueError(f"Unexpected symlink {name}")
                if path.exists():
                    (backup / name).parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(path, backup / name)
                shutil.copy2(SRC / name, stage / "code")
                (stage / "code").chmod(0o700 if (SRC / name).stat().st_mode & 0o111 else 0o600)
                os.replace(stage / "code", path)
                replaced.append(name)
            sp.run(["node", "--test", *sorted(dest / f for f in files if f.match("tests/*.test.cjs"))], cwd=dest, check=True)
            sp.run(["python3", "-B", "tests/test_agents.py"], cwd=dest, check=True)
            (stage / "next").symlink_to(build / "site")
            os.replace(stage / "next", link)
            hashes = {str(name): digest(dest / name) for name in files}
            hashes.update({str(p.relative_to(dest)): digest(p) for p in link.iterdir() if p.is_file()})
            check_clean(revision)
            record = dict(revision=revision, sha256=hashes)
            (stage / "manifest").write_text(json.dumps(record, indent=2) + "\n")
            if manifest.exists():
                shutil.copy2(manifest, backup / manifest.name)
            os.replace(stage / "manifest", manifest)
    except BaseException:
        for name in reversed(replaced):
            if (backup / name).exists():
                os.replace(backup / name, dest / name)
            else:
                (dest / name).unlink(missing_ok=True)
        if link.is_symlink() and link.resolve() == build / "site":
            if old:
                restored = backup / "previous-web"
                restored.symlink_to(old)
                os.replace(restored, link)
            else:
                link.unlink()
        raise
    print("Backup", backup)
    verify(dest)


if __name__ == "__main__":
    os.umask(0o077)
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("directory", type=Path)
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    dest = args.directory.resolve(strict=True)
    if not (dest / "url").is_file() or dest.is_relative_to(NATIVE):
        raise SystemExit("Choose an existing private installation outside this checkout")
    if args.check:
        record = verify(dest)
        if record["revision"] != git("rev-parse", "HEAD"):
            raise SystemExit("Deployment differs from HEAD")
        check_clean(record["revision"])
    else:
        with (dest / ".web-deploy.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            install(dest)
        print("Restart the Web proxy to activate the build")
