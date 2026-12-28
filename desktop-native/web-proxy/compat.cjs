'use strict'
// Only a small JSON report is read by the Web proxy. Parsing and regression
// tests run in a separate, locked process, outside the HTTP request path.
const fs = require('node:fs')
const path = require('node:path')
const {spawnSync,execFile} = require('node:child_process')
const {createHash} = require('node:crypto')
const {builds,assetHash,pickerPage} = require('./workspace-picker.cjs')
const {addLocalModels,options} = require('./local-models.cjs')
const upgrades = require('./upgrade-report.cjs')
const state = require('node:os').homedir()+'/.local/state/alma-web'
const report = state + '/compat.json'
const home = 'http://127.0.0.1:23001'
const validVersion = v => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v)
const now = () => new Date().toISOString()

function readReport() {
  try { return JSON.parse(fs.readFileSync(report,'utf8')) || {} }
  catch { return {} }
}
function save(data) {
  const tmp = report + '.' + process.pid
  fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{mode:0o600})
  fs.renameSync(tmp,report)
}
function lookup(hash, data = readReport()) {
  const item = Array.isArray(data.releases) && data.releases.find(r => r?.hash === hash)
  if (!item) return builds[hash]
  if (data.webTests !== 'ok') return builds[hash]
  const p = item.plan
  const call = a => Array.isArray(a) && a.length === 4 && a[0] === 16 &&
    a.every(n => Number.isInteger(n) && n >= 0 && n <= 255)
  if (item.picker === 'ok' && Array.isArray(p) && p.length === 3 &&
      Number.isSafeInteger(p[0]) && p[0] > 0 && call(p[1]) && call(p[2])) return p
}

function versions(status) {
  const active = status.version, next = status.autoUpdateStatus
  if (!validVersion(active)) throw Error('No active Alma version')
  const result = [active]
  if (next?.status === 'update-downloaded' && validVersion(next.version) && next.version !== active)
    result.push(next.version)
  return result
}
function packageDir(version) {
  if (!validVersion(version)) throw Error('Invalid version')
  const base = '/opt/alma-server'
  if (fs.readFileSync(base+'/VERSION','utf8').trim() === version) return base
  const dir = require('node:os').homedir()+'/.local/share/alma/server/versions/' + version
  if (fs.existsSync(dir+'.bad') || fs.realpathSync(dir) !== dir ||
      fs.readFileSync(dir+'/VERSION','utf8').trim() !== version) throw Error('Package not ready')
  return dir
}
function inspect(version, dir=__dirname) {
  const info = {version, checked:now(), picker:'review', core:'pending',review:[]}
  try {
    const release=dir+'/.web-release.json', root=dir+'/dist/web'
    if (fs.existsSync(release) || fs.existsSync(root)) {
      const build=require('./web-build.cjs').webBuild(root)
      const record=JSON.parse(fs.readFileSync(release,'utf8'))
      const hash=build && assetHash(build.html)
      if (!hash || !/^[a-f0-9]{40}$/.test(record.revision)) throw Error('Invalid local Web release')
      const assets=Object.keys(record.sha256).filter(f=>f.startsWith('dist/web/'))
      if (!assets.includes('dist/web/index.html') || !assets.includes('dist/web/alma.'+hash+'.wasm.gz'))
        throw Error('Incomplete local Web manifest')
      for (const file of assets) {
        if (!/^dist\/web\/[\w.-]+$/.test(file) || !fs.lstatSync(dir+'/'+file).isFile() ||
            createHash('sha256').update(fs.readFileSync(dir+'/'+file)).digest('hex')!==record.sha256[file])
          throw Error('Local Web asset changed')
      }
      return {...info,local:record.revision,hash,picker:'ok'}
    }
    const web = packageDir(version) + '/resources/web/'
    const html = fs.readFileSync(web+'index.html','utf8')
    const hash = info.hash = assetHash(html)
    if (!hash || !html.includes('<head>')) throw Error('Web loader changed')
    const plan = require('./picker-plan.cjs').planFor(web+'alma.'+hash+'.wasm.gz',hash,info.review)
    if (pickerPage(html,()=>plan) === html) throw Error('No Web hook')
    info.plan = plan
    info.picker = 'ok'
  } catch (e) {
    info.reason = e.message.slice(0,160)
  }
  return info
}

