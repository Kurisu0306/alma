package app

import (
	"context"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
	"github.com/yetone/alma/desktop-native/internal/i18n"
	"github.com/yetone/alma/desktop-native/internal/theme"
)

// Codex can change speed in Terminal without producing a chat item. Refresh
// on a send, status or view change, and check occasionally while mounted.
func (a *App) hdcWatchCodexSpeed(ps *hdcPaneSt, mode string) {
	sel := ps.sel
	pane := sel.Pane
	if !webBuild || ps.readOnly || sel.Remote || sel.Machine != "" || sel.Backend == nil ||
		pane.Agent != "codex" || pane.SessionID == "" || !strings.HasPrefix(pane.ID, "hc:t") {
		ps.stopEffect("codex-speed")
		ps.codexSpeed = ""
		return
	}
	key := pane.ID + "|" + pane.SessionID + "|"
	if old := ps.effects["codex-speed"]; old == nil || !strings.HasPrefix(old.dep, key) {
		ps.codexSpeed = "unknown"
	}
	dep := key + mode + "|" + pane.AgentStatus + "|" + strconv.Itoa(ps.sent)
	prev, backend, sent := ps.codexSpeed, sel.Backend, ps.sent
	ps.effect("codex-speed", dep, func(ctx context.Context) {
		path := "/api/alma-web/codex-speed?pane=" + url.QueryEscape(pane.ID) + "&session=" + url.QueryEscape(pane.SessionID)
		for n := 0; ctx.Err() == nil; n++ {
			r, err := backend.Get(ctx, path)
			if ctx.Err() != nil || r.Status == 404 {
				return
			}
			if err == nil && r.OK {
				data, _ := r.JSON.(map[string]any)
				speed, _ := data["speed"].(string)
				if speed == "" {
					speed = "unknown"
				}
				if speed != prev {
					prev = speed
					a.update(func() {
						if ctx.Err() == nil && ps.sel != nil && ps.sel.Pane.SessionID == pane.SessionID {
							ps.codexSpeed = speed
						}
					})
				}
			}
			wait := 12 * time.Second
			if n == 0 && mode == "chat" && sent > 0 {
				wait = time.Second // a slash command can precede its settings event
			} else if mode == "screen" {
				wait = 4 * time.Second
			}
			if !hdcSleep(ctx, wait) {
				return
			}
		}
	})
}

func hdcSpeedChip(c *ui.Context, p *theme.Palette, speed string) ui.Element {
	if speed == "" {
		return ui.Element{}
	}
	fast := i18n.T("reasoning.fast", "Fast")
	name, tip := fast+" ?", i18n.T("reasoning.speed", "Speed")
	active := speed == "fast" || speed == "ultrafast"
	switch speed {
	case "standard":
		name, tip = i18n.T("reasoning.standard", "Standard"), i18n.T("chat.fastCommand.off", "Fast is off")
	case "fast":
		name, tip = fast, i18n.T("chat.fastCommand.on", "Fast is on")
	case "ultrafast":
		name = i18n.T("reasoning.ultrafast", "Ultrafast")
	case "flex":
		name = "Flex"
	}
	fg := p.MutedForeground
	chip := ui.Row(c.Key("codex-speed")).Height(19).Shrink(0).AlignItems(ui.Center).Padding(0, 5).Radius(radiusMd).Gap(2.5)
	if active {
		fg = hdOgAmber(p)
		chip.Background(fg.Alpha(.11))
	}
	z6Title(c, p, chip, tip).Children(func() {
		if active {
			ui.Icon(c, cmpZapFill).Size(10, 10).TextColor(fg)
		}
		ui.Text(c, name).FontSize(textXs).FontWeight(500).LineHeight(lhXs).SingleLine().TextColor(fg)
	})
	return chip
}
