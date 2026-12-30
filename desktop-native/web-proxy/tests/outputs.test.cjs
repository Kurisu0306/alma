'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm')
const fs=require('node:fs')
const links=require('../output-links.cjs')()
const {contains,openFile}=require('../output-files.cjs')
const report='/mnt/data/report.md', project='/projects/sample', photo=project+'/outputs/示例 1.png'
const reply={kind:'assistant',text:'[报告](sandbox:'+report+')'}
const receipt={kind:'tool',tool:{name:'Bash',id:'a',done:true,
  input:{command:'/home/test/.local/bin/alma send photo "'+photo+'"'},
  result:'Command exited with code 0.\n\nCommand output:\n✅ Sent '+photo+' to the user: it shows in their Alma chat as a file they can open.'}}

test('local output paths require explicit file references',()=>{
  assert.ok(contains([reply],report))
  assert.ok(contains([{kind:'assistant',text:'[图](file://'+encodeURI(photo)+')'}],photo))
  assert.ok(contains([{kind:'assistant',text:'![图]('+photo+')'}],photo))
  for (const p of ['file://server'+report,'https://host'+report,'/mnt/data/sub/a.md',
    '/mnt/data/%2E%2E/key.txt','/mnt/data/.priv.md','/mnt/data/abc%00.md','/mnt/data/test.svg',
    project+'/private.json',project+'/outputs/.secrets/key.txt']) assert.equal(links.resolve(p),undefined)
  for (const item of [{...reply,kind:'user'},{...reply,kind:'tool'},{...reply,text:report},
    {...reply,text:'~~~\n'+reply.text+'\n~~~'}]) assert.equal(contains([item],report),false)
})
test('Alma Herdr receipts must match a successful send and destination',()=>{
  assert.ok(contains([receipt],photo))
  for (const extra of [{exit_code:1},{done:false},{result:''},{input:{command:'cat "' +photo+'"'}},
    {input:{command:'alma send photo --chat 123 "'+photo+'"'}},{input:{command:'alma send photo /mnt/data/other.png'}}])
    assert.equal(contains([{kind:'tool',tool:{...receipt.tool,...extra}}],photo),false)
})
test('reader verifies the local pane, page, workspace and file before streaming',async()=>{
  const read=async(params,folder=project,page=[receipt])=>openFile(new URLSearchParams({path:photo,pane:'hc:t7',before:'15',...params}),
    async(p,b)=>{assert.equal(p,'hc:t7');assert.equal(b,'15');return page},async()=>folder,()=>assert.fail('unauthorized open'))
  for(const params of [{machine:'m'},{computer:'remote'},{pane:'t7'},{before:'../'},{path:report}])
    assert.equal(await read(params),undefined)
  assert.equal(await read({},project+'2'),undefined)
  assert.equal(await read({},'/projects'),undefined)
  assert.equal(await read({},project,[]),undefined)
  let closed=false
  assert.equal(await openFile(new URLSearchParams({pane:'hc:t7',path:report}),async()=>[reply],null,
    async()=>({stat:()=>({isFile:()=>true,nlink:2}),close(){closed=true}})),undefined)
  assert.ok(closed)
})
function client(window={}) {
  const factory=vm.runInNewContext('('+fs.readFileSync(require.resolve('../output-client.js'),'utf8')+')',
    {URL,Response,AbortSignal,location:new URL('https://example.test/ide/23002/'),window})
  return factory(links)
}
test('client uses subpath, retains page, user text, and handles receipt-only messages',async()=>{
  const c=client()
  const user={...reply,kind:'user'}
  const feed=async(items,params={})=>(await (await c.chat(Response.json({page:{end:456,items}}),
    new URLSearchParams({pane:'hc:t7',limit:'60',...params}))).json()).page.items
  for (const q of [{limit:1},{machine:'remote'}]) assert.deepEqual(await feed([reply],q),[reply])
  const rows=await feed([user,reply,receipt,{kind:'assistant',text:'已发送。'}])
  assert.deepEqual(rows[0],user)
  assert.ok(rows[1].text.includes('https://example.test/ide/23002/api/alma-web/output?pane=hc%3At7&path=%2Fmnt%2Fdata%2Freport.md&before=456'))
  assert.match(rows[1].text,/^\[报告 · report\.md\]\([^)]+before=456&preview=1\)  \[↓ MD\]\([^)]+before=456\)/)
  assert.match(rows[3].text,/!\[示例 1.png\]/)
  const list=Array.from({length:6},(_,i)=>'- [图](file://'+photo.replace('1',i)+')').join('\n')
  const res=await feed([receipt,{kind:'assistant',text:list}],{before:'456'})
  assert.equal(res[1].text.match(/!\[/g).length,4)
  assert.equal(res[1].text.match(/查看原图/g).length,6)
  assert.doesNotMatch(res[1].text,/Alma ·/)
  const ws=new EventTarget()
  c.socket(ws,new URL('wss://example.test/ws/herdr/chat?pane=hc%3At7'))
  const e=new MessageEvent('message',{data:JSON.stringify({item:reply})})
  ws.dispatchEvent(e)
  assert.match(JSON.parse(e.data).item.text,/↓ MD/)
})

