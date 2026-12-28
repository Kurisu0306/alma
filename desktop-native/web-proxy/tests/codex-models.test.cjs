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
