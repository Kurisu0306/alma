'use strict'

// Mirror Herdr's model-level efforts. The catalogue's default_reasoning_level
// can differ from the user's config, so let the selected CLI handle Default.
function codexModels(cache) {
  const models = []
  const seen = new Set()
  for (const entry of cache.models) {
    const id = entry?.slug
    if (entry?.visibility !== 'list' || typeof id !== 'string' ||
        !/^[a-zA-Z0-9_.-]+$/.test(id) || seen.has(id)) continue
    seen.add(id)
    const label = typeof entry.display_name === 'string' && entry.display_name || id
    const model = {id, label}
    const levels = entry.supported_reasoning_levels
    if (Array.isArray(levels)) {
      const efforts = new Set()
      for (const level of levels) {
        const value = typeof level === 'string' ? level : level?.effort
        if (typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value)) efforts.add(value)
      }
      // Empty means no selector. Missing metadata uses the server fallback.
      if (efforts.size || !levels.length) model.efforts = [...efforts]
    }
    models.push(model)
  }
  return models
}

function personalCatalogue() {
  const file=require('node:os').homedir()+'/.local/share/codex-private/homes/personal/models_cache.json'
  return JSON.parse(require('node:fs').readFileSync(file,'utf8'))
}

// Only the unscoped local launcher defaults to Personal. Explicit account IDs
// are opaque: leave their catalogue (even an empty one) to the server.
function fillDefaultCodexModels(info,query,read=personalCatalogue) {
  if (info.loading || !Array.isArray(info.models) || info.models.length ||
      query.has('account') || query.has('computer') || query.has('machine')) return
  info.models=codexModels(read())
}

// A browser opened mid-turn may never have seen the model. The installed
// server only reads the last 2 MiB, but Codex keeps the pair on its thread.
// Check both the live pane and the rollout (homes can be symlinked).
async function codexSessionModel(query, read=require('./chat-images.cjs').readTranscript,
  dbPath=require('node:os').homedir()+'/.local/state/codex-sqlite/state_5.sqlite') {
  const pane=query.get('pane'), id=query.get('session')
  if (query.has('machine') || query.has('computer') || !/^hc:t[0-9a-z]+$/.test(pane) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return
  try {
    const chat=await read(pane)
    if (chat?.session_id!==id || !chat.file?.endsWith('-'+id+'.jsonl')) return
    const {DatabaseSync}=require('node:sqlite')
    let row
    for (let attempt=0; ; attempt++) {
      try {
        const db=new DatabaseSync(dbPath,{readOnly:true,timeout:0})
        try {
          row=db.prepare('SELECT rollout_path, model, reasoning_effort FROM threads WHERE id=?').get(id)
        } finally { db.close() }
        break
      } catch (err) {
        // SQLITE_BUSY: give a concurrent writer time without blocking the gateway.
        if (attempt || (err.errcode & 255)!==5) throw err
        await new Promise(resolve=>setTimeout(resolve,30))
      }
    }
    if (!row || typeof row.model!=='string' || !/^[\w./:-]{1,256}$/.test(row.model)) return
    const {realpath}=require('node:fs/promises')
    if (await realpath(chat.file)!==await realpath(row.rollout_path)) return
    const level=row.reasoning_effort
    return {model:row.model,effort:typeof level==='string' && /^[a-z][a-z0-9_-]{0,31}$/.test(level)?level:null}
  } catch { /* A missing or locked local index leaves the server's answer intact. */ }
}

module.exports = {codexModels,fillDefaultCodexModels,codexSessionModel}
