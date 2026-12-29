'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const vm = require('node:vm')
const {cachedImage,linkedImage} = require('../chat-images.cjs')

test('only map regular output images already cached by Herdr', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'alma-images-'))
  const cache = path.join(dir,'cache')
  fs.mkdirSync(cache)
  const id = 'a'.repeat(32) + '.png'
  const output = path.join(dir,'demo.png')
  const match = name => cachedImage('/mnt/data/' + name,dir,cache)
  fs.writeFileSync(output,'image-1')
  fs.writeFileSync(path.join(cache,id),'image-2')
  assert.equal(await match('demo.png'),undefined)
  fs.writeFileSync(path.join(cache,id),'image-1')
  assert.equal(await match('demo.png'),'/api/herdr/image/' + id)
  for (const invalid of ['../demo.png','other/demo.png','document.txt','.hidden.png'])
    assert.equal(await match(invalid),undefined)
  fs.symlinkSync(output,path.join(dir,'link.png'))
  await assert.rejects(match('link.png'),{code:'ELOOP'})
  fs.unlinkSync(path.join(dir,'link.png'))
  fs.unlinkSync(output)
  fs.unlinkSync(path.join(cache,id))
  fs.rmdirSync(cache)
  fs.rmdirSync(dir)
})

function page(platform='MacIntel',overrides={}) {
  const events = {}
  const document = {}
  const window = {fetch:x=>x,addEventListener:(type,fn)=>{
    const prev = events[type]
    events[type] = prev ? e=>{prev(e);if(!e?.stopped)fn(e)} : fn
  },...overrides}
  document.addEventListener = window.addEventListener
  const location = new URL('https://example.test/editor/proxy/23002/')
  class Element {}
  class KeyboardEvent {
    constructor(type,init) { Object.assign(this,init,{type}) }
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../subpath.js'),'utf8'),{
    window,document,URL,location,navigator:{platform},KeyboardEvent,Request,Response,
    MessageEvent:KeyboardEvent,InputEvent:KeyboardEvent,ClipboardEvent:KeyboardEvent,DataTransfer:class {},
    XMLHttpRequest:Element,HTMLAnchorElement:Element,HTMLImageElement:Element,HTMLMediaElement:Element
  })
  return {window,events,document}
}

function terminalPage(platform) {
  let close
  class WebSocket {
    constructor(url) { this.url=url }
    addEventListener(type,fn) { if(type==='close') close=fn }
  }
  const {window,document,events} = page(platform,{WebSocket,devicePixelRatio:2})
  const parentNode = {}
  const received = []
  const t = document.activeElement = {matches:()=>true,parentNode,
    style:{height:'18px',top:'115px'},dispatchEvent:e=>received.push([e.type,e.data ?? e.key])}
  new window.WebSocket('wss://example.test/ws/herdr/screen?pane=hc%3At1')
  const press = opts=>events.keydown({target:t,key:'Backspace',metaKey:false,altKey:false,isTrusted:true,
    preventDefault(){this.defaultPrevented=true},stopImmediatePropagation(){this.stopped=true},...opts})
  const pointer = {target:{matches:()=>true,parentNode},pointerId:1,isTrusted:true,
    button:0,pointerType:'mouse',clientX:100,clientY:80}
  return {window,events,received,t,press,pointer,close}
}

test('MyGo focus routes Cmd+Backspace independently of caret pixels and screen sockets',()=>{
  const {window,t,press,received,close} = terminalPage('MacIntel')
  window.almaHerdrTerminalFocused = true
  t.style = {height:'16.5px',top:'181.75px'}
  press({metaKey:true})
  assert.deepEqual(received.splice(0),[['beforeinput','\x15']])

  // A chat editor now owns the shared textarea, with the screen still open.
  window.almaHerdrTerminalFocused = false
  t.style = {height:'18px',top:'115px'}
  press({metaKey:true})
  assert.deepEqual(received.splice(0),[['keydown','Home'],['keyup','Home']])

  // The focused terminal keeps its shortcuts during a screen reconnect.
  close()
  window.almaHerdrTerminalFocused = true
  t.style.height = '16px'
  press({metaKey:true})
  press({metaKey:true,isComposing:true})
  assert.deepEqual(received,[['beforeinput','\x15']])
})

