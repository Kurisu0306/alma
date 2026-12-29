package app

import (
	"encoding/json"

	"github.com/yetone/alma/desktop-native/internal/herdr"
)

// The bookmark belongs to this browser tab and deployment path. Keep the
// gateway's v1 fields so an already open tab survives its first upgrade.
// Never store a transcript, terminal buffer or a session file path.
type webHerdrBookmark struct {
	Herdr     bool   `json:"herdr"`
	Page      string `json:"page,omitempty"`
	Host      string `json:"host,omitempty"`
	Machine   string `json:"machine,omitempty"`
	Pane      string `json:"pane,omitempty"`
	Tab       string `json:"tab,omitempty"`
	Workspace string `json:"workspace,omitempty"`
	Session   string `json:"session,omitempty"`
	Mode      string `json:"mode,omitempty"`
}

type webHerdrRoute struct {
	write                func(string)
	saved                webHerdrBookmark
	pending, interrupted bool
	stop                 func()
}

func (r *webHerdrRoute) load(raw string, explicit bool) {
	var b webHerdrBookmark
	if json.Unmarshal([]byte(raw), &b) != nil || (!b.Herdr && b.Pane == "") {
		return
	}
	if b.Host == "" {
		b.Host = herdr.LocalHostID
	}
	r.saved = b
	r.pending = !explicit
}

// A pane address can be recycled. Across a restart accept a moved session
// only when it has a single match in the original workspace on this host.
func (b webHerdrBookmark) target(s herdr.Snapshot) string {
	var moved string
	matches := 0
	for _, p := range s.Panes {
		if p.WorkspaceID != b.Workspace || (b.Machine != "" && b.Machine != p.MachineID) {
			continue
		}
		if b.Session != "" && (p.SessionKind != "id" || p.SessionID != b.Session) {
			continue
		}
		if p.ID == b.Pane && p.TabID == b.Tab {
			return p.ID
		}
		if b.Session != "" {
			moved = p.ID
			matches++
		}
	}
	if matches == 1 {
		return moved
	}
	return ""
}

// Run before View so the first Herdr frame uses the verified pane, without
// rewriting a snapshot, faking a shortcut or changing Core's focus.
func (r *webHerdrRoute) restore(a *App) {
	if !r.pending {
		return
	}
	b := r.saved
	route := a.cvRoute()
	if r.interrupted || a.draft[""] != "" || !a.hdsShownHerdrOn() || (route != "" && route != "/agents") {
		r.finish(a)
		return
	}
	if b.Herdr && route == "" {
		if b.Page == bdRoute || b.Page == lgRoute {
			a.hdsReplace(b.Page)
		} else {
			a.hdsReplace("/agents")
		}
	}
	if b.Pane == "" {
		r.finish(a)
		return
	}
	a.hds.webRestoring = b.Herdr
	reg := a.hds.reg
	if reg == nil || !reg.State().Ready {
		return
	}
	if !updRestoreHostExists(reg.State(), b.Host) {
		r.missing(a)
		return
	}
	store, _ := a.hdsWatch(b.Host)
	st := store.State()
	if !st.Live && st.Available != herdr.AvailNo {
		return
	}
	id := b.target(st.Snapshot)
	if !st.Live || id == "" {
		r.missing(a)
		return
	}
	r.finish(a)
	path := herdr.PaneRoute(b.Host, id)
	a.hds.lastAgents = path
	if !b.Herdr {
		return
	}
	a.hdsFollowPane(b.Host, id)
	if b.Mode == "chat" || b.Mode == "screen" {
		s := a.hdcSt()
		s.restoreModeKey, s.restoreMode = b.Host+":"+id, b.Mode
	}
	a.hdsReplace(path)
}

func (r *webHerdrRoute) missing(a *App) {
	r.finish(a)
	// Don't let /agents auto-open a recycled address as another session.
	if r.saved.Herdr && a.hdsShownAlmaOn() {
		a.hds.lastAgents = ""
		a.hdsReplace("")
	}
	r.save(webHerdrBookmark{})
}

func (r *webHerdrRoute) finish(a *App) {
	r.pending, a.hds.webRestoring = false, false
	if r.stop != nil {
		r.stop()
		r.stop = nil
	}
}

func (r *webHerdrRoute) remember(a *App) {
	if r.pending || r.write == nil {
		return
	}
	route := a.cvRoute()
	b := webHerdrBookmark{}
	switch route {
	case "/agents", bdRoute, lgRoute:
		b.Herdr, b.Page = true, route
	default:
		host, id, _ := hdsRouteOf(route)
		if id == "" {
			// Remember the last pane for a later sidebar switch, but stay on Alma.
			b = r.saved
			b.Herdr = false
		} else {
			p := a.hds.held
			if p == nil || p.ID != id || a.hds.heldHost != host {
				p = a.hdsFresh(host, id)
			}
			if p == nil {
				return // pane still loading
			}
			b = webHerdrBookmark{Herdr: true, Host: host, Machine: p.MachineID, Pane: id, Tab: p.TabID, Workspace: p.WorkspaceID}
			if p.SessionKind == "id" {
				b.Session = p.SessionID
			}
			// An agent restart can briefly drop agent_session. Don't downgrade
			// an exact session bookmark to an address-only match.
			old := r.saved
			if old.Host == host && old.Pane == id && old.Tab == b.Tab && old.Workspace == b.Workspace {
				if b.Machine == "" {
					b.Machine = old.Machine
				}
				if b.Session == "" && old.Machine == b.Machine {
					b.Session = old.Session
				}
			}
			if ps := a.hdcSt().panes[host+":"+id]; ps != nil {
				b.Mode = ps.mode
				if b.Mode == "" {
					b.Mode = ps.shown
				}
			}
		}
	}
	r.save(b)
}

func (r *webHerdrRoute) save(b webHerdrBookmark) {
	if r.saved == b || r.write == nil {
		return
	}
	r.saved = b
	data, _ := json.Marshal(b)
	r.write(string(data))
}