const html='/tmp/demo-test.html'
const widget={kind:'tool',tool:{name:'Bash',id:'w',done:true,
  input:{command:'echo prepared\nalma send widget "'+html+'" "demo"\nalma send photo "'+photo+'"'},
  result:'✅ Sent '+html+' to the user: their Alma chat draws it as a live widget.\r\n'+receipt.tool.result}}
test('only a matching send receipt permits temporary widgets; no directory access',async()=>{
  assert.ok(contains([widget],html))
  assert.ok(contains([widget],photo))
  assert.equal(links.resolve(html),undefined)
  assert.equal(links.resolve('/tmp/sub/test.html',true),undefined)
  assert.ok(!contains([{kind:'assistant',text:'[test](file://'+html+')'}],html))
  assert.ok(!contains([{...widget,tool:{...widget.tool,input:{command:'echo '+html}}}],html))
  assert.ok(!contains([{...widget,tool:{...widget.tool,result:'missing'}}],html))
  const c=client()
  const resp=await c.chat(Response.json({page:{items:[widget,{kind:'assistant',text:'Sent'}],end:9}}),new URLSearchParams({pane:'hc:t7',limit:60}))
  const rows=(await resp.json()).page.items
  assert.equal(rows[0].tool.input.command,widget.tool.input.command)
  assert.match(rows[1].text,/打开交互预览.*preview=1/)
  assert.match(rows[1].text,/下载 HTML/)
  assert.match(rows[1].text,/示例 1.png/)
  assert.match(widget.tool.result,/live widget/)
})
test('WASM reads are scoped to active local files; switching panes removes access',async()=>{
  const fs={constants:{O_WRONLY:-1},stat:(file,cb)=>cb('original')}
  const calls=[]
  const c=client({fs,fetch:async url=>{
    calls.push(url)
    return url.includes('index=1')?Response.json([{file:report,size:4,mtime:77},{file:'/unrelated.txt',size:8,mtime:22}]):
      new Response('demo',{headers:{'Content-Length':'4'}})
  }})
  const pane={pane:'hc:t7',limit:60}
  await c.chat(Response.json({page:{items:[reply],end:12}}),new URLSearchParams(pane))
  const call=(fn,...args)=>new Promise((resolve,reject)=>fs[fn](...args,(e,v)=>e?reject(e):resolve(v)))
  assert.equal((await call('stat',report)).size,4)
  await assert.rejects(call('stat','/unrelated.txt'),e=>e==='original')
  await assert.rejects(call('open',report,1,0),e=>e.code==='ENOENT')
  assert.equal(calls.length,1)
  const fd=await call('open',report,0,0)
  const b=Buffer.alloc(4)
  assert.equal(await call('read',fd,b,0,2,null),2)
  assert.equal(await call('read',fd,b,2,2,null),2)
  assert.equal(b.toString(),'demo')
  await call('close',fd)
  assert.ok(calls[1].endsWith('before=12&preview=1'))
  assert.ok(c.fileURL(new URLSearchParams({path:report}),true))
  assert.equal(c.fileURL(new URLSearchParams({path:report,machine:'remote'}),true),undefined)
  await c.chat(Response.json({page:{items:[]}}),new URLSearchParams({...pane,pane:'hc:t8'}))
  await assert.rejects(call('stat',report),e=>e==='original')
})
test('only truncated trees are completed, without overwriting existing files',async()=>{
  const c=client({fetch:async()=>Response.json([{file:photo,size:123,mtime:77}])})
  await c.chat(Response.json({page:{items:[receipt]}}),new URLSearchParams({pane:'hc:t7',limit:60}))
  const o={files:[{type:'directory',name:'outputs',path:'outputs',children:[]}],workspacePath:project,truncated:true}
  const tree=async(obj,q={})=>(await (await c.tree(Response.json(obj),new URLSearchParams(q))).json()).files[0].children
  assert.equal((await tree({...o,truncated:false})).length,0)
  assert.equal((await tree({...o,workspacePath:project+'s'})).length,0)
  assert.equal((await tree(o,{depth:1})).length,0)
  const children=await tree(o)
  assert.equal(children[0].name,'示例 1.png')
  assert.equal(children[0].path,'outputs/示例 1.png')
  o.files[0].children=[{...children[0],size:121}]
  assert.deepEqual(await tree(o),o.files[0].children)
})

