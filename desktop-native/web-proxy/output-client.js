// Web-only adaptation. Keep Alma's native Outputs and chat canvas.
function outputClient(links) {
  const base=new URL('./api/alma-web/output',location.href)
  const read=window.fetch?.bind(window)
  const panes=new Map()
  let active, installed=false
  function state(pane) {
    if (!panes.has(pane)) {
      if (panes.size>=8) panes.delete(panes.keys().next().value)
      panes.set(pane,{pane,files:new Map(),pending:new Map(),requested:0,applied:0})
    }
    return panes.get(pane)
  }
  function endpoint(pane,file,before,preview) {
    const u=new URL(base)
    u.searchParams.set('pane',pane)
    if (file) u.searchParams.set('path',file)
    else u.searchParams.set('index','1')
    if (before) u.searchParams.set('before',before)
    if (preview) u.searchParams.set('preview','1')
    return u.href.replaceAll('(','%28').replaceAll(')','%29')
  }
  function urls(pane,entry,before) {
    return {...entry,download:endpoint(pane,entry.file,before,false),preview:endpoint(pane,entry.file,before,true)}
  }
  // Go's browser runtime has no local filesystem. Make just the confirmed
  // files of this pane visible to os.Stat. Reads are lazy and read-only.
  function install(fs) {
    if (installed || !fs || fs.constants?.O_WRONLY!==-1) return
    const descriptors=new Map()
    let next=100000
    function wrap(name,fn) {
      const orig=fs[name]
      fs[name]=function(key,...args) {
        const row=typeof key==='number'?descriptors.get(key):active?.files.get(key)
        return row?fn(row,key,...args):orig.call(this,key,...args)
      }
    }
    function stat({size,mtime},_,cb) {
      cb(null,{dev:1,ino:1,mode:0o100444,nlink:1,uid:0,gid:0,rdev:0,size,
        blksize:4096,blocks:Math.ceil(size/512),atimeMs:mtime,mtimeMs:mtime,ctimeMs:mtime,isDirectory:()=>false})
    }
    for (const name of ['stat','lstat','fstat']) wrap(name,stat)
    wrap('open',(row,_,flags,mode,cb)=>{
      const fail=()=>cb(Object.assign(Error('File unavailable'),{code:'ENOENT'}))
      if (flags!==0 || (!row.picture && !row.readable) || row.size>32*1024*1024) return fail()
      const owner=active, files=owner.files
      read(row.preview,{signal:AbortSignal.timeout(15000)}).then(r=>{
        // A gateway may gzip or stream the response. Check the decoded length below.
        if (!r.ok || r.redirected) throw Error()
        return r.arrayBuffer()
      }).then(data=>{
        if (data.byteLength!==row.size || active!==owner || owner.files!==files) return fail()
        const fd=++next
        descriptors.set(fd,{...row,bytes:new Uint8Array(data),pos:0})
        cb(null,fd)
      },fail)
    })
    wrap('read',(h,_,buf,off,len,position,cb)=>{
      const pos=position??h.pos
      const bytes=h.bytes.subarray(pos,pos+len)
      buf.set(bytes,off)
      if (position==null) h.pos+=bytes.length
      cb(null,bytes.length)
    })
    wrap('close',(_,fd,cb)=>{descriptors.delete(fd);cb(null)})
    installed=true
  }
  const shared=raw=>links.shared(raw,base)
  function lookup(raw) { return links.resolve(raw) || shared(raw) }
  async function confirm(s,files,pane,before,refs,linked) {
    try {
      const r=await read(endpoint(pane,null,before),{signal:AbortSignal.timeout(3500),redirect:'error'})
      if (!r.ok) return
      const rows=await r.json()
      if (!Array.isArray(rows) || s.files!==files) return
      for (const {file,size,mtime,widget} of rows) {
        const entry=refs.get(file)
        if (!entry || (linked && s.files.has(file) && !s.files.get(file).linked)) continue
        s.files.set(file,{...urls(pane,entry,before),size,mtime,widget,linked})
      }
      while (s.files.size>350) s.files.delete(s.files.keys().next().value)
      install(window.fs)
    } catch { /* File discovery must never prevent a chat from loading. */ }
  }
  async function index(s,items,before) {
    if (!read || !items?.length) return
    const refs=links.references(items), groups=new Map(), checks=[]
    if (refs.size) checks.push(confirm(s,s.files,s.pane,before,refs,false))
    for (const item of items) {
      if (item?.kind!=='assistant') continue
      links.replace(item.text,(entry,label,img,original)=>{
        const key=endpoint(entry.source,null,entry.cursor)
        if (!groups.has(key) && groups.size<4) groups.set(key,new Map())
        groups.get(key)?.set(entry.file,entry)
        return original
      },shared)
    }
    for (const group of groups.values()) {
      const {source,cursor}=group.values().next().value
      checks.push(confirm(s,s.files,source,cursor,group,true))
    }
    await Promise.all(checks)
  }
  function fileLink(file) {
    return file.split('/').map(part=>encodeURIComponent(part).replaceAll('(','%28').replaceAll(')','%29')).join('/')
  }
  // Verified text links go back through Herdr so Markdown opens in Files.
  // Live messages can precede the index response. Keep their signed-in URL.
  function documentLinks(row,title,verified,card='') {
    const target=verified && row.readable ? 'file://'+fileLink(row.file) : row.preview
    return '['+title+']('+target+')  [↓ '+row.ext+']('+row.download+')'+card
  }
  function consume(s,items,before,history=false) {
    if (!Array.isArray(items)) return false
    let changed=false
    const pending=history ? new Map() : s.pending
    for (const item of items) {
      if (item?.kind==='user') pending.clear()
      if (item?.kind==='tool') {
        for (const entry of links.sent(item.tool)) {
          pending.set(entry.file,urls(s.pane,entry,before))
          if (entry.widget) {
            // The Web build has no desktop WebView. Use the native file
            // card in its place and give the reply an explicit preview URL.
            item.tool.result=item.tool.result.replace('✅ Sent '+entry.file+' to the user: their Alma chat draws it as a live widget.',
              '✅ Sent '+entry.file+' to the user: it shows in their Alma chat as a file they can open.')
            changed=true
          }
        }
      }
      if (item?.kind!=='assistant' || typeof item.text!=='string') continue
      const pictures=[], native=new Set()
      item.text=links.replace(item.text,(entry,label,embed,original)=>{
        const {file,name,picture,readable,ext}=entry
        const row=s.files.get(file)
        // The Go collector ignores HTTP destinations. An empty-label local
        // link beside the verified target restores the native card without
        // adding a second label or changing a trailing Markdown fence.
        let card=''
        const verified=entry.source ? row?.download===endpoint(entry.source,file,entry.cursor) : row && !row.linked
        if (verified && !native.has(file) && !pending.has(file)) {
          const path=fileLink(file)
          // Herdr also scans bare image paths and would draw a second copy.
          card='[]('+(picture?'file://':'')+path+')'
          native.add(file)
          changed=true
        }
        if (card && picture && embed) card='\n\n'+card
        if (entry.source) {
          if (verified && (readable || entry.html) && !/^(?:↓|下载|download\b)/i.test(label)) {
            changed=true
            return documentLinks(row,label || name.replace(/[\[\]]/g,'_'),true,card)
          }
          return original+card
        }
        if (!pending.get(file)?.widget) pending.delete(file)
        if (!verified && embed && picture && file.startsWith('/mnt/data/')) return original
        const link=urls(s.pane,entry,before)
        const {preview,download}=link
        changed=true
        const escaped=name.replace(/[\[\]]/g,'_')
        const caption=label && label!==name ? label+' · ' : ''
        if (picture) {
          const image='!['+escaped+']('+preview+')'
          if (embed) return image+card
          if (pictures.length<4) pictures.push(image)
          return '[查看原图 · '+escaped+']('+preview+')'+card
        }
        if (readable || entry.html) return documentLinks(link,caption+escaped,verified,card)
        return '[↓ '+ext+' · '+caption+escaped+']('+download+')'+card
      },lookup)
      for (const r of pending.values()) {
        const name=r.name.replace(/[\[\]]/g,'_')
        if (r.widget) item.text+='\n\n[打开交互预览 · '+name+']('+r.preview+')  [下载 HTML]('+r.download+')'
        else if (r.readable || r.html) {
          const row=s.files.get(r.file)
          item.text+='\n\n'+documentLinks(r,'Alma · '+name,row && !row.linked)
        } else if (!r.picture || !s.files.has(r.file)) {
          item.text+='\n\n[Alma · '+name+']('+(r.picture?r.preview:r.download)+')'
          if (r.picture && pictures.length<4) pictures.push('!['+name+']('+r.preview+')')
        }
        changed=true
      }
      pending.clear()
      if (pictures.length) item.text+='\n\n'+pictures.join('\n\n')
    }
    while (pending.size>96) pending.delete(pending.keys().next().value)
    return changed
  }
  const local=q=>/^hc:t[0-9a-z]+$/.test(q.get('pane')) && !q.has('machine') && !q.has('computer')
  // ChatStore retains live Codex settings. Only a full load of a long
  // rollout can need the local thread index before its first settings frame.
  async function restoreCodexModel(data,pane) {
    const {settings,file,session_id:id}=data
    if (!read || (settings!=null && (typeof settings!=='object' || Array.isArray(settings))) || settings?.model || settings?.effort || !id || !(data.page?.end>2*1024*1024) ||
        typeof file!=='string' || !file.includes('/rollout-') || !file.endsWith('-'+id+'.jsonl')) return false
    try {
      const url=new URL('codex-model',base)
      url.searchParams.set('pane',pane)
      url.searchParams.set('session',id)
      const r=await read(url.href,{signal:AbortSignal.timeout(1500),redirect:'error'})
      if (!r.ok) return false
      const pair=await r.json()
      if (!pair?.model) return false
      data.settings={...settings,model:pair.model,effort:pair.effort}
      return true
    } catch { return false }
  }
  function resetSession(s) {
    s.pending.clear()
    s.files=new Map()
    s.history=null
    s.loading=null
    s.socket=null
    s.session=null
  }
  async function chat(response,q) {
    if (q.get('limit')!=='60') return response
    const s=local(q)?state(q.get('pane')):null
    const older=q.has('before')
    const request=s && !older ? ++s.requested : 0
    const previous=s?.files
    if (!older) active=s
    response=await response
    if (!s || !response.ok) return response
    try {
      const data=await response.clone().json()
      // Only a current latest-page response can switch sessions. A history
      // page can arrive after its pane has been reused by a different chat.
      const changed=s.session && data.session_id && s.session!==data.session_id
      if (older) {
        if (s.files!==previous || changed) return response
      } else {
        if (request<s.applied) return response
        s.applied=request
        if (changed) {
          // In-flight previews and index reads keep the old map's identity.
          resetSession(s)
        }
        if (data.session_id) s.session=data.session_id
      }
      const items=data.page?.items,before=data.page?.end || q.get('before')
      if (items?.length) {
        const files=s.files
        s.loading=index(s,items,before)
        await s.loading
        if (s.files!==files) return response
      }
      const files=s.files
      const restored=!older && !q.has('since') && await restoreCodexModel(data,s.pane)
      if (s.files!==files || (!older && request<s.applied)) return response
      if (consume(s,items,before,older) || restored) return Response.json(data,{headers:{'Cache-Control':'no-store'}})
    } catch { /* Preserve upstream responses on protocol changes. */ }
    return response
  }
  function socket(ws,url) {
    if (!local(url.searchParams)) return
    const pane=url.searchParams.get('pane')
    const s=state(pane)
    s.socket=ws
    ws.addEventListener('message',e=>{
      if (s.socket!==ws || typeof e.data!=='string') return
      try {
        const data=JSON.parse(e.data)
        if (data.type==='session_changed') {
          // The server closes this stream. Fence off its late frames and
          // any pages started before the replacement chat is loaded.
          resetSession(s)
          s.applied=++s.requested
          return
        }
        const items=data.page?.items || data.items || (data.item?[data.item]:null)
        if (!items) return
        const before=data.page?.end || data.end
        if (s.session && data.session_id && s.session!==data.session_id) return
        index(s,items,before).catch(()=>{})
        if (consume(s,items,before)) Object.defineProperty(e,'data',{value:JSON.stringify(data)})
      } catch { /* Ignore unsupported frames. */ }
    })
  }
  function fileURL(q,download) {
    if (q.has('machine') || q.has('computer') || (q.has('pane') && q.get('pane')!==active?.pane)) return
    const entry=active?.files.get(q.get('path'))
    if (entry) return download?entry.download:entry.picture?entry.preview:undefined
  }
  // Large workspaces hit the server's breadth-first tree limit. A returned
  // directory may have no children even though this chat has verified files.
  async function tree(response,q) {
    const s=active
    if (!s || !response.ok || q.has('depth') || q.has('maxDepth') || q.has('machine') || q.has('computer')) return response
    try {
      await s.loading
      if (active!==s || !s.files.size) return response
      const data=await response.clone().json()
      if (!data.truncated || !Array.isArray(data.files) || !data.workspacePath || active!==s) return response
      const dir=data.workspacePath.replace(/\/+$/,'')+'/'
      let changed=false
      for (const {file,size,mtime,linked} of s.files.values()) {
        if (linked || !file.startsWith(dir)) continue
        const parts=file.slice(dir.length).split('/')
        if (!['outputs','reports','artifacts'].includes(parts[0])) continue
        let children=data.files,path=''
        for (let i=0;i<parts.length;i++) {
          const name=parts[i]
          path+=(i?'/':'')+name
          const last=i===parts.length-1
          let node=children.find(x=>x.name===name)
          if (!node) {
            node=last?{name,path,type:'file',size,modifiedAt:new Date(mtime).toISOString()}:{name,path,type:'directory',children:[]}
            children.push(node)
            changed=true
          }
          if (last || node.type!=='directory' || !Array.isArray(node.children)) break
          children=node.children
        }
      }
      if (changed) return Response.json(data,{headers:{'Cache-Control':'no-store'}})
    } catch { /* Never prevent the native Explorer from loading. */ }
    return response
  }
  // The dock's "Open in Browser" points to the desktop loopback server.
  // In the WASM build that address is a placeholder, not the user's machine.
  if (window.open) {
    const open=window.open.bind(window)
    window.open=(url,...args)=>{
      const match=typeof url==='string' && /^http:\/\/127\.0\.0\.1:1\/[a-f0-9]{32}\/d\/[a-f0-9]{16}\/([^/?#]+\.html?)$/i.exec(url)
      if (match && active) {
        const rows=[...active.files.values()].filter(f=>f.widget && encodeURIComponent(f.name)===match[1])
        if (rows.length===1) return open(rows[0].preview,'_blank','noopener,noreferrer')
      }
      return open(url,...args)
    }
  }
  // The native Outputs tab asks on demand. Only metadata crosses the bridge,
  // and a recycled pane must never receive its previous session's history.
  let revision=0
  async function loadHistory(s,request) {
    const session=s.session, rows=new Map()
    let cursor=0
    do {
      const u=new URL(base)
      u.searchParams.set('pane',s.pane)
      u.searchParams.set('history','1')
      u.searchParams.set('session',session)
      if (cursor) u.searchParams.set('before',cursor)
      const res=await read(u.href,{redirect:'error',signal:AbortSignal.timeout(15000)})
      if (!res.ok) throw Error('History unavailable')
      const page=await res.json()
      if (s.history!==request || s.session!==session) return
      if (page.session!==session || !Array.isArray(page.rows)) throw Error('Session changed')
      for (const row of page.rows) {
        const entry=links.resolve(encodeURI(row.file),true)
        if (!entry || entry.file!==row.file || rows.has(row.file)) continue
        if (!/^hc:t[0-9a-z]+$/.test(row.source) || !/^\d{1,16}$/.test(row.before)) continue
        rows.set(row.file,{...urls(row.source,entry,row.before),size:row.size,
          mtime:row.mtime,widget:!!row.widget,linked:!!row.linked})
        if (rows.size>=350) break
      }
      if (cursor && page.next>=cursor) throw Error('History cursor stalled')
      cursor=page.next
    } while (Number.isSafeInteger(cursor) && cursor>0 && rows.size<350)
    install(window.fs)
    for (const [file,entry] of rows) {
      if (!s.files.has(file)) s.files.set(file,entry)
    }
    request.revision=++revision
    request.json=JSON.stringify({revision,rows:[...rows.values()].map(({file,mtime})=>({file,mtime}))})
  }
  function history(pane,known) {
    const s=panes.get(pane)
    if (!read || !s?.session || active!==s) return ''
    if (!s.history || (s.history.retry && Date.now()>=s.history.retry)) {
      const request=s.history={}
      loadHistory(s,request).catch(()=>{request.retry=Date.now()+15000})
    }
    if (s.history.retry) return 'retry'
    if (!s.history.revision) return 'loading'
    return s.history.revision===known?'same':s.history.json
  }
  function openHTML(path) {
    const row=active?.files.get(path)
    if (!row?.html || !window.open) return false
    const tab=window.open('about:blank','_blank')
    if (!tab) return false
    tab.opener=null
    tab.location.replace(row.preview)
    return true
  }
  // A normal workspace card need not have an Outputs entry. Only use its
  // existing download endpoint, and never insert the file into the tab DOM.
  function openDownload(href,name) {
    const u=new URL(href,location.href)
    if (!window.open || u.origin!==base.origin || u.username || u.password || !/\.html?$/i.test(name) ||
        u.searchParams.get('download')!=='1' ||
        !/^\/api\/(?:files-abs-binary|workspaces\/[^/]+\/files-binary\/.+)$/.test(u.pathname)) return false
    const tab=window.open('about:blank','_blank')
    if (!tab) return false
    tab.opener=null
    const doc=tab.document
    doc.title=name
    // Apply the same restrictions as the gateway's widget preview.
    const policy=doc.createElement('meta')
    policy.httpEquiv='Content-Security-Policy'
    policy.content="default-src 'none'; frame-src 'self' about:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'"
    doc.head.append(policy)
    const frame=doc.createElement('iframe')
    frame.title=name
    frame.setAttribute('sandbox','allow-scripts')
    frame.referrerPolicy='no-referrer'
    frame.style.cssText='position:fixed;inset:0;width:100%;height:100%;border:0'
    const limit=1024*1024
    window.fetch(u.href,{redirect:'error',signal:AbortSignal.timeout(15000)}).then(async res=>{
      if (!res.ok || !res.body || Number(res.headers.get('content-length'))>limit) {
        await res.body?.cancel()
        throw Error()
      }
      const reader=res.body.getReader(), decoder=new TextDecoder()
      let html='',size=0
      for (;;) {
        const {done,value}=await reader.read()
        if (done) break
        size+=value.length
        if (size>limit) { await reader.cancel(); throw Error() }
        html+=decoder.decode(value,{stream:true})
      }
      if (tab.closed || tab.document!==doc) return
      frame.srcdoc=html+decoder.decode()
      doc.body.append(frame)
    }).catch(()=>{
      if (tab.closed || tab.document!==doc) return
      tab.close()
      const link=document.createElement('a')
      link.download=name
      link.href=u.href
      link.click()
    })
    return true
  }
  return {chat,socket,fileURL,tree,openHTML,openDownload,history,needsFocus:pane=>active?.pane!==pane}
}
