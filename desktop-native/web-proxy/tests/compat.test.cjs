'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {versions,needsCheck,summary} = require('../compat.cjs')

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

test('failed live checks and missing local builds require review',()=>{
  const data={observed:new Date().toISOString(),live:{web:true,effort:false},releases:[{version:'0.4.3188'}]}
  assert.match(summary(data),/review\(effort\)/)
  assert.match(summary(data),/folder=review/)
})

test('local builds verify the deployed release and never need an upstream picker patch',t=>{
  const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto')
  const {inspect}=require('../compat.cjs')
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'alma-local-release-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const hash='123456789abc', name='alma.'+hash+'.wasm'
  fs.mkdirSync(dir+'/dist/web',{recursive:true})
  const record={revision:'a'.repeat(40),sha256:{}}
  for (const [file,data] of [['index.html','<head>const wasm = "'+name+'"<script src="wasm_exec.123456789abc.js"></script></head>'],['wasm_exec.123456789abc.js','runtime'],[name+'.gz','test']]) {
    fs.writeFileSync(dir+'/dist/web/'+file,data)
    record.sha256['dist/web/'+file]=crypto.createHash('sha256').update(data).digest('hex')
  }
  fs.writeFileSync(dir+'/.web-release.json',JSON.stringify(record))
  const local=inspect('0.0.1',dir)
  assert.equal(local.picker,'ok')
  assert.equal(local.local,record.revision)
  assert.equal(local.hash,hash)
  fs.writeFileSync(dir+'/dist/web/'+name+'.gz','changed')
  assert.equal(inspect('0.0.1',dir).picker,'review')
  fs.rmSync(dir+'/dist',{recursive:true})
  assert.equal(inspect('0.0.1',dir).picker,'review')
})
