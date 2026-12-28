//go:build e2e

package app

import (
	"testing"
	"time"

	"github.com/yetone/alma/desktop-native/internal/herdr"
)

// A new agent chat can get its first snapshot before the agent has
// started. The previous pane's Terminal preference must not take focus.
func TestE2EHdcNewAgentStartsInChat(t *testing.T) {
	e := hdcE2ESetup(t, false)
	tt := e.tt
	e.until(t, "the first pane", func() bool { return tt.HasText("Keep the ledger merge-only") })
	hdcViewModeSet("terminal")
	orig := hdcTestSelect
	shell := true
	hdcTestSelect = func(a *App) *hdcSel {
		s := *orig(a)
		if e.cur == "p2" && shell {
			s.Pane.Agent, s.Pane.SessionAgent, s.Pane.SessionKind, s.Pane.SessionID = "", "", "", ""
		}
		return &s
	}
	e.cur = "p2"
	e.a.hdsSeedFresh(&hdsCreating{host: "local", agent: "codex", lazy: true, store: &herdr.Store{}}, "p2", false)
	tt.Frame()
	check := func(stage string) {
		t.Helper()
		ps := e.a.hdcSt().panes["local:p2"]
		if ps == nil || ps.shown != "chat" || e.a.hdt().screens["local|p2"] != nil {
			t.Fatalf("%s: a new chat mounted its terminal", stage)
		}
	}
	check("shell snapshot")
	shell = false
	e.idle(400 * time.Millisecond)
	check("agent snapshot")
	if hdcViewModeGet() != "terminal" {
		t.Fatal("launch changed the preference for existing panes")
	}
	if err := tt.Click("Terminal"); err != nil {
		t.Fatal(err)
	}
	e.idle(400 * time.Millisecond)
	if e.a.hdcSt().panes["local:p2"].shown != "screen" {
		t.Fatal("explicit Terminal selection was ignored")
	}
}

// A pane made here (a new tab, a new workspace) opens on its terminal while
// its agent starts; once it is the agent's chat, the composer has the
// typing. herdr forgetting the agent for a moment and finding it again
// hands the typing back too.
func TestE2EN3bNewPaneFocus(t *testing.T) {
	e := hdcE2ESetup(t, false)
	tt := e.tt
	e.until(t, "the first pane", func() bool { return tt.HasText("Keep the ledger merge-only") })
	orig := hdcTestSelect
	starting := true
	var shell *hdcSel
	hdcTestSelect = func(a *App) *hdcSel {
		s := orig(a)
		if e.cur != "p2" || !starting {
			return s
		}
		if shell == nil {
			cp := *s
			cp.Pane.Agent, cp.Pane.SessionAgent, cp.Pane.SessionKind, cp.Pane.SessionID = "", "", "", ""
			shell = &cp
		}
		return shell
	}
	shown := func() string {
		if ps := e.a.hdcSt().panes["local:p2"]; ps != nil {
			return ps.shown
		}
		return ""
	}

	// The mode's crossfade runs on the tester's clock: advance it.
	settle := func(what string, cond func() bool) {
		t.Helper()
		for i := 0; !cond(); i++ {
			if i == 100 {
				t.Fatalf("timed out waiting for %s", what)
			}
			e.idle(100 * time.Millisecond)
		}
		e.idle(300 * time.Millisecond)
	}
	run := func(made bool) bool {
		e.cur, starting = "p1", true
		e.a.navigate("/agents")
		e.until(t, "the first pane", func() bool { return tt.HasText("Keep the ledger merge-only") })
		e.cur = "p2"
		if made {
			e.a.hdsOpenNewPane("local", "p2")
		} else {
			e.a.hdsOpenPane("local", "p2")
		}
		// The shell comes first, on its terminal.
		settle("the pane's terminal", func() bool { return shown() == "screen" })
		// The agent started: its chat.
		starting = false
		settle("the pane's chat", func() bool { return shown() == "chat" })
		on, _ := tt.TextInputActive()
		return on
	}
	// Only picked: the terminal had the typing, the chat leaves it be.
	if run(false) {
		t.Error("an old pane turning into a chat took the focus")
	}
	// Made here: the chat is ready to type into.
	if !run(true) {
		t.Fatal("the new chat's composer did not take the focus")
	}
	shot(t, tt, "n3b-newpane-focus")
	if _, ok := n3bTakeNewPane("p2"); ok {
		t.Error("the new pane's ask was not used up")
	}
}
