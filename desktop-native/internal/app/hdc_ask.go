package app

// A herdr agent's AskUserQuestion in its chat: the questions and what was
// chosen, drawn as Alma's own chat draws one (msgAskResultCard), not as a
// tool call folded into the steps around it.

import (
	"encoding/json"
	"strings"

	"github.com/egoist/mygo/ui"
	"github.com/yetone/alma/desktop-native/internal/api"
	"github.com/yetone/alma/desktop-native/internal/herdr"
	"github.com/yetone/alma/desktop-native/internal/theme"
)

// hdcIsAsk includes agy's ask_question (ask_user_question in the
// transcript), whose choices used to fold into the steps (X: @blankrezzz).
func hdcIsAsk(t *herdr.ToolCall) bool {
	return t != nil && herdr.IsQuestionCall(t.Name)
}

// Codex reports {"accepted":true} as soon as it queues these messages.
// Show their contents in history without claiming they're answered or
// still pending. The terminal queue owns the live Reply action.
func hdcCodexNotices(t *herdr.ToolCall) []api.Question {
	if t == nil || t.IsError {
		return nil
	}
	switch t.Name {
	case "send_message_to_user_async":
		if text, _ := t.Input["message"].(string); strings.TrimSpace(text) != "" {
			return []api.Question{{Question: text}}
		}
	case "request_user_input_async":
		raw, _ := t.Input["questions"].([]any)
		var out []api.Question
		for _, entry := range raw {
			q, _ := entry.(map[string]any)
			title, _ := q["title"].(string)
			if strings.TrimSpace(title) == "" {
				continue
			}
			question := api.Question{Question: title}
			opts, _ := q["options"].([]any)
			for _, o := range opts {
				if label, _ := o.(string); strings.TrimSpace(label) != "" {
					question.Options = append(question.Options, api.QuestionOption{Label: label})
				}
			}
			out = append(out, question)
		}
		return out
	}
	return nil
}

func hdcCodexNoticeCard(c *ui.Context, p *theme.Palette, id string, questions []api.Question) {
	ui.Column(c.Key("codex-notice:"+id)).FillWidth().Gap(10).Radius(mgCardRadius).Border(1, p.Border).Background(p.Card).Padding(12, 14).Children(func() {
		for i, q := range questions {
			ui.Column(c.Key(i)).FillWidth().Gap(5).Children(func() {
				ui.Text(c, q.Question).FontSize(13.5).FontWeight(600).LineHeight(1.4).TextColor(p.Foreground).FillWidth().TextAlign(ui.Start).Selectable()
				for j, o := range q.Options {
					ui.Row(c.Key(j)).FillWidth().Gap(8).AlignItems(ui.Start).Children(func() {
						ui.Text(c, itoa(j+1)).FontSize(textSm).LineHeight(lhSm).TextColor(p.MutedForeground)
						ui.Text(c, o.Label).FontSize(textSm).LineHeight(lhSm).TextColor(p.Foreground).Grow(1).MinWidth(0).TextAlign(ui.Start).Selectable()
					})
				}
			})
		}
	})
}

// hdcAskQuestions is the call's questions, in order.
func hdcAskQuestions(t *herdr.ToolCall) []string {
	raw, _ := t.Input["questions"].([]any)
	var out []string
	for _, r := range raw {
		q, _ := r.(map[string]any)
		if s, _ := q["question"].(string); s != "" {
			out = append(out, s)
		}
	}
	return out
}

// hdcAskAnswers reads Claude Code's answer to its questions back out of the
// text the call got: `"<question>"="<answer>"`, with a preview or notes
// after some, joined by ", " inside one of a few sentences ("Your questions
// have been answered: … . You can now continue …").
func hdcAskAnswers(result string, questions []string) map[string]string {
	out := map[string]string{}
	at := 0
	for i, q := range questions {
		key := `"` + q + `"="`
		j := strings.Index(result[at:], key)
		if j < 0 {
			continue
		}
		start := at + j + len(key)
		rest := result[start:]
		end := -1
		take := func(sep string) {
			if k := strings.Index(rest, sep); k >= 0 && (end < 0 || k < end) {
				end = k
			}
		}
		take(`" selected preview:`)
		take(`" notes: `)
		for _, next := range questions[i+1:] {
			take(`", "` + next + `"=`)
		}
		for _, tail := range []string{`". You can now continue`, `". Read the answers`, `". They also wrote`, `". Call `} {
			take(tail)
		}
		if end < 0 {
			end = strings.LastIndex(rest, `"`)
		}
		if end < 0 {
			continue
		}
		out[q] = rest[:end]
		at = start + end
	}
	return out
}

// hdcAskPart is the call as Alma's chat holds one; nil when its result
// reads as none of Claude Code's answers, for the plain tool card.
func hdcAskPart(t *herdr.ToolCall) *api.Part {
	input, err := json.Marshal(t.Input)
	if err != nil {
		return nil
	}
	pt := &api.Part{Type: "tool-AskUserQuestion", ToolCallID: "herdr:" + t.ID, Input: input, State: "input-available"}
	switch {
	case t.IsError:
		pt.State, pt.ErrorText = "output-error", t.Result
	case t.HasResult || t.Done:
		var answers map[string]string
		if t.Name == "request_user_input" {
			// Synchronous Codex answers are keyed by question ID.
			var result struct {
				Answers map[string]struct{ Answers []string }
			}
			if json.Unmarshal([]byte(t.Result), &result) != nil || result.Answers == nil {
				return nil
			}
			answers = make(map[string]string)
			raw, _ := t.Input["questions"].([]any)
			for _, item := range raw {
				q, _ := item.(map[string]any)
				id, _ := q["id"].(string)
				title, _ := q["question"].(string)
				if a, ok := result.Answers[id]; ok && id != "" && title != "" {
					answers[title] = strings.Join(a.Answers, ", ")
				}
			}
		} else {
			answers = hdcAskAnswers(t.Result, hdcAskQuestions(t))
		}
		if len(answers) == 0 && !strings.HasPrefix(strings.TrimSpace(t.Result), "The user did not answer") {
			return nil
		}
		pt.Output, _ = json.Marshal(map[string]any{"answers": answers})
		pt.State = "output-available"
	}
	return pt
}

// hdcAskCard draws the call as Alma's chat does; false when it can't.
func (a *App) hdcAskCard(c *ui.Context, p *theme.Palette, t *herdr.ToolCall) bool {
	pt := hdcAskPart(t)
	if pt == nil || len(msgParseQuestions(pt)) == 0 {
		return false
	}
	ui.Column(c.Key("ask:" + t.ID)).FillWidth().Children(func() {
		a.msgAskResultCard(c, p, pt)
	})
	return true
}
