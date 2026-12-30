package app

import (
	"strings"

	"github.com/egoist/mygo/ui"

	"github.com/yetone/alma/desktop-native/internal/api"
	"github.com/yetone/alma/desktop-native/internal/i18n"
)

// webDownloadLabel is the label of the browser-mode Download file action.
func webDownloadLabel() string {
	return i18n.T("chat.downloadFile", "Download file")
}

// webWorkspaceDownloadURL builds the server URL and suggested filename for
// downloading p from alma-server in a browser. Workspace files (including SSH
// remote workspaces) go through /api/workspaces/:id/files-binary/...?download=1;
// external absolute paths go through /api/files-abs-binary?path=...&download=1.
func webWorkspaceDownloadURL(cl *api.Client, wsID, wsPath, p string) (href, filename string) {
	if cl == nil {
		return "", ""
	}
	p = strings.TrimSpace(p)
	if p == "" {
		return "", ""
	}
	filename = rcBase(p)
	if wsID != "" {
		if !c1ArtIsAbs(p) {
			return cl.ArtBinaryURL(wsID, p) + "?download=1", filename
		}
		if wsPath != "" {
			if rel, inWs := c1ArtRelPath(p, wsPath); inWs && rel != "" {
				return cl.ArtBinaryURL(wsID, rel) + "?download=1", filename
			}
		}
	}
	if !c1ArtIsAbs(p) {
		return "", ""
	}
	return cl.ArtExternalBinaryURL(p) + "&download=1", filename
}

// webDownloadArtFile downloads a file shown in the Artifacts dock (Files tree,
// file preview, Outputs panel, or inline file ref) to the browser's computer.
func (a *App) webDownloadArtFile(s *artState, p string) {
	if s == nil {
		s = a.artS()
	}
	cl := s.cl(a)
	href, name := webWorkspaceDownloadURL(cl, s.wsID, s.wsPath, p)
	if href == "" {
		return
	}
	webDownloadURL(href, name)
}

// webDownloadPath downloads an absolute path (end-of-turn resource card, Herdr
// file card/link, Sources menu) on sd's server to the browser's computer.
func (a *App) webDownloadPath(sd rcSide, p string) {
	href, name := a.webPathURL(sd, p)
	if href != "" {
		webDownloadURL(href, name)
	}
}

func (a *App) webPathURL(sd rcSide, p string) (string, string) {
	cl := sd.cl
	if cl == nil {
		cl = a.client
	}
	var wsID, wsPath string
	if s := a.artS(); s != nil && s.wsID != "" && (!sd.remote || s.cl(a) == cl) {
		wsID, wsPath = s.wsID, s.wsPath
	} else if !sd.remote {
		if w := a.cvThreadWorkspace(); w != nil {
			wsID, wsPath = w.ID, w.Path
		}
	}
	return webWorkspaceDownloadURL(cl, wsID, wsPath, p)
}

// webPreviewChatFile uses Files for rendered Markdown, images and text.
// HTML never goes to the desktop loopback browser or the main Web document.
func (a *App) webPreviewChatFile(sd rcSide, path string, herdr bool) bool {
	switch outViewKind(path) {
	case outViewPage:
		if herdr && !sd.remote && webPreviewHTML(path) {
			return true
		}
		href, name := a.webPathURL(sd, path)
		return href != "" && webPreviewDownload(href, name)
	case outViewMarkdown, outViewText, outViewImage:
		a.artOpenFile(path)
		a.w5().res.foldOnOpen = a.artS().files.pending
		return true
	}
	return false
}

func webFilePreviewLabel(path string) string {
	if outViewKind(path) == outViewPage {
		return i18n.T("artifactsUi.preview", "Preview")
	}
	return i18n.T("chat.endResource.reviewInSidebar", "Preview in sidebar")
}

// Keep the arrow and explicit Download action independent of the card body.
func (a *App) webChatFileActs(c *ui.Context, path string, side func() rcSide, herdr, far bool) w5FileActs {
	download := func() { a.webDownloadPath(side(), path) }
	canPreview := !far && outViewKind(path) != outViewNone
	open := func() {
		if !canPreview || !a.webPreviewChatFile(side(), path, herdr) {
			download()
		}
	}
	return w5FileActs{open: open, arrow: download, arrowLabel: webDownloadLabel(), menu: func(mn *ui.Menu) {
		if canPreview && mn.Item(webFilePreviewLabel(path)).Chosen() {
			open()
		}
		if mn.Item(webDownloadLabel()).Chosen() {
			download()
		}
		mn.Separator()
		if mn.Item(i18n.T("chat.endResource.copyPath", "Copy path")).Chosen() {
			c.WriteClipboard(path)
		}
	}}
}
