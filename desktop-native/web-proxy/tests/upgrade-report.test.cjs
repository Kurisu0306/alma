'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {transition,supervisor,result,latest,format} = require('../upgrade-report.cjs')

const a = '0.4.3100', b = '0.4.3101'
const prev = {version:a,failed:{},reports:[]}
const next = {version:b,stable:true,failed:{}}
const event = transition(prev,next)
function fixture() {
  return {
    webTests:'ok', agents:'ok',
    live:{web:true,bridge:true,accounts:true,effort:true,agy:true,magpie:true},
    releases:[{version:b,core:'ok',picker:'ok',review:[]},{version:'0.4.3102',picker:'review',core:'failed'}]
  }
}

test('wait for .ok, ignore staged packages, and report a quick rollback only once',t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'alma-supervisor-'))
  t.after(()=>fs.rmSync(root,{recursive:true}))
  for (const v of [a,b]) fs.mkdirSync(path.join(root,v))
  fs.writeFileSync(path.join(root,a,'.ok'),'ready')
  assert.equal(transition(prev,supervisor(a,root)),null)
  assert.equal(transition(prev,supervisor(b,root)),null)
  fs.writeFileSync(path.join(root,b+'.bad'),'failed')
  const back = supervisor(a,root)
  const failure = transition(prev,back)
  assert.deepEqual(failure,{from:a,to:a,failed:[b]})
  assert.equal(transition(back,back),null)
  const report = result(failure,{...fixture(),releases:[{version:a,picker:'ok',core:'ok'}]})
  assert.ok(report.warning)
  assert.match(report.title,/回退/)
  assert.ok(report.version.includes(a) && report.version.includes(b))
  fs.unlinkSync(path.join(root,b+'.bad'))
  fs.writeFileSync(path.join(root,b,'.ok'),'ready')
  assert.deepEqual(transition(back,supervisor(b,root)),event)
})

test('a completed report covers only the running version, and survives a restart',()=>{
  const data = fixture()
  const notice = result(event,data)
  assert.equal(notice.warning,false)
  assert.match(notice.title,/通过/)
  assert.equal(notice.version,a+' → '+b)
  assert.equal(latest(data),null)
  data.upgrade = {...next,reports:[notice]}
  const snapshot = JSON.parse(JSON.stringify(data))
  assert.deepEqual(latest(snapshot),notice)
  assert.ok(format(snapshot).includes(notice.version))
  assert.equal(transition(snapshot.upgrade,next),null)
  assert.equal(result(event,{...data,releases:[{version:b,core:'pending'}]}),null)
  assert.equal(result(event,{...data,releases:[{version:a,core:'ok'}]}),null)
})

test('report lists all failures without leaking raw logs or private paths',()=>{
  const data = fixture()
  data.live.magpie = false
  data.webTests = 'failed'
  data.agents = 'failed'
  Object.assign(data.releases[0],{picker:'review',core:'failed',review:['quota','editor'],reason:'/private/log'})
  const notice = result(event,data)
  assert.ok(notice.warning)
  for (const name of ['Web','启动器','Magpie','目录选择','隔离','额度','快捷键']) assert.ok(notice.detail.includes(name))
  assert.ok(!JSON.stringify(notice).includes('/private'))
  assert.match(result(transition(next,{...prev,stable:true}),{...data,releases:[{version:a}]}).title,/回退/)
})

test('a successful recheck supersedes a legacy warning for the active upgrade only',()=>{
  const {recheck} = require('../upgrade-report.cjs')
  const data = fixture()
  data.agents = 'failed'
  const previous = {...next,reports:[result(event,data)]}
  const retry = recheck(previous,next)
  assert.deepEqual(retry,event)
  assert.equal(result(retry,data).warning,true)
  data.agents = 'ok'
  const recovered = result(retry,data)
  assert.equal(recovered.warning,false)
  assert.equal(recovered.version,previous.reports[0].version)
  assert.equal(recheck({...previous,reports:[recovered,...previous.reports]},next),null)
  assert.equal(recheck(previous,{...next,stable:false}),null)
  assert.equal(recheck(previous,{...next,version:'0.4.3102'}),null)
  for (const version of [b+' → '+a,b+' 启动失败，当前运行 '+a,a+' → '+a]) {
    const rollback = {...prev,reports:[{version,warning:true}]}
    assert.equal(recheck(rollback,{...prev,stable:true}),null)
  }
})

test('only safe launcher failure hints reach the card and CLI',()=>{
  const {launcherFailure} = require('../upgrade-report.cjs')
  const {summary} = require('../compat.cjs')
  const data = {...fixture(),agents:'failed'}
  for (const [err,hint] of [
    [{stderr:'...Invalid Personal CODEX_HOME\nERROR: test_concrete_wrapper_prefixes (Routing)\n/private'},'Personal'],
    [{stderr:'.sCannot resolve Codex home: /private'},'Company Dev'],
    [{stderr:'FAIL: test_concrete_wrapper_prefixes (Routing) /private'},'启动参数'],
    [{stderr:'ERROR: test_real_launcher_default_and_overrides (Routing) /private'},'默认入口'],
    [{error:{code:'ETIMEDOUT'}},'超时']
  ]) {
    data.launcherFailure = launcherFailure(err)
    for (const text of [summary(data),result(event,data).detail]) {
      assert.ok(text.includes(hint),text)
      assert.ok(!text.includes('/private'))
    }
  }
  assert.equal(launcherFailure({stderr:'unexpected error /private'}),undefined)
  data.launcherFailure = '/private'
  assert.ok(!result(event,data).detail.includes('/private'))
  data.agents = 'ok'
  data.launcherFailure = 'personalHome'
  assert.equal(result(event,data).warning,false)
  assert.ok(!summary(data).includes('CODEX_HOME'))
})
