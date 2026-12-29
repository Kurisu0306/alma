package herdr

import (
	"strings"

	"github.com/yetone/alma/desktop-native/internal/lazyre"
)

var (
	codexQuestionCount = lazyre.New(`^\? ([1-9][0-9]* questions?)( · [0-9]+s)?$`)
	codexQuestionIndex = lazyre.New(`^[1-9][0-9]* of [1-9][0-9]*$`)
)

// CodexFollowUp reads the live queue, even while Codex is working. An async
// call finishes as soon as Codex accepts it. Its transcript can say neither
// which questions remain nor whether the turn has already closed the queue.
// A collapsed queue has no options: Shift+Left opens it without answering.
func CodexFollowUp(plain string) *PendingPrompt {
	if strings.IndexByte(plain, 0x1b) >= 0 {
		plain = PromptStripAnsi(plain)
	}
	const marker = "• Queued follow-up inputs"
	if !strings.Contains(plain, marker) {
		return nil
	}
	lines := blankHcNotes(strings.Split(strings.TrimSpace(plain), "\n"))
	start := len(lines) - 1
	for start >= 0 && strings.TrimSpace(lines[start]) != marker {
		start--
	}
	if start < 0 {
		return nil
	}
	var body []string
	for _, raw := range lines[start+1:] {
		if line := strings.TrimSpace(raw); line != "" {
			body = append(body, line)
		}
	}
	for i, line := range body {
		if line == "shift+← to answer" && i > 0 {
			// The countdown appears partway through the turn. Ignore it
			// when confirming that a click still refers to this queue.
			match := codexQuestionCount.FindStringSubmatch(body[i-1])
			if match == nil {
				continue
			}
			// This hint sits just above the main composer. Never read an
			// old copy in the transcript as an open dialog.
			tail := body[i+1:]
			if len(tail) > 0 && isRule(tail[0]) {
				tail = tail[1:]
			}
			if len(tail) == 0 || len(tail) > 6 || !codexComposer(tail[0]) || hintRow(tail) >= 0 {
				return nil
			}
			count := match[1]
			return &PendingPrompt{Question: &count, Cursor: -1, CodexFollowUp: true}
		}
	}
	// The open queue takes the composer's place. On narrow terminals the
	// navigation hints wrap. Do not interpret unrelated numbered lists.
	if len(body) < 3 {
		return nil
	}
	end := len(body) - 1
	// Only join the short navigation footer. The terminal can wrap at
	// any word boundary, including before "^]" or "main prompt".
	for end > 0 && len(body)-end < 6 && !strings.HasPrefix(body[end], "enter ") && body[end] != "enter" {
		end--
	}
	hint := strings.Join(strings.Fields(strings.Join(body[end:], " ")), " ")
	const footer = "enter submit ^] skip shift+→ main prompt"
	if hint != footer && hint != footer+" shift+← next question" {
		return nil
	}
	body = body[:end]
	// A queued message can stand above the current question.
	for len(body) > 0 && strings.HasPrefix(body[0], "↳") {
		body = body[1:]
		if len(body) > 0 && body[0] == "…" {
			body = body[1:]
		}
	}
	if len(body) < 2 {
		return nil
	}
	p := &PendingPrompt{Cursor: -1, CodexFollowUp: true}
	if codexQuestionIndex.MatchString(body[0]) {
		p.Header = &body[0]
		body = body[1:]
	}
	question := ""
	for i, line := range body {
		// Normalize only the option cursor, never the title or labels.
		option := line
		if rest, ok := strings.CutPrefix(line, "» "); ok {
			option = "› " + rest
		}
		if m := rePromptOption.FindStringSubmatch(option); m != nil {
			if m[3] != chatItoa(len(p.Options)+1) || m[4] == "" {
				return nil
			}
			selected := m[1] != ""
			if selected {
				if p.Cursor >= 0 {
					return nil
				}
				p.Cursor = len(p.Options)
			}
			p.Options = append(p.Options, PromptOption{Number: m[3], Label: m[4], Selected: selected})
		} else if n := len(p.Options); n > 0 {
			p.Options[n-1].Label = promptJoin(p.Options[n-1].Label, line)
		} else if i == len(body)-1 && line == "Type your answer" {
			p.Cursor = 0
			p.Bare = true
			p.Options = []PromptOption{{Number: "1", Label: line, Selected: true}}
		} else {
			question = promptJoin(question, line)
		}
	}
	if question == "" || p.Cursor < 0 || (!p.Bare && p.Options[len(p.Options)-1].Label != "Other") {
		return nil
	}
	p.Question = &question
	return p
}

// Codex can use either chevron. The queued question still sits above
// the main composer in both modes.
func codexComposer(line string) bool {
	return strings.HasPrefix(line, "›") || line == "»" || strings.HasPrefix(line, "» ")
}
