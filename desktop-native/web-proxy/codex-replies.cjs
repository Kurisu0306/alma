'use strict'
const fs = require('node:fs/promises')
const {O_RDONLY, O_NOFOLLOW, O_NONBLOCK} = require('node:fs').constants
const path = require('node:path')
const {readTranscript} = require('./chat-images.cjs')

const tag = 'send_user_message_question_reply'

// The normal transcript omits Codex's internal user envelopes. Return just
// the replies, keyed by tool call and question index, never the rollout.
function collect(line, replies) {
  if (!line.includes('<'+tag+'>') || line.length > 256*1024) return
  const {type,payload:p} = JSON.parse(line)
  if (type!=='response_item' || p?.type!=='message' || p.role!=='user' || !Array.isArray(p.content)) return
  for (const block of p.content) {
    if (block?.type!=='input_text' || typeof block.text!=='string') continue
    const text=block.text.trim()
    if (!text.startsWith('<'+tag+'>') || !text.endsWith('</'+tag+'>')) continue
    const items=JSON.parse(text.slice(tag.length+2,-tag.length-3))
    if (!Array.isArray(items)) continue
    for (const {questionItemId,question,answer} of items) {
      if (typeof question!=='string' || typeof answer!=='string' || !answer) continue
      const key=JSON.parse(questionItemId)
      if (!Array.isArray(key) || key.length!==3 || key[0]!=='request_user_input_async' ||
          typeof key[1]!=='string' || !/^[\w-]{1,128}$/.test(key[1]) || !Number.isSafeInteger(key[2]) || key[2]<0) continue
      replies[key[1]+'/'+key[2]]={question,answer}
    }
  }
}

async function withRollout(query, inspect, read=readTranscript,
  root=path.join(require('node:os').homedir(),'.local/share/codex-private/shared/sessions')) {
  const pane=query.get('pane'), session=query.get('session')
  if (query.has('computer') || query.has('machine') || !/^hc:t[0-9a-z]+$/.test(pane) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(session)) return {}
  try {
    const chat=await read(pane)
    if (chat?.session_id!==session || !chat.file?.endsWith('-'+session+'.jsonl')) return {}
    const file=await fs.realpath(chat.file)
    if (!file.startsWith(await fs.realpath(root)+path.sep) || !file.endsWith('-'+session+'.jsonl')) return {}
    const source=await fs.open(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK)
    try {
      const stat=await source.stat()
      if (!stat.isFile()) return {}
      return await inspect(source,stat)
    } finally { await source.close() }
  } catch { return {} }
}

function codexReplies(query, read, root) {
  return withRollout(query,async (source,stat)=>{
    // Rollouts can be hundreds of MB. Bound both work and disclosure.
    const buf=Buffer.alloc(Math.min(stat.size,8*1024*1024))
    const {bytesRead}=await source.read(buf,0,buf.length,stat.size-buf.length)
    const replies={}
    for (const line of buf.toString('utf8',0,bytesRead).split('\n')) {
      try {collect(line,replies)} catch { /* incomplete or malformed envelope */ }
    }
    return replies
  },read,root)
}

module.exports={codexReplies,withRollout}
