// Alma's WASM client uses location.origin for API calls and WebSockets.
(() => {
  const base = new URL('./', location.href).pathname
  let imagePane, imageBefore
  function imageContext(url) {
    if (imagePane && !url.searchParams.has('machine') && !url.searchParams.has('computer')) {
      url.searchParams.set('pane',imagePane)
      if (imageBefore) url.searchParams.set('before',imageBefore)
    }
    return url.href
  }
  function underBase(value) {
    const u = new URL(value, location.href)
    if (u.protocol === 'sandbox:' && !u.host && u.pathname.startsWith('/mnt/data/') &&
        /\.(png|jpe?g|webp|gif)$/i.test(u.pathname)) {
      const file = new URL(base + 'api/herdr/file',location.origin)
      try { file.searchParams.set('path',decodeURIComponent(u.pathname)) }
      catch { return u.href }
      return imageContext(file)
    }
    if (u.host === location.host && /^(https?|wss?):$/.test(u.protocol)
        && !u.pathname.startsWith(base)) u.pathname = base + u.pathname.slice(1)
    if (u.origin===location.origin && window.almaWebOutputs) {
      const download=u.pathname===base+'api/files-abs-binary' && u.searchParams.get('download')==='1'
      if (download || u.pathname===base+'api/herdr/file') {
        const target=window.almaWebOutputs.fileURL(u.searchParams,download)
        if (target) return target
      }
    }
    if (u.origin === location.origin && u.pathname === base + 'api/herdr/file' &&
        u.searchParams.get('path')?.startsWith('/mnt/data/')) return imageContext(u)
    return u.href
  }
  // Alma's quota glance prioritizes unqualified window names. A " · " label
  // keeps a window in the popover without competing for the sidebar figure.
  const quotas = location.origin + base + 'api/quotas'
  async function quotaDisplay(response) {
    if (response.status !== 200) return response
    try {
      const data = await response.clone().json()
      let changed = false
      for (const account of data.accounts) {
        if (account.provider !== 'agy' || !Array.isArray(account.windows)) continue
        const weekly = account.windows.find(w => w.group === 'Gemini Models' && w.name === 'Weekly')
        if (!weekly || !Number.isFinite(weekly.used) || weekly.text || weekly.unlimited) continue
        for (const w of account.windows) {
          const group = w.group === 'Gemini Models' ? 'Gemini' :
            w.group === 'Claude and GPT models' ? 'Claude/GPT' : w.group || 'Other'
          const period = w.name === 'Weekly' ? '7d' : w.name === '5 hours' ? '5h' : w.name
          w.name = w === weekly ? 'Gemini Weekly' : group + ' · ' + period
          delete w.group
        }
        changed = true
      }
      // The panel is drawn on a canvas. A text-only window is a native
      // detail line, excluded from the sidebar percentage calculation.
      const at = Number(response.headers.get('X-Alma-Quota-At'))
      const stale = response.headers.get('X-Alma-Quota-Stale') === '1'
      const last = data.accounts.at(-1)
      if (Array.isArray(last?.windows) && (at > 0 || stale)) {
        const date = new Date(at)
        const day = date.toDateString() === new Date().toDateString() ? '' :
          (date.getMonth()+1)+'/'+date.getDate()+' '
        const text = at > 0 ? day+date.toTimeString().slice(0,8) : '待重试'
        last.windows.push({name:stale ? (at ? '上次刷新 · 待重试' : '刷新失败') : '上次刷新',text})
        changed = true
      }
      if (changed) return Response.json(data, {headers:{'Cache-Control':'no-store'}})
    } catch { /* Preserve the original response on errors or schema changes. */ }
    return response
  }
  // Each browser tab owns a navigation bookmark. Never persist a terminal's
  // contents or change Core's shared focus. A pane address may be recycled.
  function rememberHerdr() {
    const key = 'alma-web:herdr-route-v1:' + base
    const prefs = 'alma-native:ui-prefs.json'
    const panes = new Map()
    let store, saved, active, seen, pending, restoreOrder, interacted = false
    try {
      store = window.sessionStorage
      if (!store) return
      saved = JSON.parse(store.getItem(key))
    } catch { saved = null }
    if (!store) return
    function save(value) {
      try {
        if (value) store.setItem(key,JSON.stringify(value))
        else store.removeItem(key)
      } catch { /* Storage may be disabled. */ }
    }
    const identity = p => ({
      pane:p.pane_id, tab:p.tab_id, workspace:p.workspace_id, machine:p.machine_id,
      session:p.agent_session?.kind === 'id' ? p.agent_session.value : undefined
    })
    function target(rows) {
      const same = p => p.machine_id === saved.machine && p.workspace_id === saved.workspace
      const match = rows.find(p => same(p) && p.pane_id === saved.pane && p.tab_id === saved.tab &&
        (!saved.session || identity(p).session === saved.session))
      if (match || !saved.session) return match
      const restarted = rows.filter(p => same(p) && identity(p).session === saved.session)
      if (restarted.length === 1) return restarted[0]
    }
    function lastSeen(pane) {
      try {
        return JSON.parse(window.localStorage.getItem(prefs))?.['alma.herdr.activity.local']?.seen?.[pane]
      } catch { return undefined }
    }
    function open(pane) {
      if (!pane || !panes.has(pane)) return
      pending = null
      active = pane
      seen = lastSeen(active)
      save({...panes.get(active),herdr:true})
      if (restoreOrder) {
        window.setTimeout(restoreOrder,0)
        restoreOrder = null
      }
    }
    // Alma writes a final read marker when leaving a pane. Switching to a
    // different pane also requests its chat, even in Terminal mode.
    window.addEventListener('pagehide',() => {
      if (!active || !panes.has(active)) return
      save({...panes.get(active),herdr:lastSeen(active) === seen})
    })
    window.addEventListener('storage',e => {
      if (active && e.key === prefs) seen = lastSeen(active)
    })
    const cancel = e => {
      if (e.isTrusted) { interacted = true; pending = null }
    }
    for (const type of ['pointerdown','keydown','touchstart']) window.addEventListener(type,cancel,true)

    function switchSidebar() {
      if (!pending || !panes.has(pending) || active || interacted) return
      pending = null
      const t = document.querySelector('.mygo-window > textarea')
      if (!t) return
      // Use Alma's own "Switch sidebar" action, independent of sidebar size,
      // zoom, language or whether the desired tab is visible in the list.
      const mac = /Mac/.test(navigator.platform)
      const init = {key:'A',code:'KeyA',keyCode:65,shiftKey:true,ctrlKey:!mac,metaKey:mac,
        bubbles:true,cancelable:true}
      for (const type of ['keydown','keyup']) t.dispatchEvent(new KeyboardEvent(type,init))
    }
    let initial = true
    function watch(socket) {
      let original
      socket.addEventListener('close',() => { original = null },{once:true})
      socket.addEventListener('message',e => {
        if (typeof e.data !== 'string') return
        try {
          const msg = JSON.parse(e.data)
          if (msg.type === 'snapshot_delta') {
            original = null // Never replay a stale snapshot after a delta.
            const list = msg.lists?.panes
            for (const p of list?.upsert || []) panes.set(p.pane_id,identity(p))
            for (const id of list?.remove || []) panes.delete(id)
            return
          }
          const s = msg.snapshot
          if (msg.type !== 'snapshot' || s?.version !== 'herdr-core' || !Array.isArray(s.panes)) return
          original = null
          panes.clear()
          for (const p of s.panes) panes.set(p.pane_id,identity(p))
          if (!initial) return
          initial = false
          if (!saved?.pane || interacted || active || location.search || location.hash) return
          const p = target(s.panes)
          if (!p) { save(null); return }
          // The sidebar initially opens the most recently active pane. Give
          // the saved pane priority for this Web client only. Keep all other
          // panes in the snapshot so Alma never prunes their read markers.
          const priority = s.panes.reduce((max,row) => row !== p && Number.isSafeInteger(row.last_active)
            ? Math.max(max,row.last_active + 1) : max, Date.now())
          if (!(p.last_active >= priority)) {
            original = e.data
            p.last_active = priority
            Object.defineProperty(e,'data',{value:JSON.stringify(msg)})
            restoreOrder = () => {
              if (original && socket.readyState === 1)
                socket.dispatchEvent(new MessageEvent('message',{data:original}))
              original = null
            }
          }
          if (!saved.herdr) return
          pending = p.pane_id
          window.requestAnimationFrame(()=>window.requestAnimationFrame(switchSidebar))
        } catch { /* Keep the native client usable on protocol changes. */ }
      })
    }
    return {open,watch}
  }
  const route = rememberHerdr()
  const fetch0 = window.fetch.bind(window)
  const autoQuota = location.origin + base + 'api/alma-web/quotas/'
  let quotaSeen = false
  // Let the native minute poll drive the schedule. On returning to a tab,
  // start a due refresh immediately even if its native timer was suspended.
  document.addEventListener?.('visibilitychange',()=>{
    if (!quotaSeen || document.hidden) return
    fetch0(autoQuota+'resume',{method:'POST'}).catch(()=>{})
  })
  window.fetch = (input, init) => {
    if (input instanceof Request) {
      const url = underBase(input.url)
      if (input.url !== url) input = new Request(url, input)
    } else input = underBase(input)
    const url = typeof input === 'string' ? input : input.url
    // Never promote queries for a different machine or other API variants.
    if (url === quotas && (init?.method || input.method || 'GET') === 'GET') {
      const mode = quotaSeen ? 'poll' : 'open'
      quotaSeen = true
      if (!document.hidden) {
        return fetch0(autoQuota+mode,{method:'POST',signal:init?.signal ?? input.signal}).then(quotaDisplay)
      }
    }
    const result = fetch0(input, init)
    if (window.almaWebOutputs && url.startsWith(location.origin + base + 'api/workspaces/') &&
        /\/api\/workspaces\/[^/]+\/files$/.test(new URL(url).pathname) &&
        (init?.method || input.method || 'GET')==='GET') {
      return result.then(r=>window.almaWebOutputs.tree(r,new URL(url).searchParams))
    }
    if (url.startsWith(location.origin + base + 'api/herdr/chat?')) {
      const query = new URL(url).searchParams
      // limit=1 is a background sidebar preview, including on Alma Home.
      if (query.get('limit') === '60' && (!query.has('since') || window.almaWebOutputs?.needsFocus(query.get('pane')))) {
        imagePane = query.has('machine') || query.has('computer') ? null : query.get('pane')
        imageBefore = query.get('before')
        if (!imageBefore && imagePane) route?.open(imagePane)
      }
      if (window.almaWebOutputs) return window.almaWebOutputs.chat(result,query)
    }
    if (url.startsWith(quotas)) {
      const path = url.split('?')[0]
      if (path === quotas || path === quotas + '/refresh') return result.then(quotaDisplay)
    }
    return result
  }
  // Herdr stores the agent in Alma settings but remembers the local Codex
  // account in each browser. Seed it once and respect later manual choices.
  async function selectPersonal() {
    const store = window.localStorage
    const marker = 'alma-web:personal-account-v1'
    const key = 'alma-native:ui-prefs.json'
    const launch = 'herdr.launch.codex'
    if (!store || store.getItem(marker)) return
    const read = () => JSON.parse(store.getItem(key) ?? '{}')
    const previous = read()?.[launch]?.account
    const response = await window.fetch('/api/herdr/accounts')
    if (!response.ok) return
    const {accounts} = await response.json()
    const personal = accounts.find(a => a.agent === 'codex' && a.signed_in &&
      a.dir?.endsWith('/.local/share/codex-private/homes/personal'))
    if (!personal?.id || store.getItem(marker)) return
    const prefs = read()
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return
    const saved = prefs[launch] ?? {}
    if (typeof saved !== 'object' || Array.isArray(saved)) return
    if (saved.account === previous) {
      prefs[launch] = {...saved, account:personal.id}
      store.setItem(key, JSON.stringify(prefs))
    }
    store.setItem(marker, '1')
  }
  selectPersonal().catch(() => {}) // Storage or account discovery can be unavailable.
  const screens = new Set()
  for (const key of ['WebSocket','EventSource']) {
    const Impl = window[key]
    if (Impl) window[key] = new Proxy(Impl, {
      construct(target, [url, ...args]) {
        const socket = Reflect.construct(target,[underBase(url), ...args])
        if (key === 'WebSocket' && (route || window.almaWebOutputs)) {
          const u = new URL(socket.url)
          if (u.host === location.host && u.pathname === base + 'ws/herdr' &&
              u.searchParams.get('client') === 'desktop' && !u.searchParams.has('machine')) route?.watch(socket)
          if (u.host === location.host && u.pathname === base + 'ws/herdr/chat')
            window.almaWebOutputs?.socket(socket,u)
        }
        if (key === 'WebSocket' && new URL(socket.url).pathname === base + 'ws/herdr/screen') {
          screens.add(socket)
          socket.addEventListener('close', () => screens.delete(socket), {once:true})
        }
        return socket
      }
    })
  }
  const open = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    return open.call(this, method, underBase(url), ...rest)
  }
  for (const [proto, attr] of [[HTMLImageElement.prototype,'src'],[HTMLAnchorElement.prototype,'href'],[HTMLMediaElement.prototype,'src']]) {
    const prop = Object.getOwnPropertyDescriptor(proto, attr)
    if (prop?.set) Object.defineProperty(proto, attr, {...prop, set(value) {
      const local=typeof value==='string' && value.startsWith(location.origin+'/api/')
      return prop.set.call(this, local || /^(?:\/(api|ws)\/|sandbox:\/mnt\/data\/)/.test(value) ? underBase(value) : value)
    }})
  }
  // MyGo shares one IME textarea between the terminal and text editors.
  // Only older builds lack the focus flag and need the cell-grid guess.
  const ime = t => t?.matches?.('.mygo-window > textarea[inputmode="text"]')
  const onGrid = css => {
    const px = parseFloat(css) * (window.devicePixelRatio || 1)
    return Number.isInteger(parseFloat(css)) || Math.abs(px - Math.round(px)) < 0.003
  }
  const terminal = t => ime(t) && (window.almaHerdrTerminalFocused ??
    (screens.size > 0 && onGrid(t.style.height) && onGrid(t.style.top)))
  let drag
  window.addEventListener('pointerdown', e => {
    // The drag itself can focus a terminal. Check focus on pointerup.
    drag = e.isTrusted && e.button === 0 && e.pointerType === 'mouse' &&
      e.target?.matches?.('.mygo-window > canvas') ?
      {id:e.pointerId, canvas:e.target, x:e.clientX, y:e.clientY} : null
  },true)
  window.addEventListener('pointercancel', () => { drag = null },true)
  window.addEventListener('pointerup', e => {
    const start = drag
    drag = null
    if (!start || !e.isTrusted || e.pointerId !== start.id || e.target !== start.canvas ||
        Math.hypot(e.clientX-start.x,e.clientY-start.y) < 3) return
    const t = document.activeElement
    if (!terminal(t) || t.parentNode !== start.canvas.parentNode) return
    // Ask mygo to copy its current selection. Never synthesize Cmd+C, which
    // would send SIGINT to the foreground job if the selection was empty.
    copySelection(t)
  })
  const mac = /Mac/.test(navigator.platform)
  let composing = false
  let selectionTarget = null
  function resetKeys() {
    composing = false
    selectionTarget = drag = null
  }
  window.addEventListener('compositionstart',() => { composing = true },true)
  window.addEventListener('compositionend',resetKeys,true)
  window.addEventListener('blur',resetKeys,true)
  window.addEventListener('input',() => { selectionTarget = null },true)
  window.addEventListener('mousedown',e => {
    selectionTarget = e.detail > 1 || e.shiftKey ? document.activeElement : null
  },true)
  window.addEventListener('pointermove',e => {
    if (e.buttons === 1) selectionTarget = document.activeElement
  },true)

  function consume(e) {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  function copySelection(t) {
    if (typeof DataTransfer !== 'function' || typeof ClipboardEvent !== 'function') return false
    const ev = new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData:new DataTransfer()})
    t.dispatchEvent(ev)
    return true
  }

  // Use the active pane's text queue, including for repeats. Unsupported named
  // chords can tie up pane.send_keys for three seconds and delay later input.
  const wordKeys = new Map([
    ['ArrowLeft','\x1bb'], ['ArrowRight','\x1bf'], ['Backspace','\x17'], ['Delete','\x1bd']
  ])
  const lineKeys = new Map([
    ['ArrowLeft','\x01'], ['ArrowRight','\x05'], ['Backspace','\x15'], ['Delete','\x0b']
  ])
  function terminalKey(e) {
    const key = e.key
    const letter = key.length === 1 ? key.toLowerCase() : ''
    const cmd = mac && e.metaKey
    const ctrl = e.ctrlKey
    // mygo treats Command as Ctrl, even for Ctrl+C with no selection.
    if (letter === 'c' && (cmd || (!mac && ctrl && e.shiftKey))) {
      // Even if synthetic clipboard events are unavailable, never interrupt.
      e.stopImmediatePropagation()
      if (copySelection(e.target)) e.preventDefault()
      return
    }
    // Keep browser commands out of the PTY without blocking browser defaults.
    if (cmd && /^[lrtwqxz]$/.test(letter)) return e.stopImmediatePropagation()
    if (e.shiftKey) return
    let data
    if (e.altKey || (!mac && ctrl)) data = wordKeys.get(key)
    else if (cmd) data = lineKeys.get(key)
    if (mac && ctrl && /^[a-z]$/.test(letter)) {
      // The physical Control key is otherwise ignored by the Mac web client.
      data = String.fromCharCode(letter.charCodeAt(0) - 96)
    }
    if (!data) return
    consume(e)
    e.target.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,cancelable:true,
      inputType:'insertText',data}))
  }

  // The canvas editor routes the Mac word modifier through Meta. Its textarea
  // is just an IME bridge and does not contain the message or its selection.
  const codes = {Backspace:8, Delete:46, End:35, Home:36, ArrowLeft:37, ArrowUp:38, ArrowRight:39, ArrowDown:40}
  function press(target, key, mods = {}) {
    const init = {key, code:key, keyCode:codes[key], bubbles:true, cancelable:true, ...mods}
    for (const type of ['keydown','keyup']) target.dispatchEvent(new KeyboardEvent(type, init))
  }
  // A soft wrap has two caret positions at the same text offset. From the
  // trailing side, Home lands at the start of the following visual line.
  function lineEdge(t, start, shiftKey) {
    const hit = key => press(t,key,{shiftKey})
    const top = parseFloat(t.style.top)
    hit('Home')
    if (parseFloat(t.style.top) > top) {
      hit('ArrowLeft')
      if (start) {
        hit('ArrowLeft')
        hit('Home')
      }
      return
    }
    if (!start) {
      hit('End')
      if (parseFloat(t.style.top) > top) hit('ArrowLeft')
    }
  }
  // End crosses soft wraps but stops before an explicit newline.
  function paragraph(t, start, shiftKey) {
    const hit = key => press(t,key,{shiftKey})
    const pos = () => t.style.top + '/' + t.style.left
    const from = pos()
    if (!start) {
      for (let row = 0; row < 64; row++) {
        const top = t.style.top
        hit('End')
        if (top !== t.style.top) continue
        if (row || pos() !== from) return
        hit('ArrowRight')
        if (pos() === from) return
      }
      return
    }
    lineEdge(t,true,shiftKey)
    for (let row = 0; row < 64; row++) {
      const edge = pos()
      hit('ArrowLeft')
      if (pos() === edge) return
      hit('Home')
      if (pos() === edge) {
        hit('ArrowLeft')
        hit('ArrowLeft')
        hit('Home')
      } else if (row || edge !== from) {
        hit('End')
        hit('ArrowRight')
        return
      }
    }
  }
  function move(t, e) {
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown'
    const start = e.key === 'ArrowLeft' || e.key === 'ArrowUp'
    const edge = start ? 'Home' : 'End'
    const shiftKey = e.shiftKey
    // In Alma, Home/End reach line boundaries, Meta+Home/End reach the
    // ends of the message, and Meta+Left/Right move by word.
    if (e.metaKey) {
      if (vertical) return press(t,edge,{shiftKey,metaKey:true})
      return lineEdge(t,start,shiftKey)
    }
    if (vertical) return paragraph(t,start,shiftKey)
    press(t,e.key,{shiftKey,metaKey:true})
  }
  const controlEdits = new Map([
    ['a','Home'], ['e','End'], ['b','ArrowLeft'], ['f','ArrowRight'],
    ['p','ArrowUp'], ['n','ArrowDown'], ['h','Backspace'], ['d','Delete'],
    ['k','DeleteLineEnd'], ['u','DeleteLineStart'], ['w','DeleteWord']
  ])
  function editorKey(e) {
    const t = e.target
    const selected = selectionTarget === t
    const action = e.ctrlKey ? controlEdits.get(e.key.toLowerCase()) : e.key
    const arrow = /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown)$/.test(action)
    const edge = action === 'Home' || action === 'End'
    selectionTarget = (e.metaKey && e.code === 'KeyA') ||
      (e.shiftKey && (arrow || edge || /^Page(Up|Down)$/.test(action))) ? t : null
    if (e.ctrlKey) {
      if (!action || (e.shiftKey && !arrow && !edge)) return
      consume(e)
      if (edge) return lineEdge(t,action === 'Home',e.shiftKey)
      if (arrow || action === 'Delete' || action === 'Backspace')
        return press(t,action,{shiftKey:e.shiftKey})
    } else {
      if (!e.metaKey && !e.altKey) return
      if (!arrow && (e.shiftKey || (action !== 'Backspace' && action !== 'Delete'))) return
      consume(e)
      if (arrow) return move(t,e)
    }
    const backward = action === 'Backspace' || action === 'DeleteLineStart' || action === 'DeleteWord'
    const key = backward ? 'Backspace' : 'Delete'
    if (selected) return press(t,key)
    if (e.altKey || action === 'DeleteWord') return press(t,key,{metaKey:true})
    const {left,top} = t.style
    lineEdge(t,backward,true)
    // At a line boundary never delete across an explicit newline.
    if (t.style.left !== left || t.style.top !== top) press(t,key)
  }

  // One dispatcher for the shared canvas. Let the browser, IME and Alma keep
  // all unbound shortcuts. Ignore our own synthetic events and mixed modifiers.
  window.addEventListener('keydown',e => {
    const t = e.target
    if (!e.isTrusted || e.defaultPrevented || composing || e.isComposing ||
        e.keyCode === 229 || e.getModifierState?.('AltGraph') ||
        /^(Dead|Process|Unidentified|Shift|Alt|Meta|Control|AltGraph)$/.test(e.key) ||
        !ime(t) || (document.activeElement && t !== document.activeElement) ||
        (e.ctrlKey && (e.altKey || e.metaKey)) || (e.metaKey && e.altKey)) return
    // Shift+paste can insert the canvas's previous selection. Only the
    // browser's trusted paste event carries the current system clipboard.
    if ((mac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 'v' &&
        (e.shiftKey || terminal(t))) return e.stopImmediatePropagation()
    if (terminal(t)) {
      selectionTarget = null
      return terminalKey(e)
    }
    if (mac && t.style.height && t.style.height !== '16px') editorKey(e)
  },true)
})()
