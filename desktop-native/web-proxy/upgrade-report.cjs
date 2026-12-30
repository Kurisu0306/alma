'use strict'
const fs = require('node:fs')
const versionsDir = require('node:os').homedir()+'/.local/share/alma/server/versions'

// The supervisor can roll back between two polls. A new .bad file is the
// durable signal for this case, even if the running version never changed.
function supervisor(version, dir = versionsDir) {
  const failed = {}
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) {
    const match = /^(\d+\.\d+\.\d+)\.bad$/.exec(name)
    if (match) failed[match[1]] = fs.statSync(dir+'/'+name).mtimeMs
  }
  const stable = fs.existsSync(dir+'/'+version+'/.ok') ||
    fs.readFileSync('/opt/alma-server/VERSION','utf8').trim() === version
  return {version,failed,stable}
}

function transition(previous, next) {
  const failed = Object.keys(next.failed).filter(v=>next.failed[v] !== previous.failed[v])
  if (!next.stable || (next.version === previous.version && !failed.length)) return null
  return {from:previous.version,to:next.version,failed}
}

// Revisit a warning only for the same stable upgrade. Reports written
// before this check existed stored the version pair in the card itself.
function recheck(previous, next) {
  const last = previous.reports?.[0]
  if (!last?.warning || !next.stable || previous.version !== next.version) return null
  const pair = /^(\d+\.\d+\.\d+) → (\d+\.\d+\.\d+)$/.exec(last.version)
  if (!pair || pair[2] !== next.version || pair[2].localeCompare(pair[1],'en',{numeric:true}) <= 0) return null
  return {from:pair[1],to:pair[2],failed:[]}
}

// The Python traceback can include a complete launcher and private routes.
// Only fixed diagnostic categories are safe for the browser and status CLI.
const launcherHints = {
  personalHome:'Personal 的 CODEX_HOME 无效',
  devHome:'Company Dev 的 CODEX_HOME 无效',
  wrapper:'Codex 启动参数或账号目录不符合预期',
  router:'Codex 默认入口或账号切换异常',
  timeout:'测试超时'
}

function launcherFailure(run) {
  if (run.error?.code === 'ETIMEDOUT') return 'timeout'
  const log = run.stderr || ''
  // unittest prints progress on the same line as the wrapper's stderr.
  if (/^[.sEF]*Invalid Personal CODEX_HOME$/m.test(log)) return 'personalHome'
  if (/^[.sEF]*(Cannot resolve|Invalid) Codex home:/m.test(log)) return 'devHome'
  if (/^(ERROR|FAIL): test_concrete_wrapper_prefixes /m.test(log)) return 'wrapper'
  if (/^(ERROR|FAIL): test_real_launcher_default_and_overrides /m.test(log)) return 'router'
}

function launcherHint(data) {
  return data.agents === 'failed' && Object.hasOwn(launcherHints,data.launcherFailure)
    ? launcherHints[data.launcherFailure] : ''
}

const labels = {
  web:'Web 首页',bridge:'Herdr Core',accounts:'Codex 账号',effort:'Codex 推理档位',
  agy:'Antigravity',magpie:'Magpie 模型',editor:'快捷键',models:'模型菜单',
  images:'图片',quota:'额度显示',folders:'目录选择器'
}

function result(event, data, time = new Date()) {
  const active = data.releases[0]
  if (active.version !== event.to || active.core === 'pending') return null
  const issues = new Set()
  if (data.webTests !== 'ok') issues.add('Web 测试')
  const hint = launcherHint(data)
  if (data.agents !== 'ok') issues.add(hint ? '启动器测试（'+hint+'）' : '启动器测试')
  for (const key of ['web','bridge','accounts','effort','agy','magpie'])
    if (!data.live[key]) issues.add(labels[key])
  if (active.core !== 'ok') issues.add('隔离会话测试')
  if (active.picker !== 'ok') issues.add(labels.folders)
  for (const key of active.review || []) issues.add(labels[key] || '前端适配')
  const rollback = event.failed.length > 0 || event.to.localeCompare(event.from,'en',{numeric:true}) < 0
  const title = rollback ? 'Alma 版本回退' : issues.size ? 'Alma 升级后需要复核' : 'Alma 升级复查通过'
  const version = event.failed.length ? event.failed.join('、')+' 启动失败，当前运行 '+event.to :
    event.from+' → '+event.to
  const detail = issues.size ? '请复核'+[...issues].join('、')+'。运行 alma-web check 重新检查。' :
    'Web、目录选择、Codex 账号与推理档位、Magpie 和 Antigravity 检查通过。Herdr 隔离测试通过。'
  return {id:time.toISOString(),title,version,detail,warning:rollback || !!issues.size}
}

function latest(data) {
  return data.upgrade?.reports?.[0] || null
}
function format(data) {
  const item = latest(data)
  if (!item) return '尚无升级复查报告。当前记录版本 '+(data.upgrade?.version || data.releases?.[0]?.version || '未知')
  return [item.title+'  '+item.version, new Date(item.id).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+'（北京时间）',item.detail].join('\n')
}
module.exports = {supervisor,transition,recheck,launcherFailure,launcherHint,result,latest,format}