test('A drag can focus and copy from a terminal without an open screen socket',()=>{
  const {window,events,received,pointer,close} = terminalPage('MacIntel')
  close()
  window.almaHerdrTerminalFocused = false
  events.pointerdown(pointer)
  window.almaHerdrTerminalFocused = true
  events.pointerup({...pointer,clientX:150})
  assert.deepEqual(received,[['copy',undefined]])
})

test('Terminal requests native copy only after a left-button drag and never sends Ctrl+C',()=>{
  const {events,received,t,pointer,close} = terminalPage('MacIntel')
  const up = {...pointer,clientX:150}
  events.pointerdown(pointer);events.pointerup(pointer)
  events.pointerdown(pointer);events.pointercancel();events.pointerup(up)
  events.pointerdown({...pointer,button:2});events.pointerup(up)
  events.pointerdown(pointer);events.pointerup({...up,pointerId:2})
  t.style.height='15.4px'
  events.pointerdown(pointer);events.pointerup(up)
  t.style.height='16px'
  assert.deepEqual(received,[])
  events.pointerdown(pointer);events.pointerup(up)
  close()
  events.pointerdown(pointer);events.pointerup(up)
  assert.deepEqual(received,[['copy',undefined]])
})

test('Terminal modified Backspace uses the text queue at multiple font sizes, skipping IME',()=>{
  const {events,received,t,press,close} = terminalPage('MacIntel')
  press({altKey:true})
  t.style.height='17.5px'
  press({metaKey:true})
  for (const opts of [{shiftKey:true},{ctrlKey:true},{isComposing:true},{keyCode:229},{isTrusted:false},{metaKey:true}])
    press({altKey:true,...opts})
  events.compositionstart()
  press({metaKey:true})
  events.compositionend()
  press({})
  assert.deepEqual(received,[['beforeinput','\x17'],['beforeinput','\x15']])
  close()
  const linux = terminalPage('Linux')
  linux.press({metaKey:true})
  linux.press({altKey:true})
  assert.deepEqual(linux.received,[['beforeinput','\x17']])
})

test('Terminal word and line chords, physical Mac Control and key repeat use the text queue',()=>{
  for (const platform of ['MacIntel','Linux','Win32']) {
    const {press,received} = terminalPage(platform)
    const mac = platform === 'MacIntel'
    const keys = ['ArrowLeft','ArrowRight','Backspace','Delete']
    for (const key of keys) press({key,altKey:true})
    for (const key of keys) press({key,metaKey:mac,ctrlKey:!mac})
    press({repeat:true,altKey:true})
    const words = ['\x1bb','\x1bf','\x17','\x1bd']
    const line = ['\x01','\x05','\x15','\x0b']
    const expected = [...words,...(mac ? line : words),'\x17']
    if (mac) {
      for (const key of 'abcdefghijklmnopqrstuvwxyz') {
        press({ctrlKey:true,key})
        expected.push(String.fromCharCode(key.charCodeAt(0)-96))
      }
    }
    assert.deepEqual(received,expected.map(data=>['beforeinput',data]))
  }
})

test('Terminal copy is independent of interrupt and browser paste retains its default action',()=>{
  const {press,received} = terminalPage('MacIntel')
  press({key:'c',metaKey:true})
  press({key:'c',ctrlKey:true})
  assert.deepEqual(received,[['copy',undefined],['beforeinput','\x03']])
  for (const key of 'vlrtwqxz') {
    let stopped=false
    press({key,metaKey:true,preventDefault:()=>assert.fail(key),stopImmediatePropagation(){stopped=true}})
    assert.equal(stopped,true)
  }
  assert.equal(received.length,2)
  const linux = terminalPage('Linux')
  linux.press({key:'C',ctrlKey:true,shiftKey:true})
  linux.press({key:'c',ctrlKey:true}) // handled by native Herdr
  for (const shiftKey of [true,false]) {
    let stopped=false
    linux.press({key:'v',ctrlKey:true,shiftKey,preventDefault:()=>assert.fail('paste'),
      stopImmediatePropagation(){stopped=true}})
    assert.equal(stopped,true)
  }
  assert.deepEqual(linux.received,[['copy',undefined]])
})

