'use strict'
// Offline only. Match the two reviewed Go branches by function identity and
// calling convention. Never search the whole binary for a replacement offset.
const {createHash} = require('node:crypto')
const {gunzipSync} = require('node:zlib')
const fs = require('node:fs')

function check(ok, message) {
  if (!ok) throw Error(message)
}

function leb(n) {
  const bytes = []
  do {
    const next = Math.floor(n / 128)
    bytes.push(n % 128 + (next ? 128 : 0))
    n = next
  } while (n)
  return Buffer.from(bytes)
}

// These Go builds omit the WASM name section. Reconstruct the small region of
// linear memory containing pcHeader, funcnametab and functab (Go 1.20 format).
function pickerFunctions(wasm) {
  const header = Buffer.from('f1ffffff00000108','hex')
  let pos = 8, imports, types, code, pc, abi
  const u32 = () => {
    let n = 0
    for (let shift = 0; shift <= 28; shift += 7) {
      const b = wasm[pos++]
      n += (b & 127) * 2 ** shift
      if (b < 128) return n
    }
    throw Error('Invalid WASM integer')
  }
  while (pos < wasm.length) {
    const id = wasm[pos++], size = u32(), end = pos + size
    if (id === 1) {
      const count = u32()
      abi = count && wasm.subarray(pos,pos+5).equals(Buffer.from('60017f017f','hex'))
    } else if (id === 2) {
      imports = u32()
      check(imports < 10000, 'Changed import table')
      for (let j = 0; j < imports; j++) {
        for (let k = 0; k < 2; k++) { const len = u32(); pos += len }
        check(wasm[pos++] === 0, 'Unexpected non-function import')
        u32()
      }
    } else if (id === 3) {
      const count = u32()
      check(count < 1000000, 'Unexpected function count')
      types = Array.from({length:count},u32)
    } else if (id === 10) {
      check(u32() === types.length, 'Changed code table')
      code = types.map(() => {
        const size = u32(), start = pos
        pos += size
        return {start,size}
      })
    } else if (id === 11) {
      const count = u32()
      let base
      for (let j = 0; j < count; j++) {
        check(u32() === 0 && wasm[pos++] === 65, 'Changed Go data layout')
        const addr = u32()
        check(wasm[pos++] === 11, 'Changed data offset')
        const len = u32()
        if (!pc) {
          const offset = wasm.subarray(pos,pos+len).indexOf(header)
          if (offset >= 0) {
            base = addr + offset
            pc = Buffer.alloc(20 << 20)
          }
        }
        if (pc && addr+len > base && addr < base+pc.length)
          wasm.copy(pc,Math.max(0,addr-base),pos+Math.max(0,base-addr),pos+len)
        pos += len
      }
    }
    check(pos <= end && end <= wasm.length, 'Incomplete WASM section')
    pos = end
  }
  const word = at => pc.readUInt32LE(at)
  check(abi && imports && pc && word(8) === code.length && word(32) === 72, 'Unknown Go ABI')
  const table = word(64), prefix = 'github.com/yetone/alma/desktop-native/internal/app.(*App).'
  const wanted = new Map([['d1HdsFolderRow.func1','row'],['d1HdsPickFolder','local'],['hdsOpenBrowse','web']])
  const result = {}
  for (let i = 0; i < code.length; i++) {
    const entry = table + 8*i, meta = table + word(entry+4)
    const name = word(32) + word(meta+4)
    check(name >= 72 && name < table, 'Invalid Go function name')
    if (pc.toString('utf8',name,name+prefix.length) !== prefix) continue
    const key = wanted.get(pc.toString('utf8',name+prefix.length,pc.indexOf(0,name)))
    if (!key) continue
    check(!result[key] && word(entry) === 4096+i && word(meta) === word(entry) && types[i] === 0,
      'Ambiguous picker function')
    result[key] = {...code[i], pc:word(entry), index:i+imports}
  }
  check(result.row && result.local && result.web, 'Picker functions missing')
  return result
}

function matchBranches(wasm, {row, local, web}) {
  // The row's prefix varies with the encoding of unrelated function indices.
  // Match the entire two-branch suffix and both callees below.
  check(local.size === 825 && web.size === 632, 'Picker function changed')
  const call = fn => Buffer.concat([Buffer.of(16),leb(fn.index)])
  const from = call(local), to = call(web)
  check(from.length === 4 && to.length === 4 && !from.equals(to), 'Changed call encoding')
  // Both paths load the same receiver and workspace, then set a Go return PC.
  const hex = s => Buffer.from(s,'hex')
  const args = hex('20012001290398013703002001ad42087ca72001290370370300200141086b22012400200142')
  const branch = (resume, target) => Buffer.concat([args,leb(row.pc*65536+resume),hex('3703004100'),target])
  const tail = Buffer.concat([
    hex('200129037050ad50450440413221000c070b0b'),
    branch(47,to),hex('230021010d060b413221000c040b'),
    branch(49,from),hex('230021010d040b0b200141d0016a22012400200141086a2201240041000f0b0b000b41010b')
  ])
  const body = wasm.subarray(row.start,row.start+row.size)
  check(body.subarray(-tail.length).equals(tail) &&
    body.indexOf(from) === body.lastIndexOf(from) && body.indexOf(to) === body.lastIndexOf(to),
    'Unrecognized picker branches')
  return [row.start + body.indexOf(from), [...from], [...to]]
}

// These strings are dependencies of the Web adapters. Their disappearance
// warrants review, even if the local JS fixtures still pass.
function missingHooks(wasm) {
  const hooks = {
    editor:['mygo-window'], accounts:['ui-prefs.json','alma-native:','herdr.launch.','/api/herdr/accounts'],
    models:['/api/herdr/models','--reasoning='], images:['/api/herdr/file'],
    quota:['/api/quotas'], folders:['/api/herdr/dirs']
  }
  return Object.keys(hooks).filter(key=>hooks[key].some(s=>!wasm.includes(s)))
}

function planFor(file, hash, review = []) {
  const wasm = gunzipSync(fs.readFileSync(file), {maxOutputLength:256 << 20})
  check(createHash('sha256').update(wasm).digest('hex').slice(0,12) === hash, 'Asset hash mismatch')
  check(WebAssembly.validate(wasm), 'Invalid WASM')
  review.push(...missingHooks(wasm))
  check(!review.includes('folders'), 'Directory API changed')
  const plan = matchBranches(wasm,pickerFunctions(wasm))
  wasm.set(plan[2],plan[0])
  check(WebAssembly.validate(wasm), 'Invalid adapted WASM')
  return plan
}
module.exports = {planFor, matchBranches, missingHooks}
