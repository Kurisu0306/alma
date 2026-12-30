package app

import (
	"strings"
	"testing"
)

func TestHdtCodexStatusCopy(t *testing.T) {
	const id = "12345678-1234-7123-8123-123456789abc"
	const workspace = "98765432-4321-7123-8123-987654321abc"
	const status = "prior output\n  >_ Session status   v0.180.0\n\n   Overview   Configuration   Session \n\n" +
		"  Account:             test@example.org\n  ChatGPT workspace:   " + workspace + "\n" +
		"  Thread name:         task: 3D\n  Collaboration mode:  Default\n  Session:             " + id + "\n\n" +
		"  ←/→ tabs · ↑/↓/j/k select · c copy all · u usage settings · esc close\n"
	selectRow := func(label string) string {
		s := strings.Replace(status, "  "+label+":", "› "+label+":", 1)
		return strings.Replace(s, "c copy all", "enter copy · c copy all", 1)
	}
	pane := &hdtPane{ID: "p1", Agent: "codex", SessionID: id}
	check := func(screen, want string, change func(*hdtScreenState)) {
		t.Helper()
		st := &hdtScreenState{paneID: "p1", pinned: true, focused: true}
		st.shown = screen
		if change != nil {
			change(st)
		}
		if got := st.codexStatusCopy(pane); got != want {
			t.Fatalf("copy = %q, want %q", got, want)
		}
	}
	check(status, id, nil)
	check(selectRow("Session"), id, nil)
	check(selectRow("ChatGPT workspace"), workspace, nil)
	check(selectRow("Thread name"), "task: 3D", nil)
	// Codex 0.180.0 at 38–60 columns wraps the ID and shortens the
	// footer. A copy confirmation can temporarily occupy the title.
	narrow := "  >_ Session status  v0.180.0\n  ‹  Configuration   Session \n" +
		"  Collaboration mode:  Default\n  Session:\n                " + id[:20] + "\n                " + id[20:] +
		"\n  ←→  ↑/↓/j/k  c all  esc"
	check(narrow, id, nil)
	marked := strings.Replace(strings.Replace(narrow, "  Session:", "› Session:", 1), "c all", "enter copy c all", 1)
	check(marked, id, nil)
	check(strings.Replace(marked, ">_ Session status  v0.180.0", "Sent Session · try pasting", 1), id, nil)
	check(strings.Replace(marked, id[20:], "", 1), "", nil)
	check(strings.Replace(marked, "› Session:", "  Session:", 1), "", nil)
	check(strings.Replace(marked, "esc", "esc cancel", 1), "", nil)
	check(strings.Replace(marked, "  Collaboration mode:", "› Collaboration mode:", 1), "", nil)
	check(strings.Replace(status, "task: 3D", "task: 3D\n                       wrap: more text", 1), id, nil)
	check(strings.Replace(status, id, "\x1b[7m"+id+"\x1b[0m", 1), id, nil)
	check(status+"$ ", "", nil)
	check(strings.Replace(status, id, workspace, 1), "", nil)
	check(strings.Replace(status, "Session status", "Session log", 1), "", nil)
	check(strings.Replace(status, "c copy all", "enter copy · c copy all", 1), "", nil)
	check(status, "", func(st *hdtScreenState) { st.history = new(string) })
	check(status, "", func(st *hdtScreenState) { st.focused = false })
	check(status, "", func(st *hdtScreenState) { st.pinned = false })
	check(status, "", func(st *hdtScreenState) { st.paneID = "p2" })
	check(status, "", func(st *hdtScreenState) { st.composing = "中" })
	check(status, "", func(st *hdtScreenState) { st.sel = hdtSel{on: true, b: [2]int{1, 1}} })
	pane.Agent = "shell"
	check(status, "", nil)
}
