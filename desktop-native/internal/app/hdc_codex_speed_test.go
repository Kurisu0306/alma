package app

import (
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"
	"github.com/yetone/alma/desktop-native/internal/i18n"
	"github.com/yetone/alma/desktop-native/internal/theme"
)

func TestHdcSpeedChip(t *testing.T) {
	fast := i18n.T("reasoning.fast", "Fast")
	for tier, want := range map[string]string{
		"": "", "unknown": fast + " ?", "standard": i18n.T("reasoning.standard", "Standard"),
		"fast": fast, "ultrafast": i18n.T("reasoning.ultrafast", "Ultrafast"), "flex": "Flex",
	} {
		tt := ui.NewTester(func(c *ui.Context) {
			hdcSpeedChip(c, theme.Light(), tier)
		}, 160, 48)
		tt.Frame()
		if (want == "" && len(tt.Texts()) > 0) || (want != "" && !slices.Contains(tt.Texts(), want)) {
			t.Errorf("tier %q: got %v, want %q", tier, tt.Texts(), want)
		}
	}
}