test('Shortcut dispatcher skips inactive targets, IMEs, mixed modifiers and native bindings',()=>{
  const {events,t,press,received,pointer} = terminalPage('MacIntel')
  for(const opts of [{getModifierState:k=>k==='AltGraph'},{altKey:true},{ctrlKey:true},
    {keyCode:229},{defaultPrevented:true},{isComposing:true},{isTrusted:false},{target:{...t}}])
    press({key:'ArrowLeft',metaKey:true,...opts})
  for(const key of ['k','f','Enter','Home','End','Dead','Process','Unidentified'])
    press({key,metaKey:true})
  for(const key of ['Enter','Tab','ArrowLeft','Backspace']) press({key,shiftKey:true})
  events.pointerdown(pointer)
  events.compositionstart()
  press({key:'c',ctrlKey:true})
  events.blur()
  events.pointerup({...pointer,clientX:140})
  assert.deepEqual(received,[])
  press({key:'a',ctrlKey:true})
  assert.deepEqual(received,[['beforeinput','\x01']])
})

test('Mac editor handles physical Control, forward deletion, selection and line boundaries',()=>{
  const {document,events} = page()
  const keys=[]
  const style={height:'17.5px',left:'50px',top:'448.062px'}
  const target=document.activeElement={matches:()=>true,style,dispatchEvent:e=>{
    if (e.type!=='keydown') return
    keys.push([e.key,!!e.metaKey,!!e.shiftKey])
    if (e.key==='Home') style.left='10px'
    if (e.key==='End') style.left='100px'
  }}
  function press(key,opts={ctrlKey:true}) {
    keys.length=0
    events.keydown({target,isTrusted:true,key,preventDefault(){},stopImmediatePropagation(){},...opts})
    return keys
  }
  for (const [key,name] of Object.entries({a:'Home',b:'ArrowLeft',f:'ArrowRight',p:'ArrowUp',
    n:'ArrowDown',h:'Backspace',d:'Delete'})) assert.deepEqual(press(key),[[name,false,false]])
  assert.deepEqual(press('w'),[['Backspace',true,false]])
  assert.deepEqual(press('Delete',{altKey:true}),[['Delete',true,false]])
  const end=[['Home',false,true],['End',false,true]]
  assert.deepEqual(press('Delete',{metaKey:true}),[...end,['Delete',false,false]])
  assert.deepEqual(press('k'),end)
  assert.deepEqual(press('u'),[['Home',false,true],['Backspace',false,false]])
  press('f',{ctrlKey:true,shiftKey:true})
  assert.deepEqual(press('Delete',{altKey:true}),[['Delete',false,false]])
  press('a',{metaKey:true,code:'KeyA'})
  events.blur()
  assert.deepEqual(press('Delete',{altKey:true}),[['Delete',true,false]])
  for (const key of 'acvxz') assert.deepEqual(press(key,{metaKey:true}),[])
})

test('Antigravity shows Gemini weekly in the sidebar on load and refresh',async()=>{
  const codex = {provider:'codex',windows:[{name:'Weekly',used:32}]}
  const gemini = 'Gemini Models', other = 'Claude and GPT models'
  for (const used of [0,23,100]) {
    const windows = [
      {name:'5 hours',group:other,used:0},
      {name:'Weekly',group:other,used:0},
      {name:'5 hours',group:gemini,used:98},
      {name:'Weekly',group:gemini,used,resetsAt:'2026-12-28T12:31:29.000Z'}
    ]
    const data = {accounts:[codex,{provider:'agy',id:'agy:1',windows}]}
    const {window} = page('Linux',{fetch:async()=>Response.json(data)})
    for (const input of ['/api/quotas',new Request('https://example.test/api/quotas/refresh?t=1',{method:'POST'})]) {
      const {accounts} = await (await window.fetch(input)).json()
      assert.deepEqual(accounts[0],codex)
      const rows = accounts[1].windows
      assert.deepEqual(rows.map(w=>w.name),['Claude/GPT · 5h','Claude/GPT · 7d','Gemini · 5h','Gemini Weekly'])
      assert.equal(rows.filter(w=>!w.name.includes(' · ')).length,1)
      assert.deepEqual(rows.map(({name,...rest})=>rest),windows.map(({name,group,...rest})=>rest))
    }
  }
})

