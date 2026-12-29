package app

import "strings"

// Codex /status initially selects a tab but no row. In the Session tab
// Enter copies this pane's session ID by default. Once a row is selected,
// use its visible value. The stock screen feed doesn't carry OSC 52.
func (st *hdtScreenState) codexStatusCopy(pane *hdtPane) string {
	if pane.Agent != "codex" || len(pane.SessionID) != 36 || pane.ID != st.paneID ||
		!st.focused || !st.pinned || st.history != nil || st.composing != "" || !st.sel.empty() {
		return ""
	}
	// Only the bottom panel of the live screen counts. Never act on an
	// earlier status in scrollback or an unrelated UUID (e.g. workspace).
	i := len(st.rows)
	prev := func() string {
		for i > 0 {
			i--
			if line := strings.TrimSpace(string(st.rows[i].text)); line != "" {
				return line
			}
		}
		return ""
	}
	footer := prev()
	if !strings.Contains(footer, "j/k select") || !strings.HasSuffix(footer, "esc close") {
		return ""
	}
	selected, session := "", ""
	for range 12 {
		line := prev()
		if strings.Join(strings.Fields(line), " ") == "Overview Configuration Session" {
			if !strings.HasPrefix(prev(), ">_ Session status") || session != pane.SessionID ||
				strings.Contains(footer, "enter copy") != (selected != "") {
				return ""
			}
			if selected != "" {
				return selected
			}
			return session
		}
		row, marked := strings.CutPrefix(line, "›")
		label, value, ok := strings.Cut(strings.TrimSpace(row), ":")
		if !ok {
			return ""
		}
		value = strings.TrimSpace(value)
		if label == "Session" {
			if session != "" {
				return ""
			}
			session = value
		}
		if marked {
			if selected != "" || value == "" {
				return ""
			}
			selected = value
		}
	}
	return ""
}
