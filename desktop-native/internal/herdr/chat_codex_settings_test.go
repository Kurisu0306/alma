package herdr

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// A long Codex turn moves its turn_context out of the server's tail.
// token_count still changes, both on the stream and on reconnect.
func TestChatCodexSettingsLongTurn(t *testing.T) {
	var step atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ws/herdr/chat" {
			conn, err := websocket.Accept(w, r, nil)
			if err != nil {
				return
			}
			defer conn.CloseNow()
			_ = conn.Write(r.Context(), websocket.MessageText, []byte(`{"type":"settings","settings":{"model":null,"effort":null,"contextTokens":169530,"gitBranch":"new"}}`))
			return
		}
		id, settings := "first", `{"model":null,"effort":null,"contextTokens":175290}`
		switch step.Load() {
		case 0:
			settings = `{"model":"one","effort":"xhigh","contextTokens":800}`
		case 2:
			settings = `{"model":"two","effort":null}`
		case 3:
			settings = "null"
		case 4:
			id = "other"
		}
		fmt.Fprintf(w, `{"file":"/sessions/rollout-date-%s.jsonl","session_id":%q,"page":{"start":0,"end":3000000,"items":[{"id":"u","kind":"user","text":"hello"}]},"settings":%s}`, id, id, settings)
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	s := NewChatStore(NewChatBackend("local", srv.URL), "p1")
	if !s.loadLatest(ctx) {
		t.Fatal("initial page")
	}
	previous := s.State().Settings
	s.follow(ctx)
	if st := s.State().Settings; st == nil || st.Model != "one" || st.Effort != "xhigh" || st.ContextTokens != 169530 || st.GitBranch != "new" {
		t.Fatalf("stream: %+v", st)
	}
	if previous.ContextTokens != 800 {
		t.Fatal("mutated an earlier snapshot")
	}
	for i, want := range []struct{ model, effort string }{{"one", "xhigh"}, {"two", ""}, {"two", ""}, {"", ""}} {
		step.Store(int32(i + 1))
		if !s.loadLatest(ctx) {
			t.Fatal("reload")
		}
		if st := s.State().Settings; st == nil || st.Model != want.model || st.Effort != want.effort || (i == 2 && st.ContextTokens != 0) {
			t.Fatalf("reload %d: %+v, want %+v", i+1, st, want)
		}
	}
}
