// Only loaded on the signed-in Web page. Keep notices until acknowledged
// so that a browser closed during installation still sees the last result.
(() => {
  const url = new URL('./api/alma-web/upgrade-report',location.href)
  const key = 'alma-web:upgrade-seen:' + url.pathname
  let current, dismissed, card, pending = false
  function seen() {
    try { return localStorage.getItem(key) || dismissed } catch { return dismissed }
  }
  function close() {
    card?.remove()
    card = current = null
  }
  function show(item) {
    if (!item?.id || item.id === seen()) return close()
    if (current === item.id && card?.isConnected) return
    close()
    current = item.id
    card = document.createElement('aside')
    card.setAttribute('role','status')
    card.setAttribute('lang','zh-CN')
    card.style.cssText = 'position:fixed;z-index:2147483646;top:max(16px,env(safe-area-inset-top));right:16px;width:min(370px,calc(100vw - 32px));box-sizing:border-box;padding:16px 18px;border:1px solid #8885;border-radius:14px;background:Canvas;color:CanvasText;box-shadow:0 8px 32px #0002;font:14px/1.55 system-ui,sans-serif;white-space:normal;overflow:auto;max-height:80vh;pointer-events:auto'
    const title = document.createElement('strong')
    title.style.cssText = 'display:block;font-size:16px;padding-left:10px;border-left:4px solid '+(item.warning?'#d68a23':'#189779')
    title.textContent = item.title
    const version = document.createElement('div')
    version.style.cssText = 'margin:8px 0;font-weight:550'
    version.textContent = item.version
    const details = document.createElement('div')
    details.textContent = item.detail
    const row = document.createElement('div')
    row.style.cssText = 'margin-top:14px;display:flex;align-items:center;justify-content:space-between'
    const when = document.createElement('time')
    when.style.cssText = 'font-size:12px;opacity:.75'
    when.textContent = new Date(item.id).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+' 北京时间'
    const done = document.createElement('button')
    done.type = 'button'
    done.style.cssText = 'font:inherit;color:inherit;background:transparent;border:1px solid #8887;border-radius:8px;padding:4px 12px;cursor:pointer'
    done.textContent = '知道了'
    done.onclick = () => {
      dismissed = item.id
      try { localStorage.setItem(key,item.id) } catch {}
      close()
    }
    row.append(when,done)
    card.append(title,version,details,row)
    document.body.append(card)
  }
  async function poll() {
    if (pending || document.hidden) return
    pending = true
    try {
      const res = await window.fetch(url.href,{cache:'no-store',signal:AbortSignal.timeout(5000)})
      if (res.ok) show(await res.json())
      else if (res.status === 401) close()
    } catch { /* The server may be switching releases. */ }
    finally { pending = false }
  }
  window.addEventListener('storage',e=>{ if (e.key === key && e.newValue === current) close() })
  document.addEventListener('visibilitychange',poll)
  document.addEventListener('DOMContentLoaded',poll,{once:true})
  setInterval(poll,30000)
})()
