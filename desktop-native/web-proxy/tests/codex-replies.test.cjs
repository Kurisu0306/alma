'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const os=require('node:os')
const {codexReplies}=require('../codex-replies.cjs')

test('only user replies for the current local rollout, keyed by call and question',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'alma-codex-replies-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const session='00112233-1234-5678-9abc-0123456789ab'
  const file=path.join(dir,'rollout-2026-'+session+'.jsonl')
  const read=async pane=>({file,session_id:pane==='hc:t1'?session:'other'})
  const load=(extra={},root=dir)=>codexReplies(new URLSearchParams({session,pane:'hc:t1',...extra}),read,root)
  function reply(role,name,index,answer) {
    const questionItemId=JSON.stringify([name,'call_1',index])
    const text='<send_user_message_question_reply>\n'+JSON.stringify([{questionItemId,question:'Which?',answer}])+'\n</send_user_message_question_reply>'
    return JSON.stringify({type:'response_item',payload:{type:'message',role,content:[{type:'input_text',text}]}})
  }
  const ask='request_user_input_async'
  await fs.writeFile(file,[
    reply('user',ask,4,'outside recent history'),
    'x'.repeat(8*1024*1024),
    '<send_user_message_question_reply>broken',
    reply('user',ask,0,'A'),
    reply('user',ask,1,'B'),
    reply('assistant',ask,0,'fake'),
    reply('user','other_tool',2,'fake'),
    reply('user',ask,-1,'invalid')
  ].join('\n'))
  assert.deepEqual(await load(),{'call_1/0':{question:'Which?',answer:'A'},'call_1/1':{question:'Which?',answer:'B'}})
  for (const extra of [{pane:'hc:t2'},{machine:'other'},{computer:'remote'},{session:'bad'}]) {
    assert.deepEqual(await load(extra),{})
  }
  await fs.mkdir(path.join(dir,'unrelated'))
  assert.deepEqual(await load({},path.join(dir,'unrelated')),{})
})
