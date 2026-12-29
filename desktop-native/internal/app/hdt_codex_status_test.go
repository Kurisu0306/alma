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
		for _, line := range strings.Split(screen, "\n") {
			st.rows = append(st.rows, &hdtRow{text: []rune(line)})
		}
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
