'use strict'
// Only content-addressed build assets from the chosen release, after login.
// Safari's ?packed path expects the original gzip bytes, without auto decoding.
const fs=require('node:fs')
const path=require('node:path')
const {pipeline}=require('node:stream')
const types={wasm:'application/wasm',js:'text/javascript',ttf:'font/ttf',bin:'application/octet-stream',wav:'audio/wav'}
function webBuild(dir) {
  const root=fs.realpathSync(dir)
  const html=fs.readFileSync(path.join(root,'index.html'),'utf8')
  const hash=html.match(/const wasm = "alma\.([0-9a-f]{12})\.wasm"/)?.[1]
  const loader=html.match(/<script src="(wasm_exec\.[0-9a-f]{12}\.js)"/)?.[1]
  const assets=new Map()
  for (const file of fs.readdirSync(root)) {
    const match=/^([a-z0-9_-]+\.[0-9a-f]{12}\.(wasm|js|ttf|bin|wav))(\.gz)?$/i.exec(file)
    if (!match || !html.includes('"'+match[1]+'"')) continue
    const full=path.join(root,file), info=fs.lstatSync(full)
    if (!info.isFile()) throw Error('Unexpected Web asset')
    assets.set('/'+match[1],{full,size:info.size,type:types[match[2]],gzip:!!match[3]})
  }
  if (!html.includes('<head>') || !hash || !assets.has('/alma.'+hash+'.wasm') ||
      !loader || !assets.has('/'+loader)) throw Error('Incomplete Web build')
  return {html,hash,loader,serve(req,res) {
    const [key,query]=req.url.split('?')
    const asset=assets.get(key)
    if (!['GET','HEAD'].includes(req.method)) return false
    if (!asset) {
      if (!/^\/(?:alma\.[a-f0-9]{12}\.wasm|wasm_exec\.[a-f0-9]{12}\.js)$/.test(key)) return false
      res.writeHead(404,{'Cache-Control':'no-store'}).end()
      return true
    }
    const packed=query==='packed' && asset.gzip
    const headers={'Content-Type':packed?'application/gzip':asset.type,'Content-Length':asset.size,
      'Cache-Control':'private, max-age=31536000, immutable'}
    if (!packed && asset.gzip) headers['Content-Encoding']='gzip'
    res.writeHead(200,headers)
    if (req.method==='HEAD') res.end()
    else pipeline(fs.createReadStream(asset.full),res,()=>{})
    return true
  }}
}
module.exports={webBuild}
