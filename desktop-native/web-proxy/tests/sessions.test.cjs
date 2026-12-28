'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const {openSessions, ttlSeconds} = require('../sessions.cjs')
const {loadPassword, savePassword} = require('../password.cjs')

test('a login survives Web restarts until exactly 30 days after issue', t => {
  const dir = fs.mkdtempSync(os.tmpdir() + '/alma-sessions-')
  const file = dir + '/sessions.sqlite'
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let sessions = openSessions(file, 'first')
  t.after(() => { sessions.close(); fs.unlinkSync(file); fs.rmdirSync(dir) })
  assert.equal(ttlSeconds, 2592000)
  const token = sessions.issue()
  assert.ok(sessions.valid(token))
  assert.ok(!sessions.valid('0'.repeat(64)))
  assert.ok(!sessions.valid(undefined))
  sessions.close()
  assert.ok(!fs.readFileSync(file).includes(token))
  now += 2592000000 - 1
  sessions = openSessions(file, 'first')
  assert.ok(sessions.valid(token))
  const newer = sessions.issue()
  now++
  assert.ok(!sessions.valid(token))
  assert.ok(sessions.valid(newer))
})

test('resetting the password invalidates previous logins', async t => {
  const dir = fs.mkdtempSync(os.tmpdir() + '/alma-reset-')
  const file = dir + '/sessions.sqlite'
  const password = dir + '/password.scrypt'
  await savePassword('sample-password', password)
  let sessions = openSessions(file, loadPassword(password).sessionVersion)
  t.after(() => { sessions.close(); fs.unlinkSync(file); fs.unlinkSync(password); fs.rmdirSync(dir) })
  const token = sessions.issue()
  sessions.close()
  await savePassword('sample-password', password)
  sessions = openSessions(file, loadPassword(password).sessionVersion)
  assert.ok(!sessions.valid(token))
  assert.ok(sessions.valid(sessions.issue()))
})
