//go:build js

package app

import (
	"syscall/js"

	"github.com/egoist/mygo/ui"
)

// webBuild: the app runs in a browser tab served by alma-server (main_js.go).
const webBuild = true

var webFileUI = webBuild

var webDownloadURLHook func(url, filename string)

// WebContent tells the gateway which shortcuts to use for MyGo's shared
// textarea. Collect focus across all panes in the window, including docks
// and remote views. A terminal that leaves the tree loses focus too.
func (a *App) WebContent() *ui.Content {
	const key = "almaHerdrTerminalFocused"
	js.Global().Set(key, false)
	return ui.View(func(c *ui.Context) {
		was := a.webTerm
		a.webTerm = false
		a.View(c)
		if a.webTerm != was {
			js.Global().Set(key, a.webTerm)
		}
	})
}

// webDownloadURL triggers a browser download of u as filename via a hidden
// <a href="..." download="..."> click so the browser streams the response
// straight to disk without buffering the file in WebAssembly memory.
func webDownloadURL(u, filename string) {
	if webDownloadURLHook != nil {
		webDownloadURLHook(u, filename)
		return
	}
	if u == "" {
		return
	}
	doc := js.Global().Get("document")
	body := doc.Get("body")
	if body.IsNull() || body.IsUndefined() {
		return
	}
	a := doc.Call("createElement", "a")
	a.Set("href", u)
	if filename != "" {
		a.Set("download", filename)
	}
	a.Set("rel", "noopener")
	a.Get("style").Set("display", "none")
	body.Call("appendChild", a)
	a.Call("click")
	a.Call("remove")
}

// webPrefKey is the localStorage key a prefs file is kept under: a
// browser tab has no disk to write it to, so a switch turned on in the
// web UI was off again after a reload (Discord: doraemon).
func webPrefKey(name string) string { return "alma-native:" + name }

// webPrefRead reads a prefs file from the page's localStorage. The
// second result is true in a browser even when nothing is kept yet, so
// the disk is never tried.
func webPrefRead(name string) (b []byte, ok bool) {
	defer func() {
		if recover() != nil {
			b, ok = nil, true
		}
	}()
	v := js.Global().Get("localStorage").Call("getItem", webPrefKey(name))
	if v.Type() == js.TypeString {
		return []byte(v.String()), true
	}
	return nil, true
}

// webPrefWrite keeps a prefs file in the page's localStorage.
func webPrefWrite(name string, b []byte) bool {
	defer func() { recover() }() // storage the page may not use
	js.Global().Get("localStorage").Call("setItem", webPrefKey(name), string(b))
	return true
}

// The desktop dock's loopback preview server is absent in a browser.
// The authenticated gateway may expose a sandboxed, exact-path preview.
func webPreviewHTML(path string) (opened bool) {
	defer func() { _ = recover() }()
	o := js.Global().Get("almaWebOutputs")
	return o.Truthy() && o.Get("openHTML").Type() == js.TypeFunction && o.Call("openHTML", path).Truthy()
}

// Web builds can resolve earlier output pages without extending the visible chat.
func webOutputHistory(pane string, known int) (result string) {
	defer func() { _ = recover() }()
	o := js.Global().Get("almaWebOutputs")
	if o.Truthy() && o.Get("history").Type() == js.TypeFunction {
		return o.Call("history", pane, known).String()
	}
	return ""
}