test('only local visible quota reads trigger refresh, including on return to the tab',async()=>{
  const base = 'https://example.test/editor/proxy/23002/'
  const calls = []
  const {window,events,document} = page('Linux',{fetch:async(input,init)=>{
    const req = new Request(input,init)
    calls.push([req.method,req.url.slice(base.length)])
    return Response.json({accounts:[]})
  }})
  events.visibilitychange() // The user may have turned the feature off.
  await window.fetch('/api/quotas')
  await window.fetch(new Request('https://example.test/api/quotas'))
  document.hidden = true
  events.visibilitychange()
  await window.fetch('/api/quotas')
  document.hidden = false
  events.visibilitychange()
  await window.fetch('/api/quotas?machine=other')
  await window.fetch('/api/quotas/refresh',{method:'POST'})
  assert.deepEqual(calls,[
    ['POST','api/alma-web/quotas/open'],['POST','api/alma-web/quotas/poll'],
    ['GET','api/quotas'],['POST','api/alma-web/quotas/resume'],
    ['GET','api/quotas?machine=other'],['POST','api/quotas/refresh']
  ])
})

test('quota footer shows the last success, retains the date on stale results and adds no percentage',async()=>{
  const at = new Date(2020,0,4,5,6,7)
  const headers = {'X-Alma-Quota-At':String(at.getTime())}
  const data = {accounts:[{provider:'agy',windows:[{group:'Gemini Models',name:'Weekly',used:38}]}]}
  const {window} = page('Linux',{fetch:async()=>Response.json(data,{headers})})
  const windows = async()=>(await (await window.fetch('/api/quotas')).json()).accounts[0].windows
  assert.deepEqual(await windows(),[{name:'Gemini Weekly',used:38},{name:'上次刷新',text:'1/4 05:06:07'}])
  headers['X-Alma-Quota-Stale']='1'
  assert.deepEqual((await windows())[1],{name:'上次刷新 · 待重试',text:'1/4 05:06:07'})
  delete headers['X-Alma-Quota-At']
  assert.deepEqual((await windows())[1],{name:'刷新失败',text:'待重试'})
})

test('quota display leaves missing Gemini data, errors and unrelated APIs intact',async()=>{
  const data = {accounts:[{provider:'agy',windows:[{group:'Gemini Models',name:'5 hours',used:43}]}]}
  for (const original of [Response.json(data),new Response('expired',{status:401}),new Response('not json')]) {
    const {window} = page('Linux',{fetch:async()=>original})
    assert.equal(await window.fetch('/api/quotas'),original)
    assert.equal(await window.fetch('/api/acp/agy-usage'),original)
    assert.equal(original.bodyUsed,false)
  }
})

test('Herdr seeds Personal once without changing other launch options or later choices',async()=>{
  const key = 'alma-native:ui-prefs.json'
  const prefs = {'herdr.launch.codex':{account:'old',effort:'high'},'herdr.launch.agy':{model:'other'}}
  const data = new Map([[key,JSON.stringify(prefs)]])
  const localStorage = {getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)}
  const urls = []
  const personal = {agent:'codex',dir:'/home/demo/.local/share/codex-private/homes/personal',signed_in:true,id:'personal'}
  const load = async accounts => {
    page('Linux',{localStorage,fetch:url=>{
      urls.push(url)
      return {ok:true,json:async()=>({accounts})}
    }})
    await new Promise(resolve=>setImmediate(resolve))
  }
  await load([{...personal,name:'Personal',dir:'/other'},{...personal,signed_in:false}])
  assert.deepEqual(JSON.parse(data.get(key)),prefs)
  await load([personal])
  prefs['herdr.launch.codex'].account = 'personal'
  assert.deepEqual(JSON.parse(data.get(key)),prefs)
  prefs['herdr.launch.codex'].account = 'company'
  data.set(key,JSON.stringify(prefs))
  await load([personal])
  assert.deepEqual(JSON.parse(data.get(key)),prefs)
  assert.deepEqual(urls,Array(2).fill('https://example.test/editor/proxy/23002/api/herdr/accounts'))
})

