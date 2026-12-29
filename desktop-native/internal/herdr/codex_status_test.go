package herdr

import (
	"strings"
	"testing"
)

func TestParseCodexStatus(t *testing.T) {
	const header = "earlier text: not part of status\n  >_ Session status   v0.180.0\n\n   Overview   Configuration   Session \n\n"
	const footer = "\n  ←/→ tabs · ↑/↓/j/k select · c copy all · esc close\n"
	for _, tc := range []struct{ tab, body string }{
		{"Overview", "  Server:  Local\n  Model:  GPT-6\n  Token usage:  105 total\n  Limits:  data not available yet"},
		{"Configuration", "  Model:  GPT-6\n› Directory:  /example\n  Permissions:  Workspace"},
		{"Session", "  Account:  test@example.org\n  Collaboration mode:  Default\n  Session:  example-id"},
	} {
		got := ParseCodexStatus("\x1b[1m" + header + "\x1b[0m" + tc.body + footer)
		if got.Tab != tc.tab || strings.Contains(got.Body, "earlier text") || !strings.Contains(got.Body, strings.TrimSpace(strings.Split(tc.body, "\n")[1])) {
			t.Errorf("%s: %+v", tc.tab, got)
		}
	}
	screen := header + "  Model: example" + footer
	for _, s := range []string{screen + "› ", header, header + footer, "Session status" + footer, strings.Replace(screen, "Configuration", "Log", 1), strings.Replace(screen, "esc close", "esc cancel", 1)} {
		if got := ParseCodexStatus(s); got.Body != "" {
			t.Errorf("unexpected status for %q: %+v", s, got)
		}
	}
}
