'use strict'

const fs = require('node:fs')
const path = require('node:path')
const execFile = require('node:util').promisify(require('node:child_process').execFile)
const {codexModels,fillDefaultCodexModels} = require('./codex-models.cjs')

const file = path.join(__dirname,'routes.local.json')
const options = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {}
const homes = path.resolve(__dirname,'..','codex/homes')
const agySettings = require('node:os').homedir()+'/.gemini/antigravity-cli/magpie-settings.json'

async function get(route) {
  const res = await fetch('http://127.0.0.1:23001'+route,{redirect:'error',signal:AbortSignal.timeout(2500)})
  if (!res.ok) throw Error('Local catalogue unavailable')
  return res.json()
}

// Company Dev's launcher uses codex/current. Read that release's offline
// catalogue once, without running the launcher's session setup or a prompt.
let bundled
async function companyEfforts(root) {
  const dir = path.dirname(root)
  const release = fs.realpathSync(path.join(dir,'current'))
  if (bundled?.release === release) return bundled.levels
  const levels = execFile(path.join(dir,'node'),[path.join(release,'bin/codex.js'),'debug','models','--bundled'],{
    cwd:dir, timeout:3000, maxBuffer:8*1024*1024,
    env:{PATH:'/usr/bin:/bin',HOME:require('node:os').homedir(),CODEX_HOME:path.join(root,'company-dev')}
  }).then(({stdout})=>{
    const models = JSON.parse(stdout).models.filter(m=>m && m.supported_in_api !== false)
    return new Map(codexModels({models}).filter(m=>m.efforts?.length).map(m=>[m.id,m.efforts]))
  })
  bundled = {release,levels}
  try { return await levels }
  catch (err) {
    if (bundled?.levels === levels) bundled = undefined
    throw err
  }
}

// Account IDs belong to Herdr. Only an exact match with a registered local
// launcher home may use that launcher's configured Magpie group.
async function fillAccountModels(info,query,groups=options.codexProviders,read=get,root=homes) {
  if (!groups || info.loading || !Array.isArray(info.models) || info.models.length ||
      query.has('machine') || query.has('computer') || query.getAll('account').length !== 1 ||
      !query.get('account')) return
  const {accounts} = await read('/api/herdr/accounts')
  const account = accounts.find(a=>a.id===query.get('account') && a.agent==='codex' && a.signed_in)
  if (!account?.dir) return
  const dir = fs.realpathSync(account.dir)
  const dev = path.join(root,'company-dev')
  const group = groups['company-dev']
  if (!group || !/^[\w.-]+$/.test(group) || !fs.existsSync(dev) || fs.realpathSync(dev)!==dir) return
  const prefix = group+'/'
  const {data} = await read('/api/models')
  // The launcher already selects the endpoint. Pass bare GPT IDs, never a
  // provider path or a Gemini model from the same group.
  const models = []
  for (const m of data) {
    if (m?.providerId !== 'magpie' || typeof m.id !== 'string' || !m.id.startsWith(prefix+'gpt-')) continue
    const slug = m.id.slice(prefix.length)
    models.push({slug,visibility:'list',display_name:m.name,supported_reasoning_levels:m.capabilities?.reasoningLevels})
  }
  info.models = codexModels({models})
  if (!info.models.length) return
  // Keep the group's model allowlist. Its reasoning metadata can lag the CLI.
  try {
    const levels = await companyEfforts(root)
    for (const model of info.models) {
      const exact = levels.get(model.id)
      if (exact && model.efforts?.length !== 0) model.efforts = [...exact]
    }
  } catch { /* Missing or older CLI: keep the gateway's advertised levels. */ }
}

function addAgyModels(info,cfg,excluded=options.excludedModelGroups || []) {
  const blocked = id=>excluded.some(group=>id.startsWith('magpie/'+group+'/'))
  info.models = info.models.filter(m=>!blocked(m.id))
  const known = new Set(info.models.map(m=>m.id))
  for (const id of Object.keys(cfg.customModelsConfig.customModels)) {
    if (!/^magpie\/[a-zA-Z0-9_.:/-]+$/.test(id) || known.has(id) || blocked(id)) continue
    const match = /:(none|low|medium|high|xhigh|max)$/.exec(id)
    if (id.includes(':') && !match && id!==cfg.model) continue
    const base = match ? id.slice(0,match.index) : id
    const level = match ? ' ('+match[1]+')' : ''
    info.models.push({id,label:'Magpie · '+base.slice(7)+level})
  }
  if (info.current?.model?.startsWith('magpie/')) delete info.current.model
}

async function addLocalModels(info,agent,query) {
  if (query.has('computer') || query.has('machine')) return
  if (agent==='codex') {
    // Suggest the local default only. Herdr honors saved and explicit Ask choices.
    if (options.defaultCodexBypass === true) info.defaultPermissionMode = 'bypass'
    if (query.has('account')) return fillAccountModels(info,query)
    return fillDefaultCodexModels(info,query)
  }
  if (agent==='agy') addAgyModels(info,JSON.parse(fs.readFileSync(agySettings,'utf8')))
}

module.exports = {addLocalModels,addAgyModels,fillAccountModels,options}
