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
  const navigator = {platform}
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
    window,document,URL,location,navigator,KeyboardEvent,Request,Response,
    MessageEvent:KeyboardEvent,InputEvent:KeyboardEvent,
    XMLHttpRequest:Element,HTMLAnchorElement:Element,HTMLImageElement:Element,HTMLMediaElement:Element
  })
  return {window,events,document,navigator}
}

function terminalPage(platform) {
  const {window,document,events,navigator} = page(platform,{almaHerdrTerminalFocused:true,devicePixelRatio:2,
    almaTerminalSelection:()=> 'selected'})
  const parentNode = {}
  const received = []
  document.removeEventListener = (key,fn)=>{
    assert.equal(events[key],fn)
    delete events[key]
  }
  document.execCommand = cmd=>{
    assert.equal(cmd,'copy')
    const ev = {clipboardData:{setData:(type,text)=>received.push([type,text])},
      preventDefault(){this.defaultPrevented=true},stopImmediatePropagation(){this.stopped=true}}
    events.copy(ev)
    assert.ok(ev.defaultPrevented && ev.stopped)
    return true
  }
  const t = document.activeElement = {matches:()=>true,parentNode,
    style:{height:'18px',top:'115px'},dispatchEvent:e=>received.push([e.type,e.data ?? e.key])}
  const press = opts=>events.keydown({target:t,key:'Backspace',metaKey:false,altKey:false,isTrusted:true,
    preventDefault(){this.defaultPrevented=true},stopImmediatePropagation(){this.stopped=true},...opts})
  const pointer = {target:{matches:()=>true,parentNode},pointerId:1,isTrusted:true,
    button:0,pointerType:'mouse',clientX:100,clientY:80}
  return {window,events,document,navigator,received,t,press,pointer}
}

test('MyGo focus routes Cmd+Backspace independently of caret pixels and screen sockets',()=>{
  const {window,t,press,received} = terminalPage('MacIntel')
  window.almaHerdrTerminalFocused = true
  t.style = {height:'16.5px',top:'181.75px'}
  press({metaKey:true})
  assert.deepEqual(received.splice(0),[['beforeinput','\x15']])

  // A chat editor now owns the shared textarea, with an aligned caret.
  window.almaHerdrTerminalFocused = false
  t.style = {height:'18px',top:'115px'}
  press({metaKey:true})
  assert.deepEqual(received.splice(0),[['keydown','Home'],['keyup','Home']])

  // An unknown focus must never turn editor shortcuts into terminal input.
  delete window.almaHerdrTerminalFocused
  press({metaKey:true})
  assert.deepEqual(received.splice(0),[['keydown','Home'],['keyup','Home']])
  window.almaHerdrTerminalFocused = true
  t.style.height = '16px'
  press({metaKey:true})
  press({metaKey:true,isComposing:true})
  assert.deepEqual(received,[['beforeinput','\x15']])
})

test('A drag can focus and copy from a terminal without an open screen socket',()=>{
  const {window,events,received,pointer} = terminalPage('MacIntel')
  window.almaHerdrTerminalFocused = false
  events.pointerdown(pointer)
  window.almaHerdrTerminalFocused = true
  events.pointerup({...pointer,clientX:150})
  assert.deepEqual(received,[['text/plain','selected']])
})

test('Terminal requests native copy only after a left-button drag and never sends Ctrl+C',()=>{
  const {window,events,received,t,pointer} = terminalPage('MacIntel')
  const up = {...pointer,clientX:150}
  events.pointerdown(pointer);events.pointerup(pointer)
  events.pointerdown(pointer);events.pointercancel();events.pointerup(up)
  events.pointerdown({...pointer,button:2});events.pointerup(up)
  events.pointerdown(pointer);events.pointerup({...up,pointerId:2})
  window.almaHerdrTerminalFocused = false
  events.pointerdown(pointer);events.pointerup(up)
  window.almaHerdrTerminalFocused = true
  assert.deepEqual(received,[])
  events.pointerdown(pointer);events.pointerup(up)
  window.almaHerdrTerminalFocused = false
  events.pointerdown(pointer);events.pointerup(up)
  assert.deepEqual(received,[['text/plain','selected']])
})

