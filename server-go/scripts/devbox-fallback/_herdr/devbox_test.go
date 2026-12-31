package herdr

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type devboxCore []any

func (argv devboxCore) Call(method string, params any, timeout time.Duration) (any, error) {
	if method != "terminal.get" {
		return nil, errors.New("unexpected call")
	}
	return obj("address", "t1", "foreground", obj("argv", []any(argv))), nil
}

func TestDevboxHandoff(t *testing.T) {
	home := t.TempDir()
	homes := filepath.Join(home, ".local/share/codex-private/homes")
	accounts := NewAgentAccounts("", home, nil)
	for _, id := range []string{"personal", "company-dev", "company-data"} {
		dir := filepath.Join(homes, id)
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "auth.json"), []byte("{}"), 0600); err != nil {
			t.Fatal(err)
		}
		accounts.list = append(accounts.list, AgentAccount{ID: id, Name: id, Agent: "codex", Dir: dir})
	}
	accounts.list[2].Name = "Company Dev" // A misleading label must never select Data.
	alias := filepath.Join(home, "alias")
	if err := os.Symlink(accounts.list[1].Dir, alias); err != nil {
		t.Fatal(err)
	}
	accounts.list[1].Dir = alias

	for _, tc := range []struct {
		name, agent, entry, account, wantID, wantModel string
	}{
		{"default", "codex", "personal", "", "company-dev", ""},
		{"explicit", "codex", "personal.inherit", "personal", "company-dev", ""},
		{"native", "agy", "native", "", "", nbgNeon},
		{"NBG", "agy", "magpie", "", "", ""},
		{"dev", "codex", "company-dev", "company-dev", "", ""},
		{"data", "codex", "company-data", "", "", ""},
		{"mismatch", "codex", "personal", "company-dev", "", ""},
		{"other", "pi", "personal", "", "", ""},
		{"unknown", "codex", "", "", "", ""},
		{"exhausted", "codex", "personal", "", "", ""},
		{"failed", "codex", "personal", "", "", ""},
		{"second", "agy", "native", "", "", ""},
		{"signed-out", "codex", "personal", "", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rt := &Runtime{
				o: RuntimeOptions{Home: home}, Accounts: accounts,
				Watches:    NewTaskWatches("", func() float64 { return 1700000000000 }, nil),
				Hub:        NewHerdrHub(nil, nil, HerdrHubOptions{}),
				CoreSource: &CoreSource{client: devboxCore{tc.agent, "--alma-entry=" + tc.entry}},
			}
			w := obj("paneId", "hc:t1", "threadId", "main", "task", "work", "agent", tc.agent, "account", tc.account)
			if tc.name == "failed" {
				w.Set("failedTargets", []any{"codex:company-dev"})
			}
			if tc.name == "second" {
				w.Set("handoffCount", float64(1))
			}
			if tc.name == "signed-out" {
				if err := os.Remove(filepath.Join(alias, "auth.json")); err != nil {
					t.Fatal(err)
				}
			}
			rt.Watches.Watch(w)
			var got *HandoffPaneInput
			s := Service{Runtime: rt, QuotaAccounts: func(context.Context) []QuotaSnapshot {
				return []QuotaSnapshot{{Provider: "codex", Label: "company-dev", Exhausted: tc.name == "exhausted"}, {Provider: "agy", Exhausted: true}}
			}, HandoffPane: func(_ context.Context, in HandoffPaneInput) (*HandoffPaneOutput, error) {
				got = &in
				return &HandoffPaneOutput{PaneID: "hc:t2", Agent: in.ToAgent, AccountID: in.ToAccountID}, nil
			}}
			_, next, err := s.HandoffAndTransferWatch(t.Context(), "hc:t1", "", "", "", "", "", "", &FailoverSignal{Kind: "usage_limit"})
			if tc.wantID == "" && tc.wantModel == "" {
				if !errors.Is(err, ErrNoFailoverCandidate) || got != nil || rt.Watches.Get("hc:t1") == nil {
					t.Fatalf("unexpected handoff: %+v, %v", got, err)
				}
				return
			}
			if err != nil || got == nil || got.ToAgent != tc.agent || got.ToAccountID != tc.wantID || got.Model != tc.wantModel || watchHandoffCount(next) != 1 || rt.Watches.Get("hc:t1") != nil {
				t.Fatalf("handoff: %+v, %v, watch %v", got, err, next)
			}
		})
	}
}