async function get(route, mode = 'json') {
  const response = await fetch(home+route,{redirect:'error',signal:AbortSignal.timeout(5000)})
  if (!response.ok) throw Error('API unavailable')
  return response[mode]()
}
async function live(active) {
  const checks = {}
  async function test(name, fn) {
    try { checks[name] = !!(await fn()) }
    catch { checks[name] = false }
  }
  await Promise.all([
    test('web',async()=>{
      if (!active.local) return active.hash && assetHash(await get('/','text')) === active.hash
      const res=await fetch('http://127.0.0.1:23002/',{redirect:'error',signal:AbortSignal.timeout(5000)})
      await res.body?.cancel()
      return res.ok && res.headers.get('x-alma-web-build')===active.hash
    }),
    test('bridge',async()=> (await get('/api/herdr/migrate')).core === 'running'),
    test('accounts',async()=> {
      const {accounts} = await get('/api/herdr/accounts')
      if (accounts.some(a=>a.agent==='codex' && a.dir?.endsWith('/company-data'))) return false
      const results=await Promise.all(['personal','company-dev'].map(async name=>{
        const account=accounts.find(a=>a.agent==='codex' && a.dir?.endsWith('/'+name))
        if (!account?.id) return false
        const query=new URLSearchParams({agent:'codex',account:account.id,fast:'1'})
        const info=await get('/api/herdr/models?'+query)
        await addLocalModels(info,'codex',query)
        const models=info.models
        return account.signed_in && Array.isArray(models) && models.length>0 &&
          info.launch?.effort?.includes('model_reasoning_effort={effort}') &&
          models.every(m=>m.id && (m.efforts == null || Array.isArray(m.efforts)))
      }))
      return results.every(Boolean)
    }),
    test('agy',async()=> {
      const info = await get('/api/herdr/models?agent=agy')
      if (!Array.isArray(info.models) || !info.models.length) return false
      if (options.requiredAgyModels?.length) await addLocalModels(info,'agy',new URLSearchParams())
      return (options.requiredAgyModels || []).every(id=>info.models.some(m=>m.id===id)) &&
        info.launch?.model?.includes('{model}') &&
        ['ask','bypass'].includes(info.defaultPermissionMode)
    }),
    test('effort',async()=> {
      const info = await get('/api/herdr/models?agent=codex&fast=1')
      if (!Array.isArray(info.models) || !info.launch?.effort?.includes('model_reasoning_effort={effort}')) return false
      await addLocalModels(info,'codex',new URLSearchParams())
      return info.models.some(m=>m.efforts?.length) && info.models.every(m=>m.id && (m.efforts == null || Array.isArray(m.efforts)))
    }),
    test('magpie',async()=> {
      const {data} = await get('/api/models')
      const hasGroup = id=>data.some(m=>m.providerId === 'magpie' && m.id.startsWith(id+'/'))
      return (options.modelGroups || []).every(hasGroup) && !(options.excludedModelGroups || []).some(hasGroup)
    })
  ])
  return checks
}

const files = () => fs.readdirSync(__dirname).filter(f=>/\.(cjs|js|py)$/.test(f))
  .concat(fs.readdirSync(__dirname+'/tests').filter(f=>/\.(cjs|py)$/.test(f)).map(f=>'tests/'+f)).sort()
function revision(paths) {
  const h = createHash('sha256')
  for (const file of paths) h.update(file).update(fs.readFileSync(path.join(__dirname,file)))
  return h.digest('hex')
}
function run(cmd, args, timeout=30000) {
  const result = spawnSync(cmd,args,{cwd:__dirname,encoding:'utf8',timeout,
    env:{HOME:require('node:os').homedir(),LANG:'C.UTF-8',PATH:require('node:os').homedir()+'/.local/bin:/usr/local/bin:/usr/bin:/bin'}})
  if (result.status === 0) return 'ok'
  console.error('[compat]',args[0],result.error?.code || result.signal || 'failed',
    (result.stderr || result.stdout || '').slice(-700))
  return 'failed'
}
function needsCheck(old, versions, rev) {
  return old.revision !== rev || old.releases?.length !== versions.length ||
    versions.some((v,i)=>old.releases?.[i]?.version !== v || old.releases[i].core === 'pending')
}
function summary(data) {
  if (!data.releases?.length) return 'Alma compatibility: waiting for first check'
  const issues = Object.keys(data.live || {}).filter(key=>!data.live[key])
  const stale = Date.now()-Date.parse(data.observed) > 15*60*1000
  const lines = ['Alma compatibility '+data.observed+(stale ? ' [stale]' : '')+
    '  live='+ (issues.length ? 'review('+issues.join(',')+')' : 'ok')+
    '  web-tests='+data.webTests+'  agents='+data.agents]
  for (const [i,r] of data.releases.entries())
    lines.push('  '+(i ? 'staged' : 'active')+' '+r.version+'  folder='+(r.local ? r.picker+'  web='+r.local.slice(0,12) : r.hash && lookup(r.hash,data) ? 'ok' : 'review')+
      '  isolated-core='+r.core+(r.review?.length ? '  review='+r.review.join(',') : '')+
      (r.reason ? '  '+r.reason : ''))
  const latest = upgrades.latest(data)
  if (latest) lines.push('  '+latest.title+'  '+latest.version+'  (alma-web report)')
  return lines.join('\n')
}