test('Codex output URLs keep the proxy prefix and filename',()=>{
  const {window} = page()
  const out = new URL(window.fetch('sandbox:/mnt/data/中文%20test.png'))
  assert.equal(out.pathname,'/editor/proxy/23002/api/herdr/file')
  assert.equal(out.searchParams.get('path'),'/mnt/data/中文 test.png')
  assert.equal(window.fetch(out.href),out.href)
  assert.equal(window.fetch('sandbox:/other/image.png'),'sandbox:/other/image.png')
  assert.equal(window.fetch('https://example.org/ok.png'),'https://example.org/ok.png')
})

test('Mac deletion in the chat editor respects the caret, selection, IME and terminal',()=>{
  const {events} = page()
  const style = {height:'19.5px',top:'640px',left:'577px'}
  const keys = []
  const target = {matches:()=>true,style,dispatchEvent:e=>{
    if(e.type==='keydown') {
      keys.push([e.key,!!e.metaKey,!!e.shiftKey])
      if(e.key==='Home') style.left='450px'
    }
  }}
  const press = options=>{
    keys.length=0
    events.keydown({target,isTrusted:true,key:'Backspace',altKey:false,metaKey:true,
      preventDefault(){},stopImmediatePropagation(){},...options})
    return keys
  }
  assert.deepEqual(press(),[['Home',false,true],['Backspace',false,false]])
  assert.deepEqual(press(),[['Home',false,true]])
  assert.deepEqual(press({altKey:true,metaKey:false}),[['Backspace',true,false]])
  press({key:'ArrowLeft',shiftKey:true,metaKey:false})
  assert.deepEqual(press(),[['Backspace',false,false]])
  events.compositionstart()
  assert.deepEqual(press(),[])
  events.compositionend()
  assert.deepEqual(press({isComposing:true}),[])
  assert.deepEqual(press({metaKey:false}),[])
  style.height='16px'
  assert.deepEqual(press(),[])
  page('Linux').events.keydown({target,key:'Backspace',altKey:true,isTrusted:true})
  assert.deepEqual(keys,[])
})

test('Mac arrows translate line, word and document movement and preserve Shift',()=>{
  const {events} = page()
  const style = {height:'19.5px',top:'630px',left:'500px'}
  const keys = []
  const target = {matches:()=>true,style,dispatchEvent:e=>{
    if (e.type==='keydown') keys.push([e.key,e.keyCode,!!e.metaKey,!!e.shiftKey])
  }}
  function move(key,opts={}) {
    keys.length=0
    let canceled=false
    events.keydown({target,isTrusted:true,key,metaKey:true,altKey:false,
      preventDefault(){canceled=true},stopImmediatePropagation(){},...opts})
    assert.equal(canceled,keys.length>0)
    return keys
  }
  for(const shiftKey of [false,true]){
    const option={metaKey:false,altKey:true,shiftKey}
    assert.deepEqual(move('ArrowLeft',{shiftKey}),[['Home',36,false,shiftKey]])
    assert.deepEqual(move('ArrowRight',{shiftKey}),[['Home',36,false,shiftKey],['End',35,false,shiftKey]])
    assert.deepEqual(move('ArrowUp',{shiftKey}),[['Home',36,true,shiftKey]])
    assert.deepEqual(move('ArrowDown',{shiftKey}),[['End',35,true,shiftKey]])
    assert.deepEqual(move('ArrowLeft',option),[['ArrowLeft',37,true,shiftKey]])
    assert.deepEqual(move('ArrowRight',option),[['ArrowRight',39,true,shiftKey]])
    // This caret cannot move past the beginning/end of its field.
    assert.deepEqual(move('ArrowUp',option).map(k=>k[0]),['Home','ArrowLeft'])
    assert.deepEqual(move('ArrowDown',option).map(k=>k[0]),['End','ArrowRight'])
  }
  for (const opts of [{metaKey:false},{altKey:true},{ctrlKey:true},{isTrusted:false},
    {isComposing:true},{defaultPrevented:true},{keyCode:229}]) {
    assert.deepEqual(move('ArrowLeft',opts),[])
  }
  style.height='16px'
  assert.deepEqual(move('ArrowRight'),[])
})

