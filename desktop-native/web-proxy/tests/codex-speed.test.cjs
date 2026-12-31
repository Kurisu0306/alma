'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const os=require('node:os')
const {codexSpeed}=require('../codex-speed.cjs')

const session='01234567-89ab-cdef-0123-456789abcdef'
const setting=(service_tier,thread_id=session)=>JSON.stringify({type:'event_msg',payload:{
  type:'thread_settings_applied',thread_id,thread_settings:{service_tier}
}})

async function setup(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'alma-speed-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const file=path.join(dir,'rollout-2026-'+session+'.jsonl')
  const read=async pane=>({file,session_id:pane==='hc:t1'?session:'other'})
  const load=(extra={},root=dir)=>codexSpeed(new URLSearchParams({session,pane:'hc:t1',...extra}),read,root)
  return {dir,file,load}
}

test('latest actual thread setting wins, including an explicit return to Standard',async t=>{
  const {file,load}=await setup(t)
  await fs.writeFile(file,[setting('default'),setting('priority'),setting('default','other'),
    JSON.stringify({type:'response_item',payload:{text:setting('default')}}),''].join('\n'))
  assert.deepEqual(await load(),{speed:'fast'})
  await fs.appendFile(file,setting('default')+'\n')
  assert.deepEqual(await load(),{speed:'standard'})
  for (const [value,speed] of [['ultrafast','ultrafast'],['fast','fast'],['flex','flex'],['future',null],[null,null]]) {
    await fs.appendFile(file,setting(value)+'\n')
    assert.deepEqual(await load(),speed?{speed}:{})
  }
})

test('reads across chunks, long turns and partially written events without guessing from text',async t=>{
  const {file,load}=await setup(t)
  await fs.writeFile(file,'/fast on\n')
  assert.deepEqual(await load(),{})
  const next=setting('default')
  await fs.appendFile(file,setting('priority')+'\n'+'x'.repeat(3*1024*1024-80)+'\n'+next.slice(0,31))
  assert.deepEqual(await load(),{speed:'fast'})
  await fs.appendFile(file,next.slice(31)+'\n')
  assert.deepEqual(await load(),{speed:'standard'})
  await fs.writeFile(file,'/fast off\n')
  assert.deepEqual(await load(),{})
})

test('even cached speed is bound to the selected local pane and rollout root',async t=>{
  const {dir,file,load}=await setup(t)
  await fs.writeFile(file,setting('priority')+'\n')
  assert.deepEqual(await load(),{speed:'fast'})
  for (const extra of [{pane:'hc:t2'},{pane:'hc:box/t1'},{machine:'box'},{computer:'box'},{session:'bad'}])
    assert.deepEqual(await load(extra),{})
  await fs.mkdir(path.join(dir,'other'))
  assert.deepEqual(await load({},path.join(dir,'other')),{})
})
