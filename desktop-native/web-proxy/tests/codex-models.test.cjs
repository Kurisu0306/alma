'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {codexModels} = require('../codex-models.cjs')

const visible = (slug, levels) => ({
  visibility:'list', slug, supported_reasoning_levels:levels,
  default_reasoning_level:'medium', base_instructions:'private'
})

test('only picker fields cross the proxy, with the advertised efforts for each model',()=>{
  const levels = ['low','medium','high','xhigh','max','ultra','persistent']
  const models = [
    {...visible('test-1',levels.map(effort=>({effort,description:'unused'}))),display_name:'One'},
    visible('test-2',levels.slice(0,5)), visible('test-1',[]),
    {...visible('hidden',levels),visibility:'hide'}, null, visible('bad id',levels)
  ]
  assert.deepEqual(codexModels({models}),[
    {id:'test-1',label:'One',efforts:levels},
    {id:'test-2',label:'test-2',efforts:levels.slice(0,5)}
  ])
})

test('empty, missing and malformed metadata have distinct fallback behavior',()=>{
  const models = [
    visible('a',[]), visible('b'), visible('c',[null,{},1,'x;v','--foo']),
    visible('d',['high',{effort:'high'},'ultra','future_level','bad value'])
  ]
  assert.deepEqual(codexModels({models}),[
    {id:'a',label:'a',efforts:[]}, {id:'b',label:'b'}, {id:'c',label:'c'},
    {id:'d',label:'d',efforts:['high','ultra','future_level']}
  ])
})

test('a cold Codex view reads only the model of the same local session and rollout',async t=>{
  const {DatabaseSync}=require('node:sqlite')
  const fs=require('node:fs'), path=require('node:path')
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'alma-codex-model-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const {codexSessionModel}=require('../codex-models.cjs')
  const session='12345678-1234-1234-1234-123456789abc'
  const dbPath=path.join(dir,'state.sqlite')
  const file=path.join(dir,'rollout-date-'+session+'.jsonl')
  const alias=path.join(dir,'other-name')
  fs.writeFileSync(file,'')
  fs.symlinkSync(file,alias)
  const db=new DatabaseSync(dbPath)
  db.exec('CREATE TABLE threads(id,rollout_path,model,reasoning_effort,private)')
  db.prepare('INSERT INTO threads VALUES (?,?,?,?,?)').run(session,alias,'example','xhigh','private')
  db.close()
  const get=(extra={},id=session,fileName=file,db=dbPath)=>codexSessionModel(
    new URLSearchParams({pane:'hc:t5b',session,...extra}),
    async pane=>{assert.equal(pane,'hc:t5b');return {file:fileName,session_id:id}}, db)
  assert.deepEqual(await get(),{model:'example',effort:'xhigh'})
  for (const extra of [{pane:'wrong'},{machine:'other'},{computer:'remote'},{session:'wrong'}])
    assert.equal(await get(extra),undefined)
  assert.equal(await get({},'changed'),undefined)
  assert.equal(await get({},session,dbPath),undefined)
  assert.equal(await get({},session,file,path.join(dir,'missing.sqlite')),undefined)
  assert.equal(fs.existsSync(path.join(dir,'missing.sqlite')),false)
  const writer=new DatabaseSync(dbPath)
  writer.exec('BEGIN EXCLUSIVE')
  setTimeout(()=>{writer.exec('ROLLBACK');writer.close()},5)
  assert.deepEqual(await get(),{model:'example',effort:'xhigh'})
})

test('personal fallback never fills an explicit account, pending request or remote catalogue',()=>{
  const {fillDefaultCodexModels}=require('../codex-models.cjs')
  let reads=0
  const read=()=>{ reads++; return {models:[visible('personal-only',['high'])]} }
  for(const q of ['account=dev','account=data','account=unknown','account=&account=dev','machine=x','computer=x']) {
    const info={models:[]}
    fillDefaultCodexModels(info,new URLSearchParams(q),read)
    assert.deepEqual(info.models,[])
  }
  const pending={models:[],loading:true}
  fillDefaultCodexModels(pending,new URLSearchParams('fast=1'),read)
  assert.deepEqual(pending.models,[])
  const populated={models:[{id:'server'}]}
  fillDefaultCodexModels(populated,new URLSearchParams(),read)
  assert.deepEqual(populated.models,[{id:'server'}])
  assert.equal(reads,0)
  const info={models:[]}
  fillDefaultCodexModels(info,new URLSearchParams('agent=codex'),read)
  assert.equal(info.models[0].id,'personal-only')
  assert.equal(reads,1)
})
