#!/usr/local/bin/node
'use strict'
const fs = require('node:fs'), http = require('node:http')
const {ttlSeconds, openSessions} = require('./sessions.cjs')
const {cachedImage,linkedImage} = require('./chat-images.cjs')
const {serveOutput} = require('./output-files.cjs')
const outputLinks = require('./output-links.cjs')
const {codexModels,codexSessionModel} = require('./codex-models.cjs')
const {pickerPage} = require('./workspace-picker.cjs')
const {quotaMode,quotaService} = require('./quota-refresh.cjs')
const getQuota = quotaService()
const build = require('./web-build.cjs').webBuild(__dirname+'/dist/web')
const compat = require('./compat.cjs')
process.umask(0o077)
const proxy = require(require.resolve('http-proxy',{paths:[__dirname,'/usr/lib/code-server']})).createProxyServer({
  target: 'http://127.0.0.1:23001', changeOrigin: true, ws: true
})
const localConfig=__dirname+'/routes.local.json'
const options=fs.existsSync(localConfig)?JSON.parse(fs.readFileSync(localConfig,'utf8')):{}
const base = new URL(fs.readFileSync(__dirname + '/url','utf8').trim())
const script = name=>fs.readFileSync(__dirname+'/'+name,'utf8')
const shim = ['window.almaWebOutputs=('+script('output-client.js')+')(('+outputLinks+')())',
  script('subpath.js'),script('upgrade-notice.js')].join('\n;\n')
