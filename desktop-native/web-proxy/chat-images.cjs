'use strict'
const fs = require('node:fs/promises')
const {O_RDONLY, O_NOFOLLOW, O_NONBLOCK} = require('node:fs').constants
const path = require('node:path')

const validImage = file => typeof file === 'string' && file.length < 280 && /^\/mnt\/data\/[^./\\\0][^/\\\0]*\.(?:png|jpe?g|webp|gif)$/i.test(file)

// Resolve old Codex output links only to images already in Herdr's cache.
// Use the native Herdr endpoint whenever a byte-for-byte match exists.
async function cachedImage(file, output = '/mnt/data', cache = require('node:os').homedir()+'/.local/share/alma/herdr/images') {
  if (!validImage(file)) return
  const flags = O_RDONLY | O_NOFOLLOW | O_NONBLOCK
  const source = await fs.open(path.join(output, path.basename(file)), flags)
  try {
    const info = await source.stat()
    if (!info.isFile() || !info.size || info.size > 32 * 1024 * 1024) return
    let contents
    for (const entry of await fs.readdir(cache, {withFileTypes:true})) {
      if (!entry.isFile() || !/^[0-9a-f]{32}\.(?:png|jpe?g|webp|gif)$/.test(entry.name)) continue
      const candidate = path.join(cache,entry.name)
      const size = await fs.lstat(candidate).then(x=>x.size,()=>-1)
      if (size !== info.size) continue
      contents ??= await source.readFile()
      const copy = await fs.readFile(candidate,{flag:flags})
      if (copy.equals(contents)) return '/api/herdr/image/' + entry.name
    }
  } finally {
    await source.close()
  }
}


// A live assistant reply can reference a new image before Herdr caches it.
// Verify the exact Markdown destination against the local transcript. Neither
// a filename from the browser nor a path quoted in a user/tool message suffices.
function referenced(items,file) {
  return Array.isArray(items) && items.some(item => {
    if (item?.kind !== 'assistant' || typeof item.text !== 'string') return false
    for (const m of item.text.matchAll(/!\[[^\]\r\n]*\]\(<?sandbox:(\/mnt\/data\/[^/\r\n<>]+?)>?\)/gi)) {
      if (m[1] === file) return true
      try { if (decodeURIComponent(m[1]) === file) return true } catch {}
    }
    return false
  })
}

// Alma can request a preview and the full image at the same time.
const reading = new Map()
async function readPage(pane,before) {
  return (await readTranscript(pane,before))?.page?.items
}

function readTranscript(pane,before,limit=100) {
  const id = pane + '/' + (before || '') + '/' + limit
  if (!reading.has(id)) reading.set(id,loadPage(pane,before,limit).finally(()=>reading.delete(id)))
  return reading.get(id)
}

async function loadPage(pane,before,limit) {
  const url = new URL('http://127.0.0.1:23001/api/herdr/chat')
  url.searchParams.set('pane',pane)
  url.searchParams.set('limit',String(limit))
  if (before) url.searchParams.set('before',before)
  const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(5000)})
  if (!response.ok) {
    await response.body?.cancel()
    return
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > 12 * 1024 * 1024) return
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

function pictureType(data,ext) {
  if (ext === '.png' && data.subarray(0,8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (['.jpg','.jpeg'].includes(ext) && data.subarray(0,3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (ext === '.gif' && /^GIF8[79]a$/.test(data.toString('latin1',0,6))) return 'image/gif'
  if (ext === '.webp' && data.toString('latin1',0,4)==='RIFF' && data.toString('latin1',8,12)==='WEBP')
    return 'image/webp'
}

async function linkedImage(file,pane,before,output='/mnt/data',page=readPage) {
  if (!validImage(file) || !/^hc:t[0-9a-z]+$/.test(pane) || (before && !/^\d{1,16}$/.test(before))) return
  if (!referenced(await page(pane,before),file) &&
      (!before || !referenced(await page(pane,null),file))) return
  const source = await fs.open(path.join(output,path.basename(file)),O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    const info = await source.stat()
    if (!info.isFile() || info.nlink !== 1 || info.size < 12 || info.size > 32 * 1024 * 1024) return
    const data = Buffer.alloc(info.size)
    for (let at=0; at<data.length;) {
      const {bytesRead} = await source.read(data,at,data.length-at,at)
      if (!bytesRead) return
      at += bytesRead
    }
    const type = pictureType(data,path.extname(file).toLowerCase())
    if (type) return {type,data}
  } finally {
    await source.close()
  }
}

module.exports = {cachedImage,linkedImage,readPage,readTranscript,pictureType}
