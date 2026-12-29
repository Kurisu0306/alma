//go:build e2e

package app

import (
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// Codex 0.180 accepts a question and keeps working. The transcript has a
// finished tool after it, and only the live screen can say it still waits.
func TestE2EHdcCodexFollowUp(t *testing.T) {
	const queue = "• Working (5s • esc to interrupt)\n• Queued follow-up inputs\n"
	const keys = "\n  enter submit   ^] skip   shift+→ main prompt"
	screens := []string{
		queue + "  ? 2 questions · 20s\n    shift+← to answer\n\n› Ask Codex to do anything\n\n  ? for shortcuts",
		queue + "  1 of 2\n  Which color?\n  › 1. Orange\n    2. Green\n    3. Other" + keys + "   shift+← next question",
		queue + "  Why?\n  Type your answer" + keys,
		"• Working (10s • esc to interrupt)\n› Ask Codex to do anything",
	}
	var stage atomic.Int32
	var typed atomic.Bool
	hdcE2EFixture = func(fx *hdcFixture) {
		for i := range fx.Snapshot.Panes {
			p := &fx.Snapshot.Panes[i]
			if p.PaneID == "p2" {
				p.Agent, p.Session.Agent, p.Status = "codex", "codex", "working"
			}
		}
		fx.Chats["p2"] = json.RawMessage(`{"page":{"start":0,"end":3,"items":[
			{"id":"u","kind":"user","text":"Design it"},
			{"id":"q","kind":"tool","tool":{"id":"call1","name":"request_user_input_async","input":{"questions":[{"title":"Which color?","options":["Orange","Green"]},{"title":"Why?"}]},"done":true,"result":"{\"accepted\":true}"}},
			{"id":"next","kind":"tool","time":"` + time.Now().UTC().Format(time.RFC3339) + `","tool":{"id":"b","name":"Bash","done":true,"result":"done"}}]}}`)
	}
	hdcE2EScreen = func(id, screen string) string {
		if id == "p2" {
			return screens[stage.Load()]
		}
		return screen
	}
	hdcE2ERPC = func(method string, params map[string]any) {
		if params["pane_id"] != "p2" {
			return
		}
		switch method {
		case "pane.send_text":
			switch params["text"] {
			case "\x1b[1;2D":
				if !stage.CompareAndSwap(0, 1) {
					t.Error("opened the wrong queue")
				}
			case "\x1b[200~fresh\x1b[201~":
				if stage.Load() != 2 || !typed.CompareAndSwap(false, true) {
					t.Error("typed into the wrong question")
				}
			default:
				t.Errorf("unexpected text %q", params["text"])
			}
		case "pane.send_keys":
			keys, _ := json.Marshal(params["keys"])
			switch {
			case string(keys) == `["down","enter"]` && stage.CompareAndSwap(1, 2):
			case string(keys) == `["enter"]` && typed.Load() && stage.CompareAndSwap(2, 3):
			default:
				t.Errorf("unexpected keys %s", keys)
			}
		}
	}
	t.Cleanup(func() { hdcE2EFixture, hdcE2EScreen, hdcE2ERPC = nil, nil, nil })
	e := hdcE2ESetup(t, false)
	e.cur = "p2"
	tt := e.tt
	t.Cleanup(func() {
		if t.Failed() {
			t.Log(strings.Join(tt.Texts(), " | "))
		}
	})
	tt.Frame()
	e.until(t, "the question and reply action", func() bool {
		return tt.HasText("Which color?") && tt.HasText("Green") && tt.HasText("2 questions") && tt.HasText("Stop")
	})
	if stage.Load() != 0 {
		t.Fatal("opening chat moved terminal focus")
	}
	click := func(label string) {
		t.Helper()
		e.idle(300 * time.Millisecond)
		// The transcript above also contains the option labels, and
		// every message has a Reply button. Click the banner's row.
		matches := tt.FindAll(label)
		if len(matches) == 0 {
			t.Fatalf("missing %s", label)
		}
		r := matches[len(matches)-1]
		tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
	}
	click("Reply")
	e.until(t, "the open queue", func() bool { return tt.HasText("Other") && tt.HasText("Stop") })
	click("Green")
	e.until(t, "the second question", func() bool { return tt.HasText("Type your answer") })
	click("Type your answer")
	e.idle(200 * time.Millisecond)
	tt.Type("fresh")
	e.idle(200 * time.Millisecond)
	tt.Key(0, ui.KeyEnter)
	e.until(t, "queue dismissed", func() bool { return stage.Load() == 3 && !tt.HasText("Type your answer") && !tt.HasText("2 questions") })
	if !tt.HasText("Which color?") || !tt.HasText("Why?") {
		t.Fatal("lost historical questions")
	}
}

// The transcript card is visible while Codex works. A click must open
// the queue, match the entire live question and only then choose its row.
func TestE2EHdcCodexInlineChoice(t *testing.T) {
	for _, changed := range []bool{false, true} {
		name := "answer"
		if changed {
			name = "replaced"
		}
		t.Run(name, func(t *testing.T) {
			var stage, opens, sends atomic.Int32
			const working = "• Working (1m 42s • esc to interrupt)\n"
			const queue = working + "• Queued follow-up inputs\n"
			const composer = "\n\n» Ask Codex to do anything\n\n  GPT-6.3 Astra · ctx 41%\n  ← for agents · ? for shortcuts"
			const closed = queue + "  ? 1 question · 18s\n    shift+← to answer" + composer
			open := queue + "  这次需要做到哪一步？\n  › 1. 先核清现状\n    2. 统一入口\n    3. Other\n  enter submit   ^] skip   shift+→ main prompt"
			if changed {
				open = strings.Replace(open, "先核清现状", "改为其他操作", 1)
			}
			hdcE2EFixture = func(fx *hdcFixture) {
				for i := range fx.Snapshot.Panes {
					if p := &fx.Snapshot.Panes[i]; p.PaneID == "p2" {
						p.Agent, p.Session.Agent, p.Status = "codex", "codex", "working"
					}
				}
				fx.Chats["p2"] = json.RawMessage(`{"page":{"start":0,"end":4,"items":[
				{"id":"old","kind":"tool","tool":{"id":"old","name":"request_user_input_async","input":{"questions":[{"title":"Old question?","options":["Old option"]}]},"done":true}},
				{"id":"u","kind":"user","text":"Review it"},
				{"id":"q","kind":"tool","tool":{"id":"call1","name":"request_user_input_async","input":{"questions":[{"title":"这次需要做到哪一步？","options":["先核清现状","统一入口"]}]},"done":true,"result":"{\"accepted\":true}"}},
				{"id":"next","kind":"tool","time":"` + time.Now().UTC().Format(time.RFC3339) + `","tool":{"id":"b","name":"Bash","done":true,"result":"done"}}]}}`)
			}
			hdcE2EScreen = func(id, screen string) string {
				if id != "p2" {
					return screen
				}
				switch stage.Load() {
				case 0:
					return closed
				case 1:
					return open
				default:
					return working + composer
				}
			}
			hdcE2ERPC = func(method string, params map[string]any) {
				if params["pane_id"] != "p2" {
					return
				}
				switch method {
				case "pane.send_text":
					if params["text"] != "\x1b[1;2D" || opens.Add(1) != 1 {
						t.Error("unexpected queue navigation")
					}
					stage.Store(1)
				case "pane.send_keys":
					b, _ := json.Marshal(params["keys"])
					if sends.Add(1) != 1 || string(b) != `["down","enter"]` || stage.Load() != 1 || changed {
						t.Errorf("unsafe keys %q", b)
					}
					stage.Store(2)
				}
			}
			t.Cleanup(func() { hdcE2EFixture, hdcE2EScreen, hdcE2ERPC = nil, nil, nil })
			e := hdcE2ESetup(t, false)
			e.cur = "p2"
			tt := e.tt
			t.Cleanup(func() {
				if t.Failed() {
					t.Log(stage.Load(), strings.Join(tt.Texts(), " | "))
				}
			})
			tt.Frame()
			e.until(t, "active card", func() bool { return tt.HasText("统一入口") && tt.HasText("1 question") })
			click := func(text string) {
				a := tt.FindAll(text)
				if len(a) == 0 {
					t.Fatalf("found %d rows matching %q", len(a), text)
				}
				// The live button and its text share an accessibility label.
				r := a[0]
				tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
			}
			click("Old option")
			e.idle(250 * time.Millisecond)
			if stage.Load() != 0 {
				t.Fatal("history opened the queue")
			}
			click("统一入口")
			if changed {
				e.until(t, "replacement", func() bool { return tt.HasText("改为其他操作") })
				if sends.Load() != 0 {
					t.Fatal("sent an answer to the replacement")
				}
				return
			}
			e.until(t, "choice reached Codex", func() bool { return stage.Load() == 2 && !tt.HasText("Other") && !tt.HasText("1 question") })
			click("统一入口")
			e.idle(200 * time.Millisecond)
			if opens.Load() != 1 || sends.Load() != 1 {
				t.Fatal("replayed a completed choice")
			}
		})
	}
}
