'use strict'

// One local Alma instance serves all signed-in tabs. Never proxy client
// headers, cookies or parameters to the refresh endpoint.
const minute = 60_000
const age = {open:3*minute, resume:3*minute, poll:5*minute}
const endpoint = 'http://127.0.0.1:23001/api/quotas'
async function upstream(force) {
  const response = await fetch(endpoint + (force ? '/refresh' : ''), {
    method:force ? 'POST' : 'GET', redirect:'error',
    signal:AbortSignal.timeout(force ? 25_000 : 6000)
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw Object.assign(Error('Quota request failed'),{status:response.status})
  }
  const data = await response.json()
  if (!Array.isArray(data?.accounts)) throw Error('Invalid quota response')
  return data
}

function quotaService(request=upstream, now=Date.now) {
  let snapshot, refreshing, reading
  let started = -Infinity, refreshed = 0, retryAt = 0
  const result = data => ({data, refreshed, stale:retryAt !== 0})

  function fallback(error) {
    if (error.status === 401 || error.status === 403 || !snapshot) throw error
    return {...result(snapshot), stale:true}
  }
  // A slow ordinary read must never overwrite a newer forced refresh.
  async function read() {
    const previous = snapshot
    try {
      const data = await request(false)
      if (refreshing) return refreshing
      if (previous !== snapshot && snapshot) return result(snapshot)
      if (data.pending && snapshot) return result({...snapshot,pending:true})
      if (!data.pending) snapshot = data
      return result(data)
    } catch (error) { return fallback(error) }
  }
  async function refresh() {
    const at = now()
    try {
      const data = await request(true)
      // A timed-out provider can leave a 200 response with work still pending.
      // Keep the native fast retry signal, without advancing the success time.
      if (data.pending) {
        retryAt = at+minute
        return result(snapshot ? {...snapshot,pending:true} : data)
      }
      snapshot = data
      // Alma itself coalesces forced requests inside 20 seconds.
      if (at-started >= 20_000) {
        started = at
        refreshed = now()
      }
      retryAt = 0
      return result(data)
    } catch (error) {
      retryAt = at+minute
      if (snapshot || error.status === 401 || error.status === 403) return fallback(error)
      // On cold start the normal Alma read may still have usable cached data.
      snapshot = await request(false)
      return result(snapshot)
    }
  }

  return function get(mode) {
    if (refreshing) return refreshing
    const time = now()
    const due = retryAt ? time >= retryAt : time-started >= age[mode]
    if (mode === 'manual' || due) {
      refreshing = refresh().finally(()=>{ refreshing = null })
      return refreshing
    }
    if (mode === 'resume') return Promise.resolve(null)
    if (!reading) reading = read().finally(()=>{ reading = null })
    return reading
  }
}

function quotaMode(method,url) {
  if (method !== 'POST') return
  if (url === '/api/quotas/refresh') return 'manual'
  return /^\/api\/alma-web\/quotas\/(open|resume|poll)$/.exec(url)?.[1]
}

module.exports = {quotaMode, quotaService}
