# Alma Web gateway for Herdr

This optional Linux deployment runs the native MyGo Web client from this checkout on top of an installed Alma server. The server stays on loopback port 23001. A private HTTPS reverse proxy strips the configured URL prefix and forwards HTTP and WebSocket traffic to the gateway on 127.0.0.1 port 23002. A login grants access to a development machine, including its terminal. Use a trusted single-user environment.

## What the gateway changes

- Web requests, WebSockets, file downloads and browser navigation work below a URL prefix. The terminal adapter handles selection, clipboard and editing shortcuts. F5 reaches a focused terminal or a retryable chat with the F5 binding. Otherwise the browser can reload the page. Browser-reserved tab shortcuts such as Cmd+T and Cmd+W remain browser commands.
- The MyGo Web client remembers the Herdr page and chat or terminal mode in each tab's sessionStorage. On reload it checks the host, workspace and session against a live snapshot. A user action or an explicit URL takes priority. Only a unique session match may follow a changed pane address. Returning to Alma before refreshing keeps Alma open.
- In a focused Codex terminal, open `/status` and switch to Session. Enter copies the session ID by default, or the selected row’s visible value. This Web shortcut requires the live panel to match the pane’s known session ID. General OSC 52 forwarding still needs server support.
- The Web build uses Alma's own directory browser. The compatibility checker verifies the deployed Web assets against the release manifest and compares the running gateway’s WebAssembly hash. The gateway requires the local build and stops at startup if its loader or WASM is missing.
- In local Herdr chats, click a file card to preview Markdown, text, images or HTML. The download button and context menu keep the original file available. HTML up to 1 MiB opens in a sandboxed tab with inline scripts and embedded assets. Unsupported formats download directly.
- Outputs uses the existing list. Double-click, press Enter or use the eye icon to preview text and images. Workspace entries without browser filesystem metadata open in Files. Verified HTML opens in a sandboxed tab. The download action keeps the original bytes. Office documents and archives download for use in a local app.
- The output reader checks the signed-in request, original transcript page, workspace and resolved file. It supports output folders, reports, artifacts, project READMEs and historical top-level sandbox files under `/mnt/data`. Only an actual send receipt permits top-level temporary files. A shared link must address the same deployment and match the source transcript. Opening Outputs loads earlier transcript pages independently of the chat viewport. The gateway checks the session on each page and returns only verified file metadata. The list keeps up to 350 distinct history entries per pane and uses the original cursor when opening each file.
- The optional local Core bridge maps resumed Codex and agy launches to existing account wrappers. It preserves explicit policy choices. A Web Ask launch keeps its sandbox even after a delayed first message. Only the default account uses the Personal model cache as a fallback. For an empty Company Dev list, the gateway can match a signed-in account to its registered launcher directory and list GPT models from its configured Magpie group. For exact model IDs it reads effort choices from that launcher's bundled Codex catalog, cached per installed release. Unknown models and unavailable catalogs retain Magpie's metadata. Codex still uses the account’s own launcher. Antigravity starts Magpie models with the exact thinking-level ID advertised by its settings. It does not install a global agent prompt. The Web sidebar defaults to Gemini Weekly for the local Antigravity account. The native quota picker remembers your pins and windows in this browser, including a return to automatic selection.
- Codex async questions remain visible as transcript cards. A single live question can be answered on its card. The client opens the terminal queue only on a click and checks the question and all options again before submitting. Reply opens the full queue for grouped questions and custom input. The signed-in local Web client also displays recorded answers by call ID and question index from the last 8 MiB of the verified local Codex rollout. Remote hosts and older history still work without answer markers.
- The Codex speed indicator shows the last service tier applied to this session next to the effort picker, or in the header for Terminal and narrow windows. It reads only matching `thread_settings_applied` events in the verified local rollout. The gateway scans backward up to 16 MiB on a cold read and checks appended data thereafter. `Fast ?` means the tier is unknown. A slash command by itself never changes the indicator.
- When a long Codex turn pushes model information out of the server's 2 MiB read window, the chat keeps the last confirmed model and reasoning effort for that rollout. On a fresh page load the gateway can recover these two fields from the local Codex index at `~/.local/state/codex-sqlite/state_5.sqlite`. It opens the index read-only and checks the pane's session ID and resolved rollout path first. An unavailable index leaves the model unknown.