test('Option follows a paragraph across soft wraps, Command stays on the visual line',()=>{
  const {events} = page()
  // "a\nbcdefg\nh", wrapped between d and e.
  const rows = [[0,1],[2,4],[5,8],[9,10]]
  // At offset 5, Alma can draw the caret on either side of the wrap.
  let caret, trailing
  const target = {
    matches:()=>true,
    style:{
      height:'19.5px',
      get top(){return trailing ? '20px' : rows.findIndex(([a,b])=>a<=caret && caret<=b)*20+'px'},
      get left(){return trailing ? '24px' : (caret-rows.find(([a,b])=>a<=caret && caret<=b)[0])*8+'px'}
    },
    dispatchEvent(e){
      if(e.type!=='keydown')return
      const [a,b]=rows.find(([a,b])=>a<=caret && caret<=b)
      if(e.key==='ArrowLeft' && caret===5 && !trailing){trailing=true;return}
      trailing=false
      if(e.key==='Home')caret=a
      if(e.key==='End')caret=b===4 ? 5 : b
      if(e.key==='ArrowLeft')caret=Math.max(0,caret-1)
      if(e.key==='ArrowRight')caret=Math.min(10,caret+1)
    }
  }
  function move(from,key,metaKey=false,atEnd=false){
    caret=from
    trailing=atEnd
    events.keydown({target,isTrusted:true,key,metaKey,altKey:!metaKey,
      preventDefault(){},stopImmediatePropagation(){}})
    return caret
  }
  assert.equal(move(3,'ArrowRight',true),5)
  assert.equal(trailing,true)
  assert.equal(move(5,'ArrowLeft',true,true),2)
  assert.equal(move(7,'ArrowLeft',true),5)
  assert.equal(move(3,'ArrowDown'),8)
  assert.equal(move(7,'ArrowUp'),2)
  assert.equal(move(8,'ArrowDown'),10)
  assert.equal(move(2,'ArrowUp'),0)
})

test('uncached sandbox images require a matching assistant image, regular file and matching format',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'alma-linked-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const name='/mnt/data/mock image.png',file=path.join(root,'mock image.png')
  const markup='![menu](sandbox:/mnt/data/mock%20image.png)'
  const read=(text=markup,kind='assistant',pane='hc:t3',before=null)=>
    linkedImage(name,pane,before,root,async()=>[{kind,text}])
  fs.writeFileSync(file,'<html>invalid</html>')
  assert.equal(await read(),undefined)
  const png=Buffer.from('89504e470d0a1a0a0000000d49484452','hex')
  fs.writeFileSync(file,png)
  assert.deepEqual(await read(),{type:'image/png',data:png})
  for (const args of [[markup,'user'],[markup,'tool'],[markup.slice(1)],['plain '+name],
    [markup.replace('mock','other')],[markup,'assistant','remote'],[markup,'assistant','hc:t3','-1']])
    assert.equal(await read(...args),undefined)
  fs.renameSync(file,file+'.orig')
  fs.symlinkSync(file+'.orig',file)
  await assert.rejects(read(),{code:'ELOOP'})
})

