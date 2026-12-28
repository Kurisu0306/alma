'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {lookup,versions,needsCheck,summary} = require('../compat.cjs')
const {pickerPage,builds} = require('../workspace-picker.cjs')
const {matchBranches} = require('../picker-plan.cjs')

test('only the active and completely downloaded releases are candidates',()=>{
  const status = {version:'0.4.3100',autoUpdateStatus:{status:'downloading',version:'0.4.3101'}}
  assert.deepEqual(versions(status),['0.4.3100'])
  status.autoUpdateStatus.status = 'update-downloaded'
  assert.deepEqual(versions(status),['0.4.3100','0.4.3101'])
  for (const version of ['0.4.3100','../tmp','1.2.3/path',undefined]) {
    status.autoUpdateStatus.version = version
    assert.deepEqual(versions(status),['0.4.3100'])
  }
  assert.throws(()=>versions({version:'1.2.3/..'}))
})

test('activation, rollback, code changes and interrupted runs trigger the checker',()=>{
  const data = {revision:'r',releases:[{version:'0.4.3100',core:'ok'}]}
  const fresh = ['0.4.3100'], staged = ['0.4.3100','0.4.3101']
  assert.equal(needsCheck({},fresh,'r'),true)
  assert.equal(needsCheck(data,fresh,'r'),false)
  assert.equal(needsCheck(data,fresh,'s'),true)
  assert.equal(needsCheck(data,staged,'r'),true)
  data.releases.push({version:'0.4.3101',core:'pending'})
  assert.equal(needsCheck(data,staged,'r'),true)
  data.releases[1].core = 'ok'
  assert.equal(needsCheck(data,staged,'r'),false)
  assert.equal(needsCheck(data,['0.4.3101'],'r'),true)
  assert.equal(needsCheck(data,fresh,'r'),true)
})

test('only a verified numeric plan for this exact asset reaches the browser',()=>{
  const hash = 'abcdef012345', plan = [342,[16,128,129,1],[16,130,129,1]]
  const entry = {hash,plan,picker:'ok'}
  const data = {releases:[entry],webTests:'ok',live:{web:true,effort:false}}
  const html = 'WebAssembly.instantiateStreaming(fetch("alma.'+hash+'.wasm"), go.importObject)'
  const render = () => pickerPage(html,key=>lookup(key,data))
  assert.match(render(),/function workspacePicker/)
  assert.equal(lookup('abcdef012346',data),undefined)
  assert.match(summary(data),/review\(effort\)/)
  data.webTests = 'failed'
  assert.equal(render(),html)
  data.webTests = 'ok'
  entry.picker = 'review'
  assert.equal(render(),html)
  entry.picker = 'ok'
  for (const bad of [null,['</script>',...plan.slice(1)],[342,[16,0,1,256],plan[2]],[342,[16,1],plan[2]]]) {
    entry.plan = bad
    assert.equal(render(),html)
  }
})

test('tolerate row prefix length changes but check arguments, targets, duplicates and callees',()=>{
  // Reviewed 0.4.3100 branch tail, stripped of unrelated instructions.
  const tail = Buffer.from(
    '200129037050ad50450440413221000c070b0b'+
    '20012001290398013703002001ad42087ca72001290370370300200141086b22012400200142af80cc870c370300410010a1a302'+
    '230021010d060b413221000c040b'+
    '20012001290398013703002001ad42087ca72001290370370300200141086b22012400200142b180cc870c370300410010f29802'+
    '230021010d040b0b200141d0016a22012400200141086a2201240041000f0b0b000b41010b','hex')
  const fn = {row:{start:0,size:2389,pc:49395},local:{index:35954,size:825},web:{index:37281,size:632}}
  const body = Buffer.alloc(fn.row.size)
  tail.copy(body,body.length-tail.length)
  const [offset,from,to] = builds['736f7eb1af3b']
  assert.deepEqual(matchBranches(body,fn),[offset-58332804,from,to])
  const smaller = {...fn,row:{...fn.row,size:2387}}
  assert.deepEqual(matchBranches(body.subarray(2),smaller),[offset-58332806,from,to])
  for (const pos of [body.length-75,body.length-40]) {
    const changed = Buffer.from(body)
    changed[pos] ^= 1
    assert.throws(()=>matchBranches(changed,fn))
  }
  assert.throws(()=>matchBranches(body,{...fn,web:{...fn.web,index:37000}}))
  assert.throws(()=>matchBranches(body,{...fn,local:{...fn.local,size:826}}))
  body.set(from,100)
  assert.throws(()=>matchBranches(body,fn))
})

test('upstream changes flag only the associated Web hooks for review',()=>{
  const {missingHooks} = require('../picker-plan.cjs')
  const fake = Buffer.from('mygo-window ui-prefs.json alma-native: herdr.launch. /api/herdr/accounts /api/herdr/models --reasoning= /api/quotas')
  assert.deepEqual(missingHooks(fake),['images','folders'])
  const data = {observed:new Date().toISOString(),releases:[{version:'0.4.3101',review:missingHooks(fake)}]}
  assert.match(summary(data),/folder=review.*review=images,folders/)
})

test('local builds verify the deployed release and never need an upstream picker patch',t=>{
  const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto')
  const {inspect}=require('../compat.cjs')
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'alma-local-release-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const hash='123456789abc', name='alma.'+hash+'.wasm'
  fs.mkdirSync(dir+'/dist/web',{recursive:true})
  const record={revision:'a'.repeat(40),sha256:{}}
  for (const [file,data] of [['index.html','<head>const wasm = "'+name+'"</head>'],[name+'.gz','test']]) {
    fs.writeFileSync(dir+'/dist/web/'+file,data)
    record.sha256['dist/web/'+file]=crypto.createHash('sha256').update(data).digest('hex')
  }
  fs.writeFileSync(dir+'/.web-release.json',JSON.stringify(record))
  const local=inspect('0.0.1',dir)
  assert.equal(local.picker,'ok')
  assert.equal(local.local,record.revision)
  assert.equal(local.hash,hash)
  assert.equal(local.plan,undefined)
  fs.writeFileSync(dir+'/dist/web/'+name+'.gz','changed')
  assert.equal(inspect('0.0.1',dir).picker,'review')
  fs.rmSync(dir+'/dist',{recursive:true})
  assert.equal(inspect('0.0.1',dir).picker,'review')
})
