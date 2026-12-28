'use strict'

// In these Web builds d1HdsFolderRow.func1 calls d1HdsPickFolder for the
// server's local machine. mygo's Web backend rejects directory-only dialogs.
// Reuse the adjacent hdsOpenBrowse call (same App and workspace arguments).
// Fallbacks for the two manually verified builds before the first check.
const builds = {
  // [offset of the local call, local call bytes, web call bytes]
  '736f7eb1af3b': [58335152, [16,242,152,2], [16,161,163,2]], // 0.4.3100
  '37f903d46935': [58273021, [16,235,152,2], [16,145,163,2]], // 0.4.3098
}

// Serialized into the authenticated page. Keep streaming compilation and the
// original cached asset. A four-byte call can straddle network chunks.
async function workspacePicker(response, offset, local, web) {
  const res = await response
  if (!res.ok || !res.body || typeof TransformStream !== 'function') return res
  let at = 0, pending
  const body = res.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      if (pending) {
        const joined = new Uint8Array(pending.length + chunk.length)
        joined.set(pending)
        joined.set(chunk, pending.length)
        pending = undefined
        chunk = joined
      }
      const i = offset - at
      if (i >= 0 && i < chunk.length) {
        if (i + local.length > chunk.length) {
          pending = chunk
          return
        }
        if (local.every((v,k) => chunk[i+k] === v)) chunk.set(web,i)
      }
      controller.enqueue(chunk)
      at += chunk.length
    },
    flush(controller) {
      if (pending) controller.enqueue(pending)
    }
  }))
  return new Response(body, {headers:{'Content-Type':'application/wasm'}})
}

const inline = /WebAssembly\.instantiateStreaming\((fetch\("alma\.([0-9a-f]{12})\.wasm"\))/
const asset = /const wasm = "alma\.([0-9a-f]{12})\.wasm"/
const stream = 'WebAssembly.instantiateStreaming(app, go.importObject)'

function assetHash(html) {
  return html.match(inline)?.[2] || html.match(asset)?.[1]
}

function pickerPage(html, lookup = hash => builds[hash]) {
  const hash = assetHash(html)
  const build = hash && lookup(hash)
  if (!build) return html
  const wrap = expr => '(' + workspacePicker + ')(' + expr + ',...' + JSON.stringify(build) + ')'
  if (inline.test(html)) return html.replace(inline, (_, request) =>
    'WebAssembly.instantiateStreaming(' + wrap(request))
  // 0.4.3155 shares start(app) between the network, Safari's decompressed
  // IndexedDB stream and the retry. Adapt only that final compiler input.
  if (!html.includes('const whole = () => fetch(wasm)') ||
      !html.includes('const start = (app) => ' + stream) ||
      html.indexOf(stream) !== html.lastIndexOf(stream)) return html
  return html.replace(stream, () => 'WebAssembly.instantiateStreaming(' + wrap('app') + ', go.importObject)')
}

module.exports = {pickerPage, workspacePicker, builds, assetHash}