function routeFixture(saved,platform='MacIntel') {
  let bookmark=saved
  const keys=[],frames=[],timers=[],seen={}
  const sessionStorage={
    getItem:()=>JSON.stringify(bookmark),
    setItem:(key,value)=>{bookmark=JSON.parse(value)},
    removeItem:()=>{bookmark=null}
  }
  const localStorage={getItem:k=>k==='alma-native:ui-prefs.json' ?
    JSON.stringify({'alma.herdr.activity.local':{seen}}) : '1'}
  class WebSocket {
    constructor(url) { this.url=url;this.readyState=1 }
    addEventListener(k,fn) { this[k]=fn }
    dispatchEvent(e) { this.message(e);this.replayed=JSON.parse(e.data) }
  }
  const {window,document,events}=page(platform,{sessionStorage,localStorage,WebSocket,
    requestAnimationFrame:f=>frames.push(f),setTimeout:f=>timers.push(f)})
  document.querySelector=()=>({dispatchEvent:e=>{if(e.type==='keydown') keys.push(e)}})
  const ws=new window.WebSocket('wss://example.test/ws/herdr?client=desktop&delta=1')
  function snapshot(rows) {
    const e={data:JSON.stringify({type:'snapshot',snapshot:{version:'herdr-core',panes:rows}})}
    ws.message(e)
    return JSON.parse(e.data).snapshot.panes
  }
  return {ws,events,seen,keys,snapshot,bookmark:()=>bookmark,fetch:window.fetch,
    flush(){while(frames.length) frames.shift()();while(timers.length) timers.shift()()}}
}
const rows=[
  {pane_id:'hc:t1',workspace_id:'w1',tab_id:'a',machine_id:'local',last_active:22},
  {pane_id:'hc:t2',workspace_id:'w2',tab_id:'b',machine_id:'local',last_active:11,
    agent_session:{kind:'id',value:'abc'}}
]
const chat='/api/herdr/chat?limit=60&pane=hc%3At2'
const saved={pane:'hc:t2',workspace:'w2',tab:'b',machine:'local',session:'abc',herdr:true}

test('reload restores one exact tab, ignores previews and returns the original snapshot after selection',()=>{
  const a=routeFixture(null)
  a.snapshot(rows)
  a.fetch(chat)
  a.fetch('/api/herdr/chat?limit=1&pane=hc%3At1')
  a.events.pagehide()
  assert.deepEqual(a.bookmark(),saved)
  for (const platform of ['MacIntel','Linux']) {
    const b=routeFixture(a.bookmark(),platform)
    const list=b.snapshot(rows)
    assert.equal(list.length,2)
    assert.ok(list[1].last_active>list[0].last_active)
    b.flush()
    assert.equal(b.keys.length,1)
    assert.equal(b.keys[0].metaKey,platform==='MacIntel')
    assert.equal(b.keys[0].ctrlKey,platform==='Linux')
    b.fetch(chat)
    b.flush()
    assert.deepEqual(b.ws.replayed.snapshot.panes,rows)
    b.snapshot(rows)
    b.flush()
    assert.equal(b.keys.length,1)
    b.seen['hc:t2']=44
    b.fetch(chat+'&since=2')
    b.events.pagehide()
    assert.equal(b.bookmark().herdr,false)
    assert.equal(a.bookmark().herdr,true)
    const home=routeFixture(b.bookmark())
    assert.ok(home.snapshot(rows)[1].last_active>22)
    home.flush()
    assert.equal(home.keys.length,0)
  }
})

test('restore skips recycled addresses, missing tabs, stale snapshots and user navigation',()=>{
  for(const changes of [{machine:'elsewhere'},{session:'expired'},{workspace:'gone'}]) {
    const b=routeFixture({...saved,...changes})
    assert.deepEqual(b.snapshot(rows),rows)
    b.flush()
    assert.equal(b.keys.length,0)
    assert.equal(b.bookmark(),null)
  }
  const b=routeFixture(saved)
  b.snapshot(rows)
  b.events.pointerdown({isTrusted:true})
  b.flush()
  assert.equal(b.keys.length,0)
  b.ws.message({data:JSON.stringify({type:'snapshot_delta',lists:{panes:{upsert:rows}}})})
  b.fetch(chat)
  b.flush()
  assert.equal(b.ws.replayed,undefined)
  const c=routeFixture(saved)
  c.snapshot([rows[0],{...rows[1],pane_id:'hc:t9'}])
  c.flush()
  assert.equal(c.keys.length,1)
})

test('local sandbox images include the current pane and history cursor only for local chats',()=>{
  const a=routeFixture(null)
  const url='sandbox:/mnt/data/test.png'
  a.fetch(chat)
  assert.equal(new URL(a.fetch(url)).searchParams.get('pane'),'hc:t2')
  a.fetch(chat+'&before=123')
  assert.equal(new URL(a.fetch(url)).searchParams.get('before'),'123')
  a.fetch(chat+'&machine=remote')
  assert.equal(new URL(a.fetch(url)).searchParams.has('pane'),false)
})
