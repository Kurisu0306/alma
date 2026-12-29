package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/yetone/alma/desktop-native/internal/herdr"
)

func TestHdcCodexStatus(t *testing.T) {
	const head = ">_ Session status   v0.180.0\n  Overview   Configuration   Session\n"
	const foot = "\n  ←/→ tabs · ↑/↓/j/k select · c copy all · esc close"
	var mu sync.Mutex
	screen := head + "  Model: example" + foot
	var actions []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Method string
			Params struct{ Keys []string }
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch req.Method {
		case "pane.read":
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"read": map[string]string{"text": screen}}})
			return
		case "pane.send_keys":
			actions = append(actions, req.Params.Keys...)
			screen = head + "  Directory: /example" + foot
		default:
			actions = append(actions, req.Method)
		}
		_, _ = w.Write([]byte(`{"result":{}}`))
	}))
	defer srv.Close()
	a := New()
	defer a.Close()
	work := make(chan func(), 32)
	a.post = func(fn func()) { work <- fn }
	wait := func(done func() bool) {
		t.Helper()
		deadline := time.After(4 * time.Second)
		for !done() {
			select {
			case fn := <-work:
				fn()
			case <-deadline:
				t.Fatal("timed out waiting for status")
			}
		}
	}
	sel := &hdcSel{HostID: "local", Backend: herdr.NewChatBackend("local", srv.URL), Pane: herdr.ChatPane{ID: "p1", Agent: "codex", SessionID: "one", AgentStatus: "working"}}
	ps := a.hdcSt().pane(sel)
	defer ps.stopEffects()
	d := a.hdcSt().draft(ps.key)
	d.text, d.interrupt = "/status", true
	a.hdcSend(ps, d, d.text, func(string) {})
	wait(func() bool { return !d.sending })
	a.hdcScreenAskEffect(sel, ps)
	wait(func() bool { return ps.codexStatus.Tab == "Overview" })
	if ps.screenAsk || ps.codexFollowUp {
		t.Fatal("status is not a question")
	}
	a.hdcCodexStatusKey(ps, "right")
	wait(func() bool { return ps.codexStatus.Tab == "Configuration" && ps.effects["codex-status-key"] == nil })
	// Another client already closed the overlay. Esc would interrupt work.
	mu.Lock()
	screen = "› "
	mu.Unlock()
	a.hdcCodexStatusKey(ps, "esc")
	wait(func() bool { return ps.codexStatus.Body == "" && ps.effects["codex-status-key"] == nil })
	mu.Lock()
	defer mu.Unlock()
	if len(actions) != 2 || actions[0] != "agent.prompt" || actions[1] != "right" {
		t.Fatalf("unexpected commands: %v", actions)
	}
	ps.codexStatus = herdr.ParseCodexStatus(head + "  Model: old" + foot)
	sel.Pane.SessionID = "two"
	a.hdcScreenAskEffect(sel, ps)
	if ps.codexStatus.Body != "" {
		t.Fatal("old status leaked across resume")
	}
}