test('verified downloads retain native destinations outside code blocks and deduplicate',async()=>{
  const c=client({fetch:async()=>Response.json([{file:report,size:4,mtime:77},{file:photo,size:15,mtime:56}])})
  const code='~~~js\n'+reply.text+'\n~~~'
  const q=new URLSearchParams({pane:'hc:t7',limit:60})
  const source=[reply.text,reply.text,'![图]('+encodeURI(photo)+')','[失效](sandbox:/mnt/data/missing.md)',code].join('\n\n')
  const r=await c.chat(Response.json({page:{items:[{kind:'assistant',text:source}],end:85}}),q)
  const text=(await r.json()).page.items[0].text
  assert.equal(text.split('[]('+report+')').length,2)
  assert.ok(text.endsWith(code))
  assert.ok(text.includes('[](file://'+encodeURI(photo)+')'))
  assert.equal(text.match(/!\[/g).length,1)
  assert.ok(!text.includes('[](/mnt/data/missing.md)'))
  assert.match(text,/before=85&preview=1/)
})
const output='https://example.test/ide/23002/api/alma-web/output?pane=hc%3At43&path='+encodeURIComponent(photo)+'&before=123'
const linked=url=>({kind:'assistant',text:'[画廊]('+url+')'})
async function deliver(c,items) {
  const r=await c.chat(Response.json({page:{items,end:999}}),new URLSearchParams({pane:'hc:t7',limit:60}))
  return (await r.json()).page.items
}
test('shared links keep the original pane and cursor without importing siblings or adding tree entries',async()=>{
  const calls=[]
  const c=client({fetch:async u=>{
    calls.push(u)
    return Response.json([{file:photo,size:123,mtime:77},{file:report,size:4,mtime:88}])
  }})
  const source=linked(output+'&preview=1')
  assert.equal(contains([source],photo),false)
  const rows=await deliver(c,[{...source,text:source.text+' '+linked(output).text}])
  assert.ok(rows[0].text.startsWith(source.text))
  assert.equal(rows[0].text.split('[](file://'+encodeURI(photo)+')').length,2)
  assert.deepEqual(calls,['https://example.test/ide/23002/api/alma-web/output?pane=hc%3At43&index=1&before=123'])
  const target=c.fileURL(new URLSearchParams({path:photo}),true)
  assert.equal(new URL(target).searchParams.get('path'),photo)
  assert.equal(new URL(target).searchParams.get('pane'),'hc:t43')
  assert.equal(new URL(target).searchParams.get('before'),'123')
  assert.equal(c.fileURL(new URLSearchParams({path:report}),true),undefined)
  const tree={files:[],truncated:true,workspacePath:project}
  assert.deepEqual(await (await c.tree(Response.json(tree),new URLSearchParams())).json(),tree)
})
test('other origins, malformed URLs, unconfirmed references and non-assistant links cannot create cards',async()=>{
  const calls=[]
  const c=client({fetch:async u=>{calls.push(u);return Response.json([])}})
  const bad=[output.replace('example.test','example.test.invalid'),output.replace('/ide/23002/','/ide/23003/'),
    output.replace('example.test','person@example.test'),output.replace('hc%3At43','remote'),
    output+'#abc',output+'&machine=1',output+'&preview=0',output+'&before=222',output+'x',output+'&path=x']
  const items=[...bad.map(linked),{...linked(output),kind:'user'},{kind:'assistant',text:'~~~\n'+linked(output).text+'\n~~~'}]
  assert.deepEqual(await deliver(c,items),items)
  assert.equal(calls.length,0)
  assert.deepEqual(await deliver(c,[linked(output)]),[linked(output)])
  assert.equal(calls.length,1)
  assert.equal(c.fileURL(new URLSearchParams({path:photo}),true),undefined)
})

test('the browser reads decoded Markdown bytes without relying on proxy content-length',async()=>{
  for (const headers of [{},{'content-encoding':'gzip','content-length':'24'}]) {
    const fs={constants:{O_WRONLY:-1}}
    const c=client({fs,fetch:async url=>url.includes('index=1')?
      Response.json([{file:report,size:4,mtime:80}]):new Response('text',{headers})})
    await deliver(c,[reply])
    const call=(fn,...args)=>new Promise((resolve,reject)=>fs[fn](...args,(e,v)=>e?reject(e):resolve(v)))
    const fd=await call('open',report,0,0)
    const data=Buffer.alloc(4)
    assert.equal(await call('read',fd,data,0,4,null),4)
    assert.equal(data.toString(),'text')
    await call('close',fd)
  }
})
test('an HTML double click uses the exact verified path and releases the opener',async()=>{
  const opened=[]
  const tab={opener:true,location:{replace:u=>opened.push(u)}}
  const c=client({open:()=>tab,fetch:async()=>Response.json([{file:html,size:100,widget:true,mtime:30}])})
  await deliver(c,[widget])
  assert.equal(c.openHTML('/tmp/other.html'),false)
  assert.equal(c.openHTML(html),true)
  assert.equal(tab.opener,null)
  assert.equal(opened.length,1)
  assert.equal(new URL(opened[0]).searchParams.get('path'),html)
  assert.equal(new URL(opened[0]).searchParams.get('preview'),'1')
  await c.chat(Response.json({page:{items:[]}}),new URLSearchParams({pane:'hc:t9',limit:60}))
  assert.equal(c.openHTML(html),false)
})

const {history:outputHistory}=require('../output-files.cjs')
const webBase=new URL('https://example.test/ide/23002/')
function query(extra={}) {
  return new URLSearchParams({pane:'hc:t7',session:'first',...extra})
}
const transcript=(start,end,items)=>({session_id:'first',page:{start,end,items}})
const checked=async()=>({size:15,mtime:17,handle:{async close(){}}})

test('history finds older files behind an empty chat viewport and retains their source page',async()=>{
  const pages=[transcript(25,51,[{...reply,kind:'user'}]),transcript(10,25,[reply,linked(output)]),
    transcript(0,10,[reply,linked(output),linked(output.replace('example.test','another.test'))])]
  const order=[]
  const read=async(pane,before)=>{
    order.push([pane,before])
    if (pane==='hc:t43') return transcript(0,123,[receipt,reply])
    return pages.shift()
  }
  const data=await outputHistory(query(),webBase,read,checked)
  assert.deepEqual(order,[['hc:t7',null],['hc:t7',25],['hc:t7',10],['hc:t43','123']])
  assert.equal(data.next,0)
  assert.deepEqual(data.rows.map(x=>[x.file,x.source,x.before,x.linked]),
    [[report,'hc:t7',25,false],[photo,'hc:t43','123',true]])
})
test('history refuses session recycling, stalled cursors and remote panes',async()=>{
  for (const extra of [{session:'other'},{machine:'remote'},{before:'no'},{before:'9'}]) {
    const result=await outputHistory(query(extra),webBase,async()=>transcript(9,10,[reply]),checked)
    assert.equal(result,undefined)
  }
  const data=await outputHistory(query(),webBase,async()=>transcript(0,80,[reply]),async()=>undefined)
  assert.deepEqual(data.rows,[])
})
test('the native list loads on demand, handles continuation, and resets on a new session',async()=>{
  const calls=[]
  const c=client({fs:{constants:{O_WRONLY:-1}},fetch:async u=>{
    const q=new URL(u).searchParams
    calls.push(q.get('before'))
    const rows=q.has('before')?[{file:report,before:23,source:'hc:t7',mtime:414,size:25}]:[]
    return Response.json({session:q.get('session'),rows,next:q.has('before')?0:23})
  }})
  const show=async id=>c.chat(Response.json({...transcript(98,125,[{kind:'assistant',text:'done'}]),session_id:id}),
    new URLSearchParams({pane:'hc:t7',limit:60}))
  const result=await show('first')
  assert.equal((await result.json()).page.items[0].text,'done')
  assert.equal(calls.length,0)
  assert.equal(c.history('hc:t7',0),'loading')
  assert.equal(c.history('hc:t7',0),'loading')
  await new Promise(resolve=>setImmediate(resolve))
  const index=JSON.parse(c.history('hc:t7',0))
  assert.deepEqual(index.rows,[{file:report,mtime:414}])
  assert.equal(c.history('hc:t7',index.revision),'same')
  assert.deepEqual(calls,[null,'23'])
  assert.equal(new URL(c.fileURL(new URLSearchParams({path:report}),true)).searchParams.get('before'),'23')
  assert.equal(c.history('hc:t8',0),'')
  await show('second')
  assert.equal(c.fileURL(new URLSearchParams({path:report}),true),undefined)
  assert.equal(c.history('hc:t7',index.revision),'loading')
})

test('a delayed chat or history page cannot restore a recycled pane’s old files',async()=>{
  for (const extra of [{},{before:75}]) {
    const c=client({fetch:async()=>Response.json([{file:report,size:4,mtime:50},{file:photo,size:12,mtime:60}])})
    const show=(res,params={})=>c.chat(res,new URLSearchParams({pane:'hc:t7',limit:60,...params}))
    await show(Response.json(transcript(75,98,[])))
    let finish
    const old=show(new Promise(resolve=>{finish=resolve}),extra)
    await show(Response.json({session_id:'second',page:{end:45,items:[receipt]}}))
    finish(Response.json(transcript(50,75,[reply])))
    await old
    assert.equal(c.fileURL(new URLSearchParams({path:report}),true),undefined)
    assert.equal(new URL(c.fileURL(new URLSearchParams({path:photo}),true)).searchParams.get('before'),'45')
  }
})

test('a preview still loading when a pane switches sessions cannot open in the new one',async()=>{
  const fs={constants:{O_WRONLY:-1}}
  let finish
  const c=client({fs,fetch:async url=>url.includes('index=1')?
    Response.json([{file:report,size:4,mtime:50}]):new Promise(resolve=>{finish=resolve})})
  const q=new URLSearchParams({pane:'hc:t7',limit:60})
  await c.chat(Response.json(transcript(75,98,[reply])),q)
  const opened=new Promise(resolve=>fs.open(report,0,0,(err,fd)=>resolve(err?.code||fd)))
  await c.chat(Response.json({session_id:'second',page:{end:45,items:[]}}),q)
  finish(new Response('demo'))
  assert.equal(await opened,'ENOENT')
})

test('only a cold local Codex page with missing model information asks the gateway',async()=>{
  const session='12345678-1234-1234-1234-123456789abc'
  let calls=0
  const c=client({fetch:async url=>{
    calls++
    assert.equal(String(url),'https://example.test/ide/23002/api/alma-web/codex-model?pane=hc%3At7&session='+session)
    return Response.json({model:'example',effort:'xhigh'})
  }})
  const feed=async(params={},settings={},file='/sessions/rollout-date-'+session+'.jsonl')=>{
    const resp=await c.chat(Response.json({session_id:session,file,settings:settings===null?null:{model:null,effort:null,contextTokens:169530,...settings},page:{end:3000000,items:[]}}),
      new URLSearchParams({pane:'hc:t7',limit:'60',...params}))
    return (await resp.json()).settings
  }
  assert.deepEqual(await feed(),{model:'example',effort:'xhigh',contextTokens:169530})
  for(const q of [{machine:'other'},{computer:'other'},{limit:1},{before:45},{since:1}])
    assert.equal((await feed(q)).model,null)
  assert.equal((await feed({}, {}, '/session/other.jsonl')).model,null)
  assert.equal((await feed({},{model:'new'})).model,'new')
  assert.deepEqual(await feed({},null),{model:'example',effort:'xhigh'})
  assert.equal(calls,2)
})

test('a delayed Codex lookup cannot populate a replacement session or block its outputs',async()=>{
  const started=Promise.withResolvers(), lookup=Promise.withResolvers()
  const c=client({fetch:url=>{
    if (!String(url).includes('/codex-model?')) return Promise.resolve(Response.json([]))
    started.resolve()
    return lookup.promise
  }})
  const query=new URLSearchParams({pane:'hc:t7',limit:'60'})
  const load=(id,model)=>c.chat(Response.json({session_id:id,file:'/sessions/rollout-date-'+id+'.jsonl',
    page:{end:3000000,items:[reply]},settings:{model,effort:null}}),query)
  const previous=load('old',null)
  await started.promise
  const current=await (await load('new','new-model')).json()
  assert.equal(current.settings.model,'new-model')
  assert.match(current.page.items[0].text,/before=3000000&preview=1/)
  lookup.resolve(Response.json({model:'old-model',effort:'high'}))
  assert.equal((await (await previous).json()).settings.model,null)
})

test('history asks the dock for a delayed retry after a transient failure',async()=>{
  let calls=0
  const c=client({fetch:async()=>{calls++; return new Response('',{status:409})}})
  await c.chat(Response.json(transcript(0,10,[])),new URLSearchParams({pane:'hc:t7',limit:60}))
  assert.equal(c.history('hc:t7',0),'loading')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(c.history('hc:t7',0),'retry')
  assert.equal(c.history('hc:t7',0),'retry')
  assert.equal(calls,1)
})

test('session_changed immediately retires the old output map, pending pages and socket',async()=>{
  const c=client({fetch:async()=>Response.json([{file:report,size:4,mtime:50}])})
  const q=new URLSearchParams({pane:'hc:t7',limit:60}), file=new URLSearchParams({path:report})
  await c.chat(Response.json(transcript(75,98,[reply])),q)
  assert.ok(c.fileURL(file,true))
  const ws=new EventTarget()
  c.socket(ws,new URL('wss://example.test/ws/herdr/chat?pane=hc%3At7'))
  let finish
  const old=c.chat(new Promise(resolve=>{finish=resolve}),q)
  const send=data=>ws.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}))
  send({type:'session_changed',session_id:null})
  assert.equal(c.fileURL(file,true),undefined)
  send({item:reply,end:104})
  finish(Response.json(transcript(75,98,[reply])))
  await old
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(c.fileURL(file,true),undefined)
  await c.chat(Response.json({session_id:'second',page:{end:78,items:[reply]}}),q)
  assert.equal(new URL(c.fileURL(file,true)).searchParams.get('before'),'78')
})

