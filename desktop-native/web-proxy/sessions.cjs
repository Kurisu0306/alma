'use strict'
const {DatabaseSync} = require('node:sqlite')
const crypto = require('node:crypto')

const ttlSeconds = 30 * 24 * 60 * 60
const digest = token => crypto.createHash('sha256').update(token).digest('hex')

// The browser holds the random token. Only its digest is stored on the devbox.
function openSessions(file, version) {
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, version TEXT NOT NULL, expires INTEGER NOT NULL)')
  const clear = db.prepare('DELETE FROM sessions WHERE version <> ? OR expires <= ?')
  const insert = db.prepare('INSERT INTO sessions (digest, version, expires) VALUES (?, ?, ?)')
  const lookup = db.prepare('SELECT 1 FROM sessions WHERE digest = ? AND version = ? AND expires > ?')
  clear.run(version, Date.now())
  return {
    issue() {
      const token = crypto.randomBytes(32).toString('hex')
      const now = Date.now()
      clear.run(version, now)
      insert.run(digest(token), version, now + ttlSeconds * 1000)
      return token
    },
    valid(token) {
      return /^[0-9a-f]{64}$/.test(token) && !!lookup.get(digest(token), version, Date.now())
    },
    close() { db.close() }
  }
}

module.exports = {ttlSeconds, openSessions}
