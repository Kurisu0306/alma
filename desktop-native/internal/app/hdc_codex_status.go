package app

import (
	"context"
	"time"

	"github.com/egoist/mygo/ui"
	"github.com/yetone/alma/desktop-native/internal/herdr"
	"github.com/yetone/alma/desktop-native/internal/i18n"
	"github.com/yetone/alma/desktop-native/internal/theme"
)

// Codex consumes the next keystrokes while /status is open. Mirror it in
// place of the composer, leaving any draft intact until the overlay closes.
func (a *App) hdcCodexStatus(c *ui.Context, p *theme.Palette, ps *hdcPaneSt) {
	status := ps.codexStatus
	ui.Column(c.Key("codex-status")).FillWidth().Radius(14).Border(1, p.Border).
		Background(p.Muted.Alpha(.35)).Gap(8).Padding(10, 12).Margin(0, 0, 10, 0).Children(func() {
		ui.Row(c.Key("head")).FillWidth().AlignItems(ui.Center).Gap(4).Children(func() {
			ui.Text(c, "/status").Font(theme.FontMono).FontSize(13).FontWeight(600).TextColor(p.Foreground).Grow(1)
			btn := ghostIcon{w: 26, radius: radiusMd, icon: 14, fg: p.MutedForeground, hoverFg: p.Foreground}
			if btn.build(c.Key("prev"), p, hdcaChevronLeft, i18n.T("common.previous", "Previous")).Clicked() {
				a.hdcCodexStatusKey(ps, "left")
			}
			ui.Text(c, status.Tab).FontSize(13).FontWeight(500).TextColor(p.Foreground).MinWidth(0).Width(95).TextAlign(ui.Center).MaxLines(1)
			if btn.build(c.Key("next"), p, hdciChevronRight, i18n.T("common.next", "Next")).Clicked() {
				a.hdcCodexStatusKey(ps, "right")
			}
			if btn.build(c.Key("close"), p, hdciX, i18n.T("common.close", "Close")).Clicked() {
				a.hdcCodexStatusKey(ps, "esc")
			}
		})
		ui.Scroll(c.Key(status.Tab)).FillWidth().MaxHeight(230).Children(func() {
			ui.Text(c, status.Body).Font(theme.FontMono).FontSize(12).LineHeight(1.55).TextColor(p.Foreground).FillWidth().Selectable()
		})
		if id := ps.sel.Pane.SessionID; id != "" {
			if hdcOutlineBtn(c.Key("copy"), p, hdciCopy, i18n.T("herdr.chat.copySessionId", "Copy session ID")).AlignSelf(ui.Start).Clicked() {
				c.WriteClipboard(id)
				a.showToast(i18n.T("common.copied", "Copied"))
			}
		}
	})
}

func (a *App) hdcCodexStatusEscape() bool {
	if !a.hdsOn() {
		return false
	}
	s := a.hdcSt()
	ps := s.panes[s.key]
	if ps == nil || ps.shown != "chat" || ps.codexStatus.Body == "" {
		return false
	}
	sel := a.hdcSelection()
	if sel == nil || sel.Backend != ps.sel.Backend || sel.Pane.ID != ps.sel.Pane.ID || sel.Pane.SessionID != ps.sel.Pane.SessionID {
		return false
	}
	a.hdcCodexStatusKey(ps, "esc")
	return true
}

// Esc on a regular Codex prompt can interrupt a turn. Check the current
// screen before acting, and cancel the request on a pane or session switch.
func (a *App) hdcCodexStatusKey(ps *hdcPaneSt, key string) {
	const effect = "codex-status-key"
	seen, sel := ps.codexStatus, ps.sel
	if seen.Body == "" || ps.effects[effect] != nil {
		return
	}
	b, id := sel.Backend, sel.Pane.ID
	tap := ps.screenTap(b, id)
	ps.effect(effect, key, func(parent context.Context) {
		ctx, cancel := context.WithTimeout(parent, 5*time.Second)
		defer cancel()
		screen, err := b.Screen(ctx, id, false)
		if err == nil && herdr.ParseCodexStatus(screen) == seen {
			err = b.SendKeys(ctx, id, key)
			hdcSleep(ctx, 120*time.Millisecond)
		}
		tap.refresh()
		a.update(func() {
			if parent.Err() != nil {
				return
			}
			ps.stopEffect(effect)
			if err != nil {
				a.showToast(err.Error())
			}
		})
	})
}
