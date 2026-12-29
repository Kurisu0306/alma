package app

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
	"github.com/yetone/alma/desktop-native/internal/api"
	"github.com/yetone/alma/desktop-native/internal/herdr"
	"github.com/yetone/alma/desktop-native/internal/i18n"
	"github.com/yetone/alma/desktop-native/internal/theme"
)

type hdcCodexReply struct {
	Question, Answer string
}

// Codex records asynchronous replies separately, in user envelopes which
// the stock transcript reader strips as context. The local Web gateway can
// recover them. They are display-only and never authorize a terminal action.
func (a *App) hdcCodexReplies(ps *hdcPaneSt, last string) {
	sel := ps.sel
	pane := sel.Pane
	if !webBuild || last == "" || sel.Remote || sel.Machine != "" || pane.Agent != "codex" || pane.SessionID == "" {
		ps.stopEffect("codex-replies")
		return
	}
	dep := pane.SessionID + "|" + last + "|" + pane.AgentStatus
	queued := ps.codexFollowUp
	if queued {
		dep += "|queue"
	}
	ps.effect("codex-replies", dep, func(ctx context.Context) {
		path := "/api/alma-web/codex-replies?pane=" + url.QueryEscape(pane.ID) + "&session=" + url.QueryEscape(pane.SessionID)
		// Codex may record the answer just after closing the queue.
		for _, delay := range []time.Duration{0, 2 * time.Second, 8 * time.Second} {
			if delay > 0 && (pane.AgentStatus != "working" || !hdcSleep(ctx, delay)) {
				return
			}
			r, err := sel.Backend.Get(ctx, path)
			if err != nil || !r.OK || ctx.Err() != nil {
				return
			}
			b, _ := json.Marshal(r.JSON)
			var replies map[string]hdcCodexReply
			if json.Unmarshal(b, &replies) != nil {
				return
			}
			a.update(func() {
				if ctx.Err() == nil && ps.sel.Pane.SessionID == pane.SessionID {
					if ps.codexReplies == nil {
						ps.codexReplies = make(map[string]hdcCodexReply)
					}
					for k, v := range replies {
						ps.codexReplies[k] = v
					}
				}
			})
			if _, ok := replies[last+"/0"]; ok || queued {
				return
			}
		}
	})
}

// Compare the entire question and all choices before sending anything to
// an opened queue. Numbered rows and the label "Other" alone are ambiguous.
func hdcCodexMatches(q api.Question, prompt *herdr.PendingPrompt) bool {
	if prompt == nil || !prompt.CodexFollowUp || prompt.Question == nil || len(prompt.Options) != len(q.Options)+1 {
		return false
	}
	same := func(x, y string) bool {
		return strings.Join(strings.Fields(x), " ") == strings.Join(strings.Fields(y), " ")
	}
	if !same(q.Question, *prompt.Question) {
		return false
	}
	for i, o := range q.Options {
		if !same(o.Label, prompt.Options[i].Label) {
			return false
		}
	}
	return true
}

func (a *App) hdcCodexChoose(ps *hdcPaneSt, id string, q api.Question, index int, prompt *herdr.PendingPrompt) {
	choose := func(now *herdr.PendingPrompt) {
		if id != ps.codexAskID || !hdcCodexMatches(q, now) {
			a.showToast(i18n.T("herdr.prompt.changed", "The question changed on the computer. Nothing was sent."))
			return
		}
		a.hdcPromptChoose(ps, index, now, func() { ps.focusComposer = true })
	}
	if len(prompt.Options) == 0 {
		a.hdcOpenCodexQueue(ps, prompt, choose)
	} else {
		choose(prompt)
	}
}

func (a *App) hdcCodexNoticeCard(c *ui.Context, p *theme.Palette, ps *hdcPaneSt, id string, questions []api.Question) {
	pr := &ps.prompt
	prompt := pr.prompt
	live := id != "" && id == ps.codexAskID && ps.codexFollowUp && pr.mounted && !pr.ghost && prompt != nil && prompt.CodexFollowUp
	ui.Column(c.Key("codex-notice:"+id)).FillWidth().Gap(10).Radius(mgCardRadius).Border(1, p.Border).Background(p.Card).Padding(12, 14).Children(func() {
		for i, q := range questions {
			reply, answered := ps.codexReplies[id+"/"+itoa(i)]
			answered = answered && reply.Question == q.Question
			// A collapsed queue doesn't identify the active question. Only
			// offer the shortcut for a single question, then verify it live.
			active := live && !answered
			if active && len(prompt.Options) == 0 {
				active = len(questions) == 1 && prompt.Question != nil && *prompt.Question == "1 question"
			} else if active {
				active = hdcCodexMatches(q, prompt)
			}
			ui.Column(c.Key(i)).FillWidth().Gap(5).Children(func() {
				ui.Text(c, q.Question).FontSize(13.5).FontWeight(600).LineHeight(1.4).TextColor(p.Foreground).FillWidth().TextAlign(ui.Start).Selectable()
				marked := false
				for j, o := range q.Options {
					if active {
						row := ui.ButtonBase(c.Key(j)).FillWidth().MinHeight(34).Gap(8).AlignItems(ui.Center).Radius(6).Padding(4, 8).Label(o.Label)
						bg := p.Foreground.Alpha(.035)
						if row.Hovered() || row.Focused() {
							bg = p.Primary.Alpha(.12)
						}
						row.Background(bg).Children(func() {
							ui.Text(c, itoa(j+1)).FontSize(textSm).TextColor(p.MutedForeground)
							ui.Text(c, o.Label).FontSize(textSm).LineHeight(lhSm).TextColor(p.Foreground).Grow(1).MinWidth(0).TextAlign(ui.Start)
						})
						if row.Clicked() && !pr.submitting && pr.editing == "" && pr.answering.seq == 0 {
							a.hdcCodexChoose(ps, id, q, j, prompt)
						}
						continue
					}
					ui.Row(c.Key(j)).FillWidth().Gap(8).AlignItems(ui.Start).Children(func() {
						ui.Text(c, itoa(j+1)).FontSize(textSm).LineHeight(lhSm).TextColor(p.MutedForeground)
						if answered && reply.Answer == o.Label {
							marked = true
							ui.Icon(c, hdcs2Check).Size(16, 16).TextColor(p.Primary)
						}
						ui.Text(c, o.Label).FontSize(textSm).LineHeight(lhSm).TextColor(p.Foreground).Grow(1).MinWidth(0).TextAlign(ui.Start).Selectable()
					})
				}
				if answered && !marked {
					ui.Row(c.Key("answer")).FillWidth().Gap(8).AlignItems(ui.Start).Children(func() {
						ui.Icon(c, hdcs2Check).Size(16, 16).TextColor(p.Primary)
						ui.Text(c, reply.Answer).FontSize(textSm).LineHeight(lhSm).TextColor(p.Foreground).Grow(1).MinWidth(0).TextAlign(ui.Start).Selectable()
					})
				}
			})
		}
	})
}
