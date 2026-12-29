package app

import (
	"strings"
	"testing"

	"github.com/yetone/alma/desktop-native/internal/herdr"
)

const webLegacyPane = `{"pane":"hc:t1","tab":"t1","workspace":"w","machine":"local","session":"s1","herdr":true}`

func TestWebHerdrReload(t *testing.T) {
	updRestoreTestEnv(t)
	srv := updTestHerdrServer(t, func(string) []map[string]any {
		return []map[string]any{
			{"type": "herdr", "online": true},
			{"type": "snapshot", "snapshot": map[string]any{
				"workspaces": []any{map[string]any{"workspace_id": "w"}},
				"tabs":       []any{map[string]any{"workspace_id": "w", "tab_id": "t1"}},
				"panes": []any{
					map[string]any{"workspace_id": "w", "tab_id": "t2", "pane_id": "hc:t2", "last_active": 9999},
					map[string]any{"workspace_id": "w", "tab_id": "t1", "pane_id": "hc:t1", "machine_id": "local", "agent": "codex",
						"agent_session": map[string]any{"kind": "id", "agent": "codex", "value": "s1"}},
				},
			}},
		}
	})
	a, drain := updNewQueueApp(t)
	raw, writes := webLegacyPane, 0
	write := func(s string) { raw = s; writes++ }
	r := webHerdrRoute{write: write}
	r.load(raw, false)
	r.restore(a)
	r.remember(a)
	if !r.pending || !a.hds.webRestoring || writes != 0 || a.cvRoute() != "/agents" {
		t.Fatal("overwrote the target or auto-opened another pane before the registry was ready")
	}
	a.hds.reg = herdr.NewRegistry(srv.URL, nil, nil)
	t.Cleanup(a.hds.reg.Close)
	a.hds.reg.Refresh()
	a.hds.watched = map[string]bool{}
	updWaitFor(t, "live snapshot", drain, func() bool { r.restore(a); return !r.pending })
	path := herdr.PaneRoute("local", "hc:t1")
	if a.cvRoute() != path || a.hds.webRestoring || len(a.navBack) != 0 {
		t.Fatalf("wrong page or history after restore: %q, %v", a.cvRoute(), a.navBack)
	}
	a.hdsFollowRoute()
	ps := a.hdcSt().paneForKey("local:hc:t1")
	ps.shown = "chat"
	r.remember(a)
	for _, status := range []herdr.AgentStatus{herdr.StatusWorking, herdr.StatusBlocked, herdr.StatusDone} {
		a.hds.held.AgentStatus = status
		a.hdsMarkSeen("local", "hc:t1")
		r.remember(a)
	}
	if writes != 1 || !r.saved.Herdr || r.saved.Session != "s1" || r.saved.Mode != "chat" {
		t.Fatalf("read markers changed the bookmark: %d writes, %s", writes, raw)
	}
	a.hds.held.SessionID = ""
	ps.mode = "screen"
	r.remember(a)
	if r.saved.Session != "s1" || r.saved.Mode != "screen" {
		t.Fatalf("lost session during restart: %s", raw)
	}

	// Reload the terminal tab, then switch to Alma and reload there.
	a.hdsReplace("")
	r = webHerdrRoute{write: write}
	r.load(raw, false)
	r.restore(a)
	if a.cvRoute() != path || a.hdcSt().restoreModeKey != "local:hc:t1" || a.hdcSt().restoreMode != "screen" {
		t.Fatalf("terminal not restored: %q", a.cvRoute())
	}
	a.hdsReplace("")
	r.remember(a)
	a.hds.lastAgents = ""
	r = webHerdrRoute{write: write}
	r.load(raw, false)
	r.restore(a)
	if a.cvRoute() != "" || a.hds.lastAgents != path || r.saved.Herdr {
		t.Fatalf("navigated away from Alma: %s", raw)
	}

	r.load(strings.Replace(webLegacyPane, "s1", "recycled", 1), false)
	r.restore(a)
	if a.cvRoute() != "" || a.hds.lastAgents != "" || r.saved.Pane != "" {
		t.Fatal("restored a recycled address")
	}
}

func TestWebHerdrTabRoutes(t *testing.T) {
	updRestoreTestEnv(t)
	a, _ := updNewQueueApp(t)
	var raw [2]string
	for i, path := range []string{"/agents", lgRoute} {
		a.hdsReplace(path)
		r := webHerdrRoute{write: func(s string) { raw[i] = s }}
		r.remember(a)
	}
	for i, path := range []string{"/agents", lgRoute} {
		a.hdsReplace("")
		r := webHerdrRoute{}
		r.load(raw[i], false)
		r.restore(a)
		if a.cvRoute() != path || r.pending {
			t.Fatalf("tab %d restored %q", i, a.cvRoute())
		}
	}
	for _, tc := range []struct {
		name            string
		explicit, input bool
		raw             string
	}{
		{"explicit URL", true, false, webLegacyPane},
		{"user action", false, true, webLegacyPane},
		{"invalid storage", false, false, "{"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a.hdsReplace("")
			r := webHerdrRoute{interrupted: tc.input}
			r.load(tc.raw, tc.explicit)
			r.restore(a)
			if a.cvRoute() != "" || r.pending {
				t.Fatal("unexpected restore")
			}
		})
	}
	a.hdsReplace("")
	r := webHerdrRoute{}
	r.load(webLegacyPane, false)
	r.restore(a)
	a.hdsReplace(lgRoute)
	r.restore(a)
	if a.cvRoute() != lgRoute || r.pending || a.hds.webRestoring {
		t.Fatal("late restore overrode navigation")
	}
}

func TestWebHerdrSessionIdentity(t *testing.T) {
	r := webHerdrRoute{}
	r.load(webLegacyPane, false)
	b := r.saved
	moved := herdr.Pane{ID: "other", MachineID: "local", TabID: "new", WorkspaceID: "w", SessionKind: "id", SessionID: "s1"}
	reused := moved
	reused.ID, reused.TabID, reused.SessionID = b.Pane, b.Tab, "different"
	other := moved
	other.WorkspaceID = "elsewhere"
	machine := moved
	machine.MachineID = "elsewhere"
	duplicate := moved
	duplicate.ID = "another"
	for _, tc := range []struct {
		name string
		rows []herdr.Pane
		want string
	}{
		{"recycled", []herdr.Pane{reused}, ""},
		{"closed", nil, ""},
		{"other Core", []herdr.Pane{machine}, ""},
		{"other workspace", []herdr.Pane{other}, ""},
		{"unique restart", []herdr.Pane{reused, moved, other}, "other"},
		{"ambiguous restart", []herdr.Pane{moved, duplicate}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := b.target(herdr.Snapshot{Panes: tc.rows}); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}
