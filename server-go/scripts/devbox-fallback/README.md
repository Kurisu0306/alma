# Development machine Herdr fallback

This build targets Linux with the private Core bridge in `desktop-native/web-proxy`. It changes automatic handoff for local, followed Herdr tasks. It leaves the upstream trigger and short reset timer intact. A task can transfer once.

| Verified launcher | Destination |
| --- | --- |
| Codex Personal, including the default entry | The registered Codex login for `~/.local/share/codex-private/homes/company-dev` |
| Native agy | agy with `--model magpie/nbg/gemini-4-neon:high` |

A missing or ambiguous launcher, an unavailable Company Dev login, and other sources have no automatic destination. Explicit manual handoffs remain available. A handoff starts a new pane with a continuation brief and transfers the watch. It does not switch credentials in the old process.

## Rebuild for a server release

The independently deployed Web client can lag the Linux package. Use the matching upstream release commit and the Go toolchain required by its module. For 0.4.3220 run the following from the repository root with an unused output path.

```sh
python3 server-go/scripts/devbox-fallback/build.py 3df40cde5 /tmp/alma-server-0.4.3220-local
```

The script applies the hooks in a temporary checkout, runs focused tests and produces a staging binary. It stops if an integration point changes. Keep the original binary outside the package, replace only the matching release's `go/alma-server` atomically, then restart the Alma server. The official updater installs new releases in separate directories. Rebuild for a new release before relying on this policy again.

Check `GET /api/herdr/failover-candidates?pane=hc:t1` with a live pane ID. An agent-only query previews that agent's default launcher. A pane query checks the actual process.
