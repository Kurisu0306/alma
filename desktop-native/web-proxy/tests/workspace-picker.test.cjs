'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {pickerPage,workspacePicker,builds,assetHash} = require('../workspace-picker.cjs')

test('network and cached WASM share a single verified stream adapter including the retry',async()=>{
  const hash = 'c4f24cda0b4f'
  const html = `const wasm = "alma.${hash}.wasm"
    const whole = () => fetch(wasm)
    const start = (app) => WebAssembly.instantiateStreaming(app, go.importObject)
    return [start(kept()),start(whole())]`
  const lookup = key => key===hash ? [1,[16,1],[16,2]] : undefined
  assert.equal(assetHash(html),hash)
  const result = pickerPage(html,lookup)
  assert.equal(pickerPage(result,lookup),result)
  assert.equal(pickerPage(html,()=>undefined),html)
  const changed = html.replace('start = (app)', 'start = (other)')
  assert.equal(pickerPage(changed,lookup),changed)
  const compile = async res=>[...await (await res).bytes()]
  const source = async ()=>new Response(Uint8Array.of(0,16,1,3))
  const run = new Function('fetch','kept','WebAssembly','go',result)
  const bytes = await Promise.all(run(source,source,{instantiateStreaming:compile},{}))
  assert.deepEqual(bytes,[[0,16,2,3],[0,16,2,3]])
})

test('only recognized Alma Web builds use the directory browser',()=>{
  const index = hash => 'WebAssembly.instantiateStreaming(fetch("alma.' + hash + '.wasm"), go.importObject)'
  for (const hash of Object.keys(builds)) {
    const html = pickerPage(index(hash))
    assert.match(html,/function workspacePicker/)
    assert.equal(pickerPage(html),html)
    assert.doesNotThrow(()=>new Function(html))
  }
  assert.equal(pickerPage(index('ffffffffffff')),index('ffffffffffff'))
})

test('streaming rewrite is confined to one verified call, even across tiny chunks',async()=>{
  const local = [16,242,152,2], web = [16,161,163,2]
  async function patch(bytes, size) {
    const body = new ReadableStream({
      start(controller) {
        for (let i=0;i<bytes.length;i+=size)
          controller.enqueue(Uint8Array.from(bytes.slice(i,i+size)))
        controller.close()
      }
    })
    const res = await workspacePicker(Promise.resolve(new Response(body)),5,local,web)
    assert.equal(res.headers.get('content-type'),'application/wasm')
    return [...await res.bytes()]
  }
  for (let size=1;size<=16;size++) {
    assert.deepEqual(await patch([0,...local,...local,...local],size),[0,...local,...web,...local])
    for (const other of [[16,242,152,4],[16,242],[]]) {
      const bytes = [0,...local,...other]
      assert.deepEqual(await patch(bytes,size),bytes)
    }
  }
  const res = new Response('updating',{status:503})
  assert.equal(await workspacePicker(res,5,local,web),res)
})
