'use strict'
const fs = require('node:fs')
const crypto = require('node:crypto')
const scrypt = require('node:util').promisify(crypto.scrypt)

// Only the verifier survives a devbox rebuild. Keep the original random
// password flow for installations without a user-selected password.
const verifier = __dirname + '/.web-password.scrypt'
const generated = require('node:os').homedir()+'/.local/share/alma-web/password'
const derive = (password, salt) => scrypt(password, salt, 32, {
  N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024
})

function loadPassword(file = verifier, fallback = generated) {
  let record
  try {
    record = fs.readFileSync(file, 'utf8').trim()
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    const original = Buffer.from(fs.readFileSync(fallback, 'utf8').trim())
    if (original.length < 24) throw Error('Invalid generated password')
    return {custom:false, sessionVersion:crypto.createHash('sha256').update(original).digest('hex'), check:async input =>
      input.length === original.length && crypto.timingSafeEqual(input, original)}
  }
  if (!/^v1:[0-9a-f]{32}:[0-9a-f]{64}$/.test(record)) throw Error('Invalid password verifier')
  const [, salt, hash] = record.split(':')
  const expected = Buffer.from(hash, 'hex')
  // Resetting even to the same password creates a new salt and revokes old sessions.
  return {custom:true, sessionVersion:salt, check:async input =>
    crypto.timingSafeEqual(await derive(input, Buffer.from(salt, 'hex')), expected)}
}

async function savePassword(input, file = verifier) {
  if (input.length < 10 || input.length > 128) throw Error('Password must be 10 to 128 bytes')
  const salt = crypto.randomBytes(16)
  const digest = await derive(input, salt)
  const tmp = file + '.' + crypto.randomBytes(12).toString('hex')
  fs.writeFileSync(tmp, 'v1:' + salt.toString('hex') + ':' + digest.toString('hex') + '\n',
    {flag:'wx', mode:0o600})
  try {
    if (!await loadPassword(tmp).check(input)) throw Error('Password verification failed')
    fs.renameSync(tmp, file)
  } catch (err) {
    fs.unlinkSync(tmp)
    throw err
  }
}

module.exports = {loadPassword, savePassword}
if (require.main === module) {
  savePassword(fs.readFileSync(0)).catch(err => {
    console.error(err.message)
    process.exitCode = 1
  })
}
