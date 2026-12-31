#!/usr/bin/env python3
"""Build the private Herdr fallback policy against the installed server's exact source."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]


def replace(path, before, after):
    text = path.read_text()
    if text.count(before) != 1:
        raise SystemExit(f"Review upstream changes in {path.name} before building")
    path.write_text(text.replace(before, after))


def adapt(src):
    # The fork's Web revision and the auto-updated Linux server are independent.
    # Only edit the throwaway server tree. Require exact upstream integration points.
    for file in (HERE / "_herdr").glob("*.go"):
        shutil.copy(file, src / file.name)
    candidate = src / "failover.go"
    replace(candidate, 'type FailoverCandidate struct {',
            'type FailoverCandidate struct {\n Model string `json:"model,omitempty"`')
    replace(candidate, 'o.Set("agent", c.Agent)',
            'o.Set("agent", c.Agent)\n if c.Model != "" { o.Set("model", c.Model) }')
    routes = src / "failover_routes.go"
    replace(routes, 'return curAgent, curAcc, viable, skipped', '''
        if paneID == "" || isCoreID(paneID) {
            if s.Runtime == nil || !s.devboxSource(paneID, curAgent) {
                return curAgent, curAcc, nil, nil
            }
            viable, skipped = devboxCandidates(s.Runtime.o.Home, curAgent, curAcc, failedTargets, accounts, viable, skipped)
        }
        return curAgent, curAcc, viable, skipped''')
    replace(routes, 'targetAgent = pick.Agent', '''
        if pick.Model != "" { model = pick.Model }
        targetAgent = pick.Agent''')
    replace(routes, 'w := s.Runtime.Watches.Get(oldPane)', '''
        w := s.Runtime.Watches.Get(oldPane)
        if sig != nil && (w == nil || !ownCorePane(oldPane) || watchHandoffCount(w) > 0) {
            return nil, nil, ErrNoFailoverCandidate
        }''')
    # StopBrief would otherwise tell a bot to make another, explicit handoff
    # after a failed attempt or after the automatic limit has been reached.
    follow = src.parent / "server/g141_herdrfollow.go"
    replace(follow, 'if o.ListFailoverCandidates == nil {\n\t\to.ListFailoverCandidates = s.herdrListFailoverCandidates\n\t}', '')
    sp.run(["gofmt", "-w", candidate, routes, follow], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ref", help="upstream release commit")
    parser.add_argument("output", type=Path, help="new staging binary, outside the running package")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("choose a new output path")
    git = ["git", "-C", str(ROOT)]
    ref = sp.check_output([*git, "rev-parse", "--verify", "--end-of-options", args.ref + "^{commit}"], text=True).strip()
    ver = json.loads(sp.check_output([*git, "show", ref + ":package.json"]))["version"]
    print("Building", ver, ref, flush=True)
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "source.tar"
        sp.run([*git, "archive", "-o", archive, ref, "server-go"], check=True)
        sp.run(["tar", "-xf", archive, "-C", tmp], check=True)
        src = Path(tmp) / "server-go"
        adapt(src / "internal/herdr")
        env = dict(os.environ, CGO_ENABLED="0")
        sp.run(["go", "test", "./internal/herdr", "./internal/server", "./internal/lead",
                "-run", "Devbox|Failover|Handoff|G141HerdrFollow"], cwd=src, env=env, check=True)
        sp.run(["go", "build", "-buildvcs=false", "-trimpath", "-ldflags", "-s -w -X main.buildVersion=" + ver,
                "-o", args.output.resolve(), "./cmd/alma-server"], cwd=src, env=env, check=True)


if __name__ == "__main__":
    main()