const password = require('./password.cjs').loadPassword()
if (base.protocol !== 'https:') throw Error('Invalid web config')
const cookie = '__Secure-alma_dev_23002'
const sessions = openSessions(require('node:os').homedir()+'/.local/share/alma-web/sessions.sqlite',password.sessionVersion)
const valid = req => (req.headers.cookie || '').split(';').some(entry => {
  const [key, id] = entry.trim().split('=')
  if (key !== cookie) return false
  try { return sessions.valid(id) }
  catch { return false }
})
const login = `<!doctype html><html lang="zh"><meta charset="utf-8"><title>Alma 登录</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:16px system-ui;color:#212924;background:#f7f8f5;display:grid;place-items:center;min-height:95vh}form{max-width:21em;padding:2em}input,button{display:block;width:100%;padding:.75em;border:1px solid #bbb;box-sizing:border-box;border-radius:.5em;margin:1em 0;font:inherit}button{background:#21544b;color:white;cursor:pointer}code{white-space:nowrap}</style>
<form method="POST" action="./login"><h1>Alma</h1><label>开发机访问密码<input required type="password" autocomplete="current-password" name="password" autofocus></label><button>登录</button>${password.custom ? '请输入自定义的 Alma Web 密码。' : '在开发机终端运行 <code>alma-web password</code> 查看密码。'}</form></html>`
function send(res, status, body='', headers={}) {
  res.writeHead(status,{'Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8',...headers})
  res.end(body)
}
function allowed(req) {
  return req.headers.origin === base.origin ||
    (!req.headers.origin && ['GET','HEAD'].includes(req.method) && req.headers.upgrade === undefined)
}
function prepare(req) {
  // Never forward the platform's cookies, credentials or forwarded identity to Alma.
  for (const key of Object.keys(req.headers)) {
    if (/^(cookie|authorization|proxy-authorization|origin|referer|forwarded|x-forwarded-.*|x-real-ip)$/i.test(key)) delete req.headers[key]
  }
  req.headers.host = '127.0.0.1:23001'
  req.headers.origin = 'http://127.0.0.1:23001'
}
// Keep upstream catalogues and per-account defaults intact.
function addLocalModels(info,agent) {
  if(agent==='codex') {
    if(info.models.length) return
    const cache=JSON.parse(fs.readFileSync(require('node:os').homedir()+'/.local/share/codex-private/homes/personal/models_cache.json','utf8'))
    info.models=codexModels(cache)
    return
  }
  const cfg=JSON.parse(fs.readFileSync(require('node:os').homedir()+'/.gemini/antigravity-cli/magpie-settings.json','utf8'))
  const known=new Set(info.models.map(m=>m.id))
  for(const id of Object.keys(cfg.customModelsConfig.customModels)) {
    if(!/^magpie\/[a-zA-Z0-9_.:/-]+$/.test(id) || known.has(id)) continue
    if(id.includes(':') && id!==cfg.model) continue
    info.models.push({id,label:'Magpie · '+id.slice(7)})
  }
  // A stale Magpie selection in agy's global file must not change the native default.
  if(info.current?.model?.startsWith('magpie/')) delete info.current.model
}
function agentModels(req,res,agent) {
  http.get('http://127.0.0.1:23001'+req.url, up => {
    let body=''
    up.setEncoding('utf8')
    up.on('data', chunk => {body+=chunk})
    up.on('error',()=>res.destroy())
    up.on('end',()=>{
      if(up.statusCode===200) {
        try {
          const info=JSON.parse(body)
          // Local Antigravity only. An explicit Ask selection still reaches Alma unchanged.
          if (agent === 'agy' && options.defaultAgyBypass===true) info.defaultPermissionMode = 'bypass'
          try { addLocalModels(info,agent) } catch { /* Local model caches are optional. */ }
          body=JSON.stringify(info)
        } catch { /* Fall back to the upstream response if a local cache is unavailable. */ }
      }
      send(res,up.statusCode,body,{'Content-Type':'application/json'})
    })
  }).on('error',()=>send(res,503))
}
let retries = 0, pending = 0
setInterval(() => {retries=0}, 60000).unref()
const server = http.createServer((req,res) => {
  res.setHeader('X-Frame-Options','DENY')
  res.setHeader('Referrer-Policy','strict-origin')
  res.setHeader('X-Content-Type-Options','nosniff')
  if(!allowed(req)) return send(res,403)
  if(req.url === '/login' && req.method === 'POST') {
    if(retries >= 15) return send(res,429,'请稍后再试')
    let body = ''
    req.setEncoding('utf8')
    req.on('data',chunk => {body+=chunk; if(body.length>1024) req.destroy()})
    req.on('end',async () => {
      if (retries >= 15 || pending >= 2) return send(res,429,'请稍后再试')
      const value = Buffer.from(new URLSearchParams(body).get('password')||'')
      let accepted
      pending++
      try { accepted = await password.check(value) }
      catch { return send(res,503,'登录服务暂不可用') }
      finally { pending-- }
      if(!accepted) {
        retries++
        return send(res,401,'密码有误，请返回重试')
      }
      let id
      try { id = sessions.issue() }
      catch { return send(res,503,'登录服务暂不可用') }
      send(res,303,'',{'Location':'./','Set-Cookie':cookie+'='+id+'; Path='+base.pathname+'; HttpOnly; Secure; SameSite=Strict; Max-Age='+ttlSeconds})
    })
    return
  }
  const home = req.method==='GET' && req.url.split('?')[0]==='/'
  const html = {'Content-Type':'text/html; charset=utf-8'}
  if(!valid(req)) return home ? send(res,200,login,{...html,'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"}) : send(res,401,'请刷新页面并登录')
  if (build) {
    if (home) return send(res,200,build.html.replace('<head>',()=>'<head><script>'+shim+'</script>'),html)
    if (build.serve(req,res)) return
  }
  if (req.method === 'GET' && req.url === '/api/alma-web/upgrade-report') {
    return send(res,200,JSON.stringify(compat.latestReport()),{'Content-Type':'application/json; charset=utf-8'})
  }
  const mode = quotaMode(req.method,req.url)
  if (mode) {
    req.resume()
    getQuota(mode).then(reply=>{
      if (!reply) return send(res,204)
      const headers = {'Content-Type':'application/json; charset=utf-8'}
      if (reply.refreshed) headers['X-Alma-Quota-At'] = String(reply.refreshed)
      if (reply.stale) headers['X-Alma-Quota-Stale'] = '1'
      send(res,200,JSON.stringify(reply.data),headers)
    },error=>send(res,error.status || 503,'暂时无法读取额度'))
    return
  }
  prepare(req)
  if (req.method==='GET' && req.url.startsWith('/api/alma-web/codex-model?')) {
    const query=new URLSearchParams(req.url.slice(req.url.indexOf('?')+1))
    codexSessionModel(query).then(model=>send(res,200,JSON.stringify(model||{}),{'Content-Type':'application/json'}))
    return
  }
  if (req.method==='GET' && req.url.startsWith('/api/alma-web/output?')) {
    serveOutput(req,res,send,base).catch(()=>res.destroy())
    return
  }
  if (req.method === 'GET' && req.url.startsWith('/api/herdr/file?')) {
    const q = new URLSearchParams(req.url.slice(req.url.indexOf('?')+1))
    const file = q.get('path')
    if (file?.startsWith('/mnt/data/') && !q.has('machine') && !q.has('computer')) {
      cachedImage(file).catch(()=>null).then(async url=>{
        if (url) {
          req.url = url
          return proxy.web(req,res)
        }
        const image = await linkedImage(file,q.get('pane'),q.get('before')).catch(()=>null)
        if (!image) return send(res,404,'图片未保存在 Alma 中')
        send(res,200,image.data,{'Content-Type':image.type,'X-Content-Type-Options':'nosniff',
          'Content-Security-Policy':"default-src 'none'; sandbox"})
      })
      return
    }
  }
  if(req.method==='GET' && req.url.startsWith('/api/herdr/models?')) {
    const q=new URLSearchParams(req.url.split('?')[1])
    const agent=q.get('agent')
    if(['agy','codex'].includes(agent) && !q.has('computer') && !q.has('machine')) return agentModels(req,res,agent)
  }
  if(home) {
    // Read the active package's index on every visit so updates can change asset hashes.
    http.get('http://127.0.0.1:23001/', up => {
      let buf=''
      up.setEncoding('utf8')
      up.on('data',chunk=>{buf+=chunk})
      up.on('end',()=>{
        if(up.statusCode!==200 || !buf.includes('<head>')) return send(res,503,'Alma 正在切换版本，请稍后刷新')
        send(res,200,pickerPage(buf,compat.lookup).replace('<head>',()=>'<head><script>'+shim+'</script>'),html)
      })
      up.on('error',()=>res.destroy())
    }).on('error',()=>send(res,503,'Alma 正在启动，请稍后刷新'))
    return
  }
  proxy.web(req,res)
})
server.on('upgrade',(req,socket,head)=>{
  if(req.headers.origin!==base.origin || !valid(req)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
  prepare(req)
  proxy.ws(req,socket,head)
})
proxy.on('proxyRes',up=>{
  delete up.headers['set-cookie']
  delete up.headers['access-control-allow-origin']
  if(!/\.(wasm|js)$/.test(up.req.path)) up.headers['cache-control']='no-store'
})
proxy.on('error',(_e,_req,res)=>{
  if(res.writeHead && !res.headersSent) send(res,503,'Alma 服务暂不可用')
  else res.destroy()
})
server.listen(23002,'127.0.0.1',compat.watch)