test('verified file names preview, including receipt-only HTML, with distinct download URLs',async()=>{
  const page='/mnt/data/demo.html'
  const c=client({fetch:async()=>Response.json([report,page,html].map(file=>({file,size:123,mtime:77})))})
  const [md,web]=await deliver(c,[reply,{kind:'assistant',text:'[demo](sandbox:'+page+')'}])
  assert.ok(md.text.startsWith('[报告 · report.md](file://'+report+')  [↓ MD]('))
  assert.match(web.text,/^\[demo · demo.html\]\([^)]+&preview=1\)  \[↓ HTML\]\([^)]+before=999\)/)
  const sent=JSON.parse(JSON.stringify(widget).replace('send widget','send file').replace(
    'their Alma chat draws it as a live widget','it shows in their Alma chat as a file they can open'))
  const [,text]=await deliver(c,[sent,{kind:'assistant',text:'Done'}])
  assert.match(text.text,/\[Alma · demo-test.html\]\([^)]+&preview=1\)  \[↓ HTML\]/)
})
test('HTML preview rejects unrelated, foreign and non-download URLs before opening a tab',()=>{
  const c=client({open:()=>{throw Error('unexpected tab')}})
  for (const url of ['https://foreign.test/api/files-abs-binary?download=1','/api/other?download=1',
                     '/api/files-abs-binary?path=a.html','/api/legion/ops?download=1']) {
    assert.equal(c.openDownload(url,'a.html'),false)
  }
  assert.equal(c.openDownload('/api/files-abs-binary?download=1','a.zip'),false)
})
test('shared HTML previews keep the original pane and explicit downloads stay unchanged',async()=>{
  const c=client({fetch:async()=>Response.json([{file:html,size:32,mtime:77}])})
  const href=output.replace(encodeURIComponent(photo),encodeURIComponent(html))
  const [show,save]=await deliver(c,[linked(href),{kind:'assistant',text:'[下载 HTML]('+href+')'}])
  assert.ok(show.text.startsWith('[画廊]('+href+'&preview=1)  [↓ HTML]('+href+')'))
  assert.ok(save.text.startsWith('[下载 HTML]('+href+')'))
})
