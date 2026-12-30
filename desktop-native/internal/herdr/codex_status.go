package herdr

import "strings"

// CodexStatus is the live /status overlay. Only the visible tab is in
// pane.read. Don't expose previous terminal output as part of the panel.
type CodexStatus struct {
	Tab, Body string
	EnterCopy bool // the footer advertises a selected row
}

func ParseCodexStatus(screen string) CodexStatus {
	if !strings.Contains(screen, "Session status") && !strings.Contains(screen, "try past") {
		return CodexStatus{}
	}
	screen = strings.TrimSpace(PromptStripAnsi(screen))
	footer := strings.Join(strings.Fields(screen[strings.LastIndex(screen, "\n")+1:]), " ")
	// Codex drops labels to fit the terminal, sometimes only after a
	// selection adds "enter copy" to the footer.
	full := strings.Contains(footer, "j/k select") && strings.HasSuffix(footer, "esc close")
	compact := strings.HasPrefix(footer, "←→ ↑/↓/j/k ") && strings.Contains(footer, "c all ") && strings.HasSuffix(footer, " esc")
	if !full && !compact {
		return CodexStatus{}
	}
	lines := strings.Split(screen, "\n")
	for i := len(lines) - 2; i >= 0; i-- {
		title := strings.TrimSpace(lines[i])
		// At narrow widths the transient copy confirmation replaces the title.
		sent := compact && strings.HasPrefix(title, "Sent ") && strings.Contains(title, " · try past")
		if !strings.HasPrefix(title, ">_ Session status") && !sent {
			continue
		}
		rows := lines[i+1 : len(lines)-1]
		for len(rows) > 0 && strings.TrimSpace(rows[0]) == "" {
			rows = rows[1:]
		}
		if len(rows) < 2 {
			break
		}
		tabs := strings.Join(strings.Fields(rows[0]), " ")
		if tabs != "Overview Configuration Session" && !(compact && tabs == "‹ Configuration Session") {
			break
		}
		// The active tab's highlight is lost in the plain screen feed.
		tab := "Overview"
		var body []string
		for _, row := range rows[1:] {
			row = strings.TrimRight(row, " \r")
			if row == "" {
				continue
			}
			key, _, _ := strings.Cut(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(row), "›")), ":")
			switch key {
			case "Directory", "Permissions", "Agents.md", "Model provider":
				tab = "Configuration"
			case "Session", "Collaboration mode", "Thread name":
				tab = "Session"
			}
			body = append(body, strings.TrimPrefix(row, "  "))
		}
		if len(body) != 0 {
			return CodexStatus{Tab: tab, Body: strings.Join(body, "\n"), EnterCopy: strings.Contains(footer, "enter copy")}
		}
		break
	}
	return CodexStatus{}
}
