'use strict'
const fs = require('node:fs/promises')
const {O_RDONLY,O_NOFOLLOW,O_NONBLOCK}=require('node:fs').constants
const path = require('node:path')
const {readPage,readTranscript,pictureType}=require('./chat-images.cjs')
const links=require('./output-links.cjs')()

async function workspace(pane) {
  const r=await fetch('http://127.0.0.1:23001/api/herdr/workspaces',
    {redirect:'error',signal:AbortSignal.timeout(5000)})
  if (!r.ok) return
  return (await r.json()).workspaces.find(w=>w.chats.some(c=>c.pane_id===pane))?.folder
}
function contains(items,file) {
  return Array.isArray(items) && links.references(items).has(file)
}
function local(query) {
  const before=query.get('before')
  return !query.has('computer') && !query.has('machine') &&
    /^hc:t[0-9a-z]+$/.test(query.get('pane')) && (!before || /^\d{1,16}$/.test(before))
}
async function openFile(query, page=readPage, folder=workspace, open=fs.open) {
  const pane=query.get('pane'), file=query.get('path')
  if (!local(query) || !file || links.resolve(encodeURI(file),true)?.file!==file) return
  const entry=links.references(await page(pane,query.get('before'))).get(file)
  if (entry) return checked(entry,pane,query.get('preview')==='1',folder,open)
}
async function checked(entry,pane,preview,folder,open) {
  const {file}=entry
  if (!file.startsWith('/mnt/data/') && !file.startsWith('/tmp/')) {
    const cwd=await folder(pane)
    if (!cwd || !file.startsWith(path.resolve(cwd)+'/') ||
        !(/^(?:outputs|reports|artifacts)\//.test(path.relative(cwd,file)) || /^README\.md$/i.test(entry.name))) return
  }
  const handle=await open(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK)
  try {
    const stat=await handle.stat()
    if (!stat.isFile() || stat.nlink!==1 || stat.size>512*1024*1024 ||
        await fs.realpath('/proc/self/fd/'+handle.fd)!==file) {
      await handle.close()
      return
    }
    let type='application/octet-stream'
    if (entry.picture) {
      const buf=Buffer.alloc(12)
      await handle.read(buf,0,12,0)
      type=pictureType(buf,path.extname(file).toLowerCase())
      if (!type || stat.size>32*1024*1024) { await handle.close();return }
    } else if (preview && entry.readable) type='text/plain; charset=utf-8'
    const disposition=preview && (entry.picture || entry.readable) ? 'inline' : 'attachment'
    return {handle,size:stat.size,mtime:stat.mtimeMs,widget:preview && entry.html && stat.size<=1024*1024,headers:{'Content-Type':type,
      'Content-Disposition':disposition+"; filename*=UTF-8''"+encodeURIComponent(entry.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)),
      'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store',
      'Content-Security-Policy':"default-src 'none'; sandbox", 'Content-Length':stat.size}}
  } catch(e) { await handle.close();throw e }
}
// Provide file metadata for the local WASM view without exposing a
// filesystem listing. All actual reads repeat the transcript and file checks.
async function metadata(q) {
  if (!local(q)) return []
  const pane=q.get('pane')
  const entries=[...links.references(await readPage(pane,q.get('before'))).values()].slice(-96)
  let cwd
  const folder=()=>cwd ??= workspace(pane)
  const rows=[]
  for (let i=0; i<entries.length; i+=8) {
    await Promise.all(entries.slice(i,i+8).map(async entry=>{
      const item=await checked(entry,pane,false,folder,fs.open).catch(()=>null)
      if (!item) return
      await item.handle.close()
      rows.push({file:entry.file,size:item.size,mtime:item.mtime,widget:!!entry.widget})
    }))
  }
  return rows
}
async function widgetPreview(res,item,send) {
  try {
    if (!item.size || item.size>1024*1024) return send(res,413,'此预览仅支持 1 MiB 以内的组件。')
    const bytes=Buffer.alloc(item.size)
    for (let pos=0;pos<bytes.length;) {
      const {bytesRead}=await item.handle.read(bytes,pos,bytes.length-pos,pos)
      if (!bytesRead) return send(res,404,'文件已改变，请刷新后重试。')
      pos+=bytesRead
    }
    // Keep active content in an opaque-origin frame with no privileges to
    // read the parent, navigate the tab, submit forms or load network assets.
    const doc=bytes.toString('utf8').replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')
    send(res,200,'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Alma · Widget</title>'+
      '<style>body{margin:0}iframe{border:0;display:block;width:100%;height:100dvh}</style>'+
      '<iframe title="Widget" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="'+doc+'"></iframe>',
      {'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','Referrer-Policy':'no-referrer',
       'Content-Security-Policy':"default-src 'none'; frame-src 'self' about:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"})
  } finally {await item.handle.close()}
}
// Page backwards independently of the chat viewport. Preserve the source
// cursor for every file so opening it repeats the same authorization checks.
async function history(q,base,read=readTranscript,inspect=checked) {
  const pane=q.get('pane'), session=q.get('session')
  if (!local(q) || !session || session.length>256) return
  const endpoint=new URL('./api/alma-web/output',base)
  const folders=new Map(), rows=[], seen=new Set(), linked=new Map()
  let before=Number(q.get('before') || 0)
  const folder=id=>{
    if (!folders.has(id)) folders.set(id,workspace(id))
    return folders.get(id)
  }
  async function add(entry,source,cursor,shared) {
    if (seen.has(entry.file) || rows.length>=350) return
    const item=await inspect(entry,source,false,folder,fs.open).catch(()=>null)
    if (!item) return
    await item.handle.close()
    seen.add(entry.file)
    rows.push({file:entry.file,source,before:cursor,linked:shared,
      size:item.size,mtime:item.mtime,widget:!!entry.widget})
  }
  for (let i=0;i<6;i++) {
    const data=await read(pane,before||null)
    if (data?.session_id!==session || !Array.isArray(data.page?.items)) return
    const {start,end,items}=data.page
    if (!Number.isSafeInteger(start) || start<0 || !Number.isSafeInteger(end) ||
        start>end || (before && (start>=before || end>before))) return
    for (const entry of [...links.references(items).values()].reverse().slice(0,350)) {
      await add(entry,pane,end,false)
    }
    for (const item of items) {
      if (item?.kind!=='assistant') continue
      links.replace(item.text,(entry,label,image,original)=>{
        const key=entry.source+'@'+(entry.cursor||'')
        if (!linked.has(key) && linked.size<8) linked.set(key,{...entry,files:new Set()})
        linked.get(key)?.files.add(entry.file)
        return original
      },raw=>links.shared(raw,endpoint))
    }
    before=start
    if (!before || rows.length>=350) break
  }
  for (const {source,cursor,files} of linked.values()) {
    const data=await read(source,cursor).catch(()=>null)
    if (!Array.isArray(data?.page?.items)) continue
    const refs=links.references(data.page.items)
    for (const file of files) {
      if (refs.has(file)) await add(refs.get(file),source,cursor||data.page.end,true)
    }
  }
  return {session,rows,next:before}
}
async function serveOutput(req,res,send,base) {
  const q=new URL(req.url,'http://localhost').searchParams
  if (q.get('history')==='1') {
    const page=await history(q,base).catch(()=>null)
    if (!page) return send(res,409,'Output history unavailable')
    return send(res,200,JSON.stringify(page),{'Content-Type':'application/json','Cache-Control':'private, no-store'})
  }
  if (q.get('index')==='1') {
    const rows=await metadata(q).catch(()=>[])
    return send(res,200,JSON.stringify(rows),{'Content-Type':'application/json','Cache-Control':'private, no-store'})
  }
  const item=await openFile(q).catch(()=>null)
  if (!item) return send(res,404,'文件已移动、无法验证会话引用或暂不支持此类型。请刷新原会话。')
  if (res.destroyed) { await item.handle.close();return }
  if (item.widget) return widgetPreview(res,item,send)
  res.writeHead(200,item.headers)
  if (!item.size) { await item.handle.close();res.end();return }
  const stream=item.handle.createReadStream({start:0,end:item.size-1})
  res.once('close',()=>stream.destroy())
  stream.on('error',()=>res.destroy()).pipe(res)
}
module.exports={openFile,serveOutput,contains,history}
