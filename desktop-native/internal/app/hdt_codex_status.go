package app

import (
	"strings"

	"github.com/yetone/alma/desktop-native/internal/herdr"
)

// Codex /status initially selects a tab but no row. In the Session tab
// Enter copies this pane's session ID by default. Once a row is selected,
// use its visible value. The stock screen feed doesn't carry OSC 52.
func (st *hdtScreenState) codexStatusCopy(pane *hdtPane) string {
	if pane.Agent != "codex" || len(pane.SessionID) != 36 || pane.ID != st.paneID ||
		!st.focused || !st.pinned || st.history != nil || st.composing != "" || !st.sel.empty() {
		return ""
	}
	// Use the same live overlay as Chat, before Web reflow splits its rows.
	panel := herdr.ParseCodexStatus(st.shown)
	if panel.Tab != "Session" {
		return ""
	}
	var session, selected, label string
	var marked, seenSession, seenSelection bool
	for _, line := range strings.Split(panel.Body, "\n") {
		// Narrow terminals put the UUID on indented continuation lines.
		// Do not confuse a wrapped thread title with a new field.
		if strings.HasPrefix(line, "    ") {
			if label == "" {
				return ""
			}
			part := strings.TrimSpace(line)
			if label == "Session" {
				session += part
			}
			if marked {
				selected += part
			}
			continue
		}
		row, marker := strings.CutPrefix(strings.TrimSpace(line), "›")
		key, value, ok := strings.Cut(strings.TrimSpace(row), ":")
		if !ok || key == "" || marker && seenSelection {
			return ""
		}
		label, marked = key, marker
		if label == "Session" {
			if seenSession {
				return ""
			}
			seenSession = true
			session = strings.TrimSpace(value)
		}
		if marked {
			seenSelection = true
			selected = strings.TrimSpace(value)
		}
	}
	if session != pane.SessionID || panel.EnterCopy != seenSelection {
		return ""
	}
	if seenSelection {
		return selected
	}
	return session
}
