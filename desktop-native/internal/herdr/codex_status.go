package herdr

import "strings"

// CodexStatus is the live /status overlay. Only the visible tab is in
// pane.read. Don't expose previous terminal output as part of the panel.
type CodexStatus struct {
	Tab, Body string
}

func ParseCodexStatus(screen string) CodexStatus {
	if !strings.Contains(screen, "Session status") {
		return CodexStatus{}
	}
	screen = strings.TrimSpace(PromptStripAnsi(screen))
	_, footer, ok := strings.Cut(screen[strings.LastIndex(screen, "\n")+1:], "j/k select")
	if !ok || !strings.HasSuffix(footer, "esc close") {
		return CodexStatus{}
	}
	lines := strings.Split(screen, "\n")
	for i := len(lines) - 2; i >= 0; i-- {
		if !strings.HasPrefix(strings.TrimSpace(lines[i]), ">_ Session status") {
			continue
		}
		rows := lines[i+1 : len(lines)-1]
		for len(rows) > 0 && strings.TrimSpace(rows[0]) == "" {
			rows = rows[1:]
		}
		if len(rows) < 2 || strings.Join(strings.Fields(rows[0]), " ") != "Overview Configuration Session" {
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
			return CodexStatus{Tab: tab, Body: strings.Join(body, "\n")}
		}
		break
	}
	return CodexStatus{}
}