## Deploy an existing installation

Use Linux, Go as specified by the parent module, Node with `node:sqlite`, Python 3.10 or newer, and `http-proxy` installed in the gateway's module search path or provided by code-server. The optional live checks expect Alma's Linux server under `/opt/alma-server`, a local Herdr Core, gcc, and the site's existing agent wrappers. The deployment account must own the private installation directory. Keep it outside the checkout.

Keep these files local in the installation directory.

- `url` holds the public HTTPS base URL with a trailing slash. The reverse proxy must preserve the original Origin header.
- `.web-password.scrypt` holds a local verifier. To initialize it, pipe a password without a newline to `node password.cjs` in the installation directory. Existing installations can use `alma-web set-password`. Login sessions use SQLite in the user's private data directory.
- Optional `routes.local.json` configures the provider hostnames in `hosts` keyed by launcher name, allowed local catalog roots in `catalogRoots`, the groups to check in `modelGroups` and the site-specific `defaultAgyBypass` boolean. Omit the last setting to preserve the server's permission default. The bridge expects sibling `bin/` and `codex/homes/` directories under the installation's parent. Account credentials stay in their native homes.
- Set `defaultCodexBypass` to `true` in `routes.local.json` to suggest Full access for new local Web Codex chats. A saved or explicit Ask choice still wins. With the same option, untagged local Codex tasks and Swarm members launched with only `--no-daemon` and an optional `--model` start with Full access. Omit this setting to preserve the original defaults. The Web gateway loads the setting at startup. The task launcher checks it on each launch.
- In that file, optional `codexProviders` maps `company-dev` to its Magpie group ID. Enable that group for Alma in Magpie first. Only Personal and Company Dev belong in Herdr. Company Data is reserved for independent data synthesis. Set `excludedModelGroups` to the IDs of reserved Magpie groups and remove those groups from Alma’s visibility list in Magpie. The upgrade check verifies that the two interactive accounts have models and the reserved account and groups stay absent. Set `requiredAgyModels` to an array of exact Magpie model IDs (including any required `:high` variants) to check the Antigravity menu separately from Alma’s ordinary chat models.
- Service startup, private environment settings and upstream server binaries remain site-managed.

From the repository root, with `ALMA_INSTALL` set to the private installation directory and Go on PATH, run the following after reviewing and committing changes.

```sh
python3 desktop-native/web-proxy/deploy.py "$ALMA_INSTALL"
pm2 restart alma-web
python3 desktop-native/web-proxy/deploy.py "$ALMA_INSTALL" --check
alma-web revision
alma-web check
```

The deployment script checks for a clean checkout, tests the gateway, builds WebAssembly with almapack, saves replaced files under the installation's backup directory and switches the asset symlink. It records the commit and file hashes in `.web-release.json`. The check compares that manifest with the installation and the checkout. The script does not fetch a branch, publish changes or restart services. A change to the long-running Core bridge itself needs a separate restart in a maintenance window.

The Web build stays at the deployed Git revision when the server updates. To take a new upstream interface, review and merge the upstream changes into the fork, retest and deploy the new revision. Reload browser tabs after deployment. If a client update needs to be reverted, deploy a clean checkout of the previous known-good commit and restart the gateway.

`alma-web status` shows the current checks and `alma-web report` shows the last upgrade notice. Known launcher failures include a short diagnostic without private paths or command lines. A failed launcher test runs again on the next live check. Run `alma-web check` for an immediate full check. A successful recheck of the same active version supersedes its warning. Rollback notices remain visible until acknowledged or superseded by a new upgrade.

## Tests

```sh
cd desktop-native
go test ./internal/app -run 'Test(WebOutputOpen|WebFile|OutView|OutPanel|HdsPick)'
cd web-proxy
node --test tests/*.test.cjs
python3 -B tests/test_agents.py
```

The launcher-specific tests run in the installation when its wrappers are present. The separate `tests/isolated_core.py` integration test creates a throwaway home and uses stand-in agents.