async function check(force) {
  const targets = versions(await get('/api/update/status'))
  const old = readReport(), rev = revision(files().concat(fs.existsSync(__dirname+'/.web-release.json')?['.web-release.json']:[]))
  const coreRevision = revision(['agent.py','core_bridge.py','tests/isolated_core.py'])
  const running = upgrades.supervisor(targets[0])
  const previous = old.upgrade || {
    version:old.releases?.[0]?.version || running.version,failed:running.failed,reports:[]
  }
  const event = upgrades.transition(previous,running)
  const changed = force || !!event || !old.upgrade || needsCheck(old,targets,rev)
  if (!changed && Object.values(old.live || {}).every(Boolean) && Date.now()-Date.parse(old.observed)<10*60*1000) return
  const data = changed ? {revision:rev, coreRevision, releases:targets.map(version=>{
    // Reuse the isolated result only when this build has no activation or
    // rollback to report. A newly active version always gets a fresh run.
    const saved = old.releases?.find(r=>r.version === version)
    const item = inspect(version)
    if (!force && version !== event?.to && saved?.core === 'ok' && old.coreRevision === coreRevision && saved.hash === item.hash)
      item.core = 'ok'
    return item
  })} : old
  // Preserve the last confirmed version until every check finishes. Interrupted
  // upgrades are retried and only the final report is visible to clients.
  if (!changed && fs.existsSync(__dirname+'/.web-release.json')) {
    data.releases=data.releases.map(item=>({...inspect(item.version),core:item.core}))
  }
  data.upgrade = previous
  data.live = await live(data.releases[0])
  data.observed = now()
  if (changed) {
    data.webTests = run(process.execPath,['--test',...files().filter(f=>f.endsWith('.test.cjs'))])
    data.agents = run('/usr/bin/python3',['-B','tests/test_agents.py'])
  }
  save(data)
  for (const item of data.releases) {
    if (item.core !== 'pending') continue
    try {
      item.core = run('/usr/bin/python3',['-B','tests/isolated_core.py',packageDir(item.version)+'/bin/alma-server'],210000)
    } catch { item.core = 'failed' }
    save(data)
  }
  if (event) {
    data.live = await live(data.releases[0])
    const confirmed = upgrades.supervisor(versions(await get('/api/update/status'))[0])
    if (confirmed.version !== event.to || !confirmed.stable ||
        JSON.stringify(confirmed.failed) !== JSON.stringify(running.failed)) return
    const notice = upgrades.result(event,data)
    if (!notice) return
    data.observed = notice.id
    data.upgrade = {version:confirmed.version,failed:confirmed.failed,
      reports:[notice,...previous.reports].slice(0,10)}
    save(data)
    console.log(upgrades.format(data))
  }
  const ok = data.webTests === 'ok' && data.agents === 'ok' && Object.values(data.live).every(Boolean) &&
    data.releases.every(r=>r.picker === 'ok' && r.core === 'ok' && !r.review?.length)
  if (changed || !ok) console.log(summary(data))
  if (!ok) process.exitCode = 1
}

function watch() {
  let busy = false
  function tick() {
    if (busy) return
    busy = true
    execFile(__dirname+'/bin/check-compat',['auto'],(error,out,err)=>{
      busy = false
      if (out) console.log(out.trim())
      if (error || err) console.error('[compat]',err.trim() || error?.message)
    })
  }
  setTimeout(tick,2000).unref()
  setInterval(tick,60000).unref()
}

module.exports = {watch,lookup,versions,summary,needsCheck,inspect,latestReport:()=>upgrades.latest(readReport())}
if (require.main === module) {
  process.umask(0o077)
  if (process.argv[2] === 'status') console.log(summary(readReport()))
  else if (process.argv[2] === 'report') console.log(upgrades.format(readReport()))
  else check(process.argv[2] === 'force').catch(e=>{
    console.error('[compat]',e.message)
    process.exitCode = 1
  })
}
