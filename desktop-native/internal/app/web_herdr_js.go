package app

import "syscall/js"

func newWebHerdrRoute() (r *webHerdrRoute) {
	r = &webHerdrRoute{}
	defer func() { recover() }() // sessionStorage can be disabled
	g := js.Global()
	loc := g.Get("location")
	base := g.Get("URL").New("./", loc.Get("href")).Get("pathname").String()
	key := "alma-web:herdr-route-v1:" + base
	store := g.Get("sessionStorage")
	raw := store.Call("getItem", key)
	r.write = func(data string) {
		defer func() { recover() }()
		store.Call("setItem", key, data)
	}
	if raw.IsNull() {
		return
	}
	r.load(raw.String(), loc.Get("search").String() != "" || loc.Get("hash").String() != "")
	if !r.pending {
		return
	}
	// A slow snapshot must never take over after the user starts working.
	cancel := js.FuncOf(func(_ js.Value, args []js.Value) any {
		if args[0].Get("isTrusted").Bool() {
			r.interrupted = true
		}
		return nil
	})
	events := []string{"pointerdown", "keydown", "touchstart"}
	for _, name := range events {
		g.Call("addEventListener", name, cancel, true)
	}
	r.stop = func() {
		for _, name := range events {
			g.Call("removeEventListener", name, cancel, true)
		}
		cancel.Release()
	}
	return
}
