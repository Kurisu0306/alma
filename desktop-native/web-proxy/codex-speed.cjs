'use strict'
const {withRollout}=require('./codex-replies.cjs')
const {readTranscript}=require('./chat-images.cjs')

const tiers=new Map([
  ['default','standard'], ['standard','standard'], ['priority','fast'], ['fast','fast'],
  ['ultrafast','ultrafast'], ['flex','flex']
])
const recent=new Map()
const block=256*1024

// Speed is a per-thread choice. Neither the account config nor the SQLite
// model/effort pair says what Codex applied. Only trust a complete event
// for this thread, not a /fast echo or a quoted event from a tool.
async function latest(source,stat,id) {
  const cached=recent.get(id)
  const same=cached && cached.ino===stat.ino && cached.dev===stat.dev
  if (same && cached.size===stat.size && cached.mtime===stat.mtimeMs) return cached.result
  const append=same && stat.size>cached.size && cached.complete
  const floor=Math.max(0,stat.size-16*1024*1024,append?cached.size:0)
  let suffix='', result={}, complete=false
  for (let end=stat.size;end>floor;) {
    const start=Math.max(floor,end-block)
    const buf=Buffer.alloc(end-start)
    const {bytesRead}=await source.read(buf,0,buf.length,start)
    if (bytesRead!==buf.length) return {}
    if (end===stat.size) complete=buf.at(-1)===10
    const lines=buf.toString('utf8').split('\n')
    lines[lines.length-1]+=suffix
    const first=start===0 || (append && start===cached.size) ? 0 : 1
    for (let i=lines.length-1;i>=first;i--) {
      if (!lines[i].includes('thread_settings_applied') || lines[i].length>block) continue
      let event
      try { event=JSON.parse(lines[i]) } catch { continue }
      const p=event?.payload
      if (event?.type!=='event_msg' || p?.type!=='thread_settings_applied' || p.thread_id!==id) continue
      const speed=tiers.get(p.thread_settings?.service_tier)
      return remember(speed?{speed}:{})
    }
    suffix=lines[0].slice(0,block)
    end=start
  }
  if (append && floor===cached.size) result=cached.result
  return remember(result)

  function remember(value) {
    recent.delete(id)
    if (recent.size>=64) recent.delete(recent.keys().next().value)
    recent.set(id,{ino:stat.ino,dev:stat.dev,size:stat.size,mtime:stat.mtimeMs,complete,result:value})
    return value
  }
}

function codexSpeed(query,read=pane=>readTranscript(pane,undefined,1),root) {
  return withRollout(query,(source,stat)=>latest(source,stat,query.get('session')),read,root)
}

module.exports={codexSpeed}
