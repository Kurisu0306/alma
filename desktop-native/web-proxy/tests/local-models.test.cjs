'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {addLocalModels,addAgyModels,fillAccountModels,options} = require('../local-models.cjs')

test('Codex suggests full access only for opted-in local new-chat pickers',async t=>{
  const previous = {...options}
  t.after(()=>{
    delete options.defaultCodexBypass
    Object.assign(options,previous)
  })
  for (const enabled of [undefined,false,'true',true]) {
    options.defaultCodexBypass = enabled
    for (const query of ['', 'account=dev', 'machine=m', 'computer=x&account=dev']) {
      const info = {models:[{id:'m'}],defaultPermissionMode:'ask'}
      await addLocalModels(info,'codex',new URLSearchParams(query))
      const local = !/machine|computer/.test(query)
      assert.equal(info.defaultPermissionMode,enabled===true && local ? 'bypass' : 'ask')
      assert.deepEqual(info.models,[{id:'m'}])
    }
  }
})

test('only Company Dev may use the fallback, even with a stale data mapping',async t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'alma-accounts-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const groups = {'company-dev':'dev','company-data':'data'}
  const accounts = ['company-dev','company-data','personal','other/company-dev'].map((dir,i)=>{
    fs.mkdirSync(path.join(root,dir),{recursive:true})
    return {id:'opaque'+i,agent:'codex',dir:path.join(root,dir),signed_in:true}
  })
  const data = ['dev/gpt-one','data/gpt-two','dev/gemini','dev/gpt-a/b','dev2/gpt-wrong'].map(id=>
    ({id,providerId:'magpie',capabilities:{reasoningLevels:['high','xhigh']},private:true}))
  data.push({id:'dev/gpt-wrong',providerId:'another'})
  const read = async route=>{
    if (route==='/api/herdr/accounts') return {accounts}
    assert.equal(route,'/api/models')
    return {data}
  }
  const pick = async (q,info={models:[]})=>{
    await fillAccountModels(info,new URLSearchParams(q),groups,read,root)
    return info.models
  }
  const expected = id=>[{id,label:id,efforts:['high','xhigh']}]
  assert.deepEqual(await pick('account=opaque0'),expected('gpt-one'))
  assert.deepEqual(await pick('account=opaque1'),[])
  assert.deepEqual(await pick('account=opaque0',{models:[{id:'upstream'}]}),[{id:'upstream'}])
  assert.deepEqual(await pick('account=opaque0',{models:[],loading:true}),[])
  for (const q of ['','account=opaque2','account=opaque3','account=unknown','account=opaque0&account=opaque1',
                   'account=opaque0&machine=x','account=opaque1&computer=y']) assert.deepEqual(await pick(q),[])
  accounts[0].signed_in=false
  assert.deepEqual(await pick('account=opaque0'),[])
})

test('Magpie exposes its custom effort IDs without changing the native agy default',()=>{
  const base='magpie/example/gemini-4-neon'
  const info={models:[{id:'native'},{id:'magpie/reserved/old'}],current:{model:'native'}}
  const customModels = Object.fromEntries([base,base+':high',base+':xhigh',base+':unknown','magpie/reserved/model:high','magpie/bad id','other'].map(id=>[id,{private:true}]))
  addAgyModels(info,{customModelsConfig:{customModels}},['reserved'])
  assert.deepEqual(info.current,{model:'native'})
  assert.deepEqual(info.models,[{id:'native'},{id:base,label:'Magpie · example/gemini-4-neon'},
    {id:base+':high',label:'Magpie · example/gemini-4-neon (high)'},
    {id:base+':xhigh',label:'Magpie · example/gemini-4-neon (xhigh)'}])
})