test('Terminal modified Backspace uses the text queue at multiple font sizes, skipping IME',()=>{
  const {events,received,t,press} = terminalPage('MacIntel')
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

test('F5 stays with a terminal or a retryable turn and otherwise reloads normally',()=>{
  const {window,press,received} = terminalPage('MacIntel')
  function reloadBlocked(opts={}) {
    let blocked = false
    press({key:'F5',preventDefault(){blocked=true},stopImmediatePropagation(){assert.fail('MyGo lost F5')},...opts})
    return blocked
  }
  assert.equal(reloadBlocked(),true)
  for (const opts of [{shiftKey:true},{ctrlKey:true},{metaKey:true},{altKey:true},{isComposing:true}])
    assert.equal(reloadBlocked(opts),false)
  window.almaHerdrTerminalFocused = false
  assert.equal(reloadBlocked(),false)
  window.almaWebRetryF5 = true
  assert.equal(reloadBlocked(),true)
  assert.deepEqual(received,[])
})

test('Cmd+C copies the current terminal selection synchronously, never the previous clipboard',()=>{
  const {window,events,received,press,pointer} = terminalPage('MacIntel')
  events.pointerdown(pointer)
  events.pointerup({...pointer,clientX:150})
  window.almaTerminalSelection = ()=> '中文\nsecond line'
  press({key:'c',metaKey:true})
  assert.equal(events.copy,undefined)
  window.almaTerminalSelection = ()=> ''
  press({key:'c',metaKey:true})
  assert.deepEqual(received,[['text/plain','selected'],['text/plain','中文\nsecond line']])
})

test('Codex status can copy during Enter without reading the mouse selection',()=>{
  const {document,window,received,events} = terminalPage('MacIntel')
  assert.equal(window.almaCopyTerminalText('session-id'),true)
  assert.deepEqual(received,[['text/plain','session-id']])
  assert.equal(events.copy,undefined)
  document.execCommand = ()=>false
  assert.equal(window.almaCopyTerminalText('session-id'),false)
  assert.equal(events.copy,undefined)
})

test('Terminal falls back to the Clipboard API if the browser disables execCommand',()=>{
  const {document,navigator,events,press,received} = terminalPage('MacIntel')
  document.execCommand = ()=>{throw Error('blocked')}
  navigator.clipboard = {writeText:async text=>received.push(text)}
  press({key:'c',metaKey:true})
  assert.equal(events.copy,undefined)
  assert.deepEqual(received,['selected'])
})

test('Terminal copy is independent of interrupt and browser paste retains its default action',()=>{
  const {press,received} = terminalPage('MacIntel')
  press({key:'c',metaKey:true})
  press({key:'c',ctrlKey:true})
  assert.deepEqual(received,[['text/plain','selected'],['beforeinput','\x03']])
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
  assert.deepEqual(linux.received,[['text/plain','selected']])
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

test('Antigravity preserves native quota groups and windows on load and refresh',async()=>{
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
      assert.deepEqual(accounts[1].windows,windows)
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
  assert.deepEqual(await windows(),[...data.accounts[0].windows,{name:'上次刷新',text:'1/4 05:06:07'}])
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

test('local sandbox images include the current pane and history cursor only for local chats',()=>{
  const {window:a}=page()
  const chat='/api/herdr/chat?limit=60&pane=hc%3At2'
  const url='sandbox:/mnt/data/test.png'
  a.fetch(chat)
  assert.equal(new URL(a.fetch(url)).searchParams.get('pane'),'hc:t2')
  a.fetch(chat+'&before=123')
  assert.equal(new URL(a.fetch(url)).searchParams.get('before'),'123')
  a.fetch(chat+'&machine=remote')
  assert.equal(new URL(a.fetch(url)).searchParams.has('pane'),false)
})
