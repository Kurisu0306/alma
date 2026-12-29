package herdr

import (
	"strings"
	"testing"
)

func TestCodexFollowUp(t *testing.T) {
	const queue = "• Queued follow-up inputs\n"
	const closed = queue + "  ? 1 question\n    shift+← to answer\n──────\n› Ask Codex to do anything\n─────\n  ? for shortcuts"
	const footer = "\n  enter submit   ^] skip   shift+→ main prompt"
	const open = queue + "  1 of 2\n  要换\n  行的问题？\n  › 1. 特别长的选\n       项内容\n    2. 两个\n    3. Other" + footer + "\n  shift+← next question"
	if p := CodexFollowUp(closed); p == nil || !p.CodexFollowUp || p.Cursor != -1 || len(p.Options) != 0 || *p.Question != "1 question" {
		t.Fatalf("collapsed queue: %+v", p)
	}
	countdown := strings.Replace(closed, "1 question", "1 question · 18s", 1)
	if p := CodexFollowUp(countdown); p == nil || !IsSameAsk(p, CodexFollowUp(closed)) {
		t.Fatalf("countdown changed the queue's identity: %+v", p)
	}
	// Codex also uses a double chevron in the main composer.
	double := strings.Replace(countdown, "› Ask", "» Ask", 1)
	if p := CodexFollowUp(double); p == nil || !IsSameAsk(p, CodexFollowUp(closed)) {
		t.Fatalf("double chevron lost the live question: %+v", p)
	}
	p := CodexFollowUp(open)
	if p == nil || p.Cursor != 0 || *p.Header != "1 of 2" || *p.Question != "要换行的问题？" || len(p.Options) != 3 || p.Options[0].Label != "特别长的选项内容" || !p.IsFreeText(2) || p.IsFreeText(0) {
		t.Fatalf("choices: %+v", p)
	}
	if alt := CodexFollowUp(strings.Replace(open, "› 1.", "» 1.", 1)); !SamePrompt(p, alt) {
		t.Fatalf("lost selection with alternate chevron: %+v", alt)
	}
	if IsSameAsk(p, CodexFollowUp(strings.Replace(open, "1 of 2", "2 of 2", 1))) {
		t.Fatal("identical text in the next question accepted the previous click")
	}
	if p := CodexFollowUp(queue + "  ↳ > queued\n    …\n  Why?\n  Type your answer" + footer); p == nil || *p.Question != "Why?" || !p.IsFreeText(0) || p.Cursor != 0 {
		t.Fatalf("free input: %+v", p)
	}
	for _, wrap := range []string{"^]", "main prompt", "shift+→"} {
		screen := strings.Replace(open, queue, queue+"  ↳ short\n  ↳ more\n    …\n", 1)
		screen = strings.Replace(screen, wrap, "\n  "+wrap, 1)
		p := CodexFollowUp("\x1b[1m" + screen + "\x1b[0m")
		if p == nil || p.Header == nil || *p.Header != "1 of 2" || *p.Question != "要换行的问题？" {
			t.Fatalf("wrapped at %s: %+v", wrap, p)
		}
	}
	for _, screen := range []string{
		"? Where?\n  • Here\n  • There\n› Ask Codex to do anything",
		queue + "  ↳ queued\n    shift+← edit last queued message",
		open + "\n› main input", "<hc>\n" + open + "\n</hc>", queue + footer,
		strings.Replace(open, "› 1.", "1.", 1), strings.Replace(open, "Other", "half typed", 1),
		strings.Replace(double, "» Ask", "»» Ask", 1),
		closed + "\n\n1. Yes\n2. No\nenter to confirm",
		strings.Replace(closed, "1 question", "1 question · ignored", 1),
	} {
		if p := CodexFollowUp(screen); p != nil {
			t.Errorf("unexpected queue for %q: %+v", screen, p)
		}
	}
}

func TestCodexSynchronousQuestion(t *testing.T) {
	call := askCall(t, `{"name":"request_user_input","input":{"questions":[{"id":"c","header":"Color","question":"Which color?","options":[{"label":"Orange","description":"Warm"},{"label":"Green","description":"Cool"}]}]}}`)
	calls := []ToolCall{call}
	if p := PromptFromCall(calls, ""); p == nil || p.Cancel || len(p.Options) != 2 || *p.Question != "Which color?" {
		t.Fatalf("fallback: %+v", p)
	}
	const screen = "  Question 1/1 (1 unanswered)\n  Which color?\n  › 1. Orange              Warm\n    2. Green               Cool\n    3. None of the above  Optionally, add details in notes (tab)\n  tab to add notes | enter to submit answer | esc to interrupt"
	p := AlignPrompt(ParsePrompt(screen), calls)
	if p == nil || *p.Question != "Which color?" || *p.Header != "Color" || p.Options[0].Detail != "Warm" || len(p.Options) != 3 || p.Cursor != 0 {
		t.Fatalf("aligned: %+v", p)
	}
}
