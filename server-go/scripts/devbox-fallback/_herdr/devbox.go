package herdr

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const nbgNeon = "magpie/nbg/gemini-4-neon:high"

// The private Core bridge puts the verified launcher entry immediately after
// argv[0]. An empty account label alone cannot distinguish Personal from an
// unknown Codex process, or native agy from Magpie.
func (s *Service) devboxSource(pane, agent string) bool {
	if pane == "" {
		// An agent-only candidates query previews its default launcher. A
		// handoff always requires a pane and checks the actual process below.
		return true
	}
	if !isCoreID(pane) || MachineOf(fromCoreID(pane)) != "" || s.Runtime.CoreSource == nil {
		return false
	}
	t, err := s.Runtime.CoreSource.terminal(pane)
	if err != nil || addressOf(t) != fromCoreID(pane) {
		return false
	}
	return personalLauncher(agent, foregroundArgv(t))
}

func personalLauncher(agent string, argv []string) bool {
	if len(argv) < 2 || filepath.Base(argv[0]) != agent {
		return false
	}
	for _, arg := range argv[2:] {
		if strings.HasPrefix(arg, "--alma-entry=") {
			return false
		}
	}
	switch agent {
	case "codex":
		return argv[1] == "--alma-entry=personal" || argv[1] == "--alma-entry=personal.inherit"
	case "agy":
		return argv[1] == "--alma-entry=native"
	}
	return false
}

// Only the registered Company Dev home can receive a Codex handoff. Match
// filesystem identity, including symlinks, never a mutable display name.
func devboxCandidates(home, agent, account string, failed []string, accounts []AgentAccount, viable, skipped []FailoverCandidate) ([]FailoverCandidate, []FailoverCandidate) {
	if agent == "agy" && account == "" && !slices.Contains(failed, "agy") {
		// agy uses a model switch, not a second Alma login. The official
		// account's exhausted quota says nothing about the Magpie route.
		return []FailoverCandidate{{Agent: "agy", SameAgent: true, Model: nbgNeon}}, nil
	}
	if agent != "codex" || home == "" {
		return nil, nil
	}
	homes := filepath.Join(home, ".local/share/codex-private/homes")
	personal, err := os.Stat(filepath.Join(homes, "personal"))
	if err != nil {
		return nil, nil
	}
	dev, err := os.Stat(filepath.Join(homes, "company-dev"))
	if err != nil || os.SameFile(personal, dev) {
		return nil, nil
	}
	sourceOK := account == ""
	var target string
	for _, a := range accounts {
		if a.Agent != "codex" || a.ID == "" {
			continue
		}
		dir, err := os.Stat(a.Dir)
		if err != nil {
			continue
		}
		if a.ID == account && os.SameFile(dir, personal) {
			sourceOK = true
		}
		if os.SameFile(dir, dev) {
			if target != "" || slices.Contains(failed, TargetKey("codex", a.ID)) {
				return nil, nil
			}
			target = a.ID
		}
	}
	if !sourceOK || target == "" {
		return nil, nil
	}
	// Keep upstream's login, quota and failed-target checks.
	onlyDev := func(list []FailoverCandidate) []FailoverCandidate {
		for _, c := range list {
			if c.Agent == "codex" && c.AccountID == target {
				return []FailoverCandidate{c}
			}
		}
		return nil
	}
	return onlyDev(viable), onlyDev(skipped)
}
