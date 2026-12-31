// The SQLite store's transaction gate (ticket 304): `sqliteStore` (src/shem/internal/launch.ts) tries a write
// again each time it meets another process's lock, which is sound only in autocommit. Inside a deferred transaction a
// BUSY on its upgrade from read to write never clears by retrying the statement: two such transactions wait on each
// other for ever. So the gate fails, naming the line, when the store's code
//   - opens a transaction that is not `begin immediate` (or `begin exclusive`): a plain or deferred `begin`, or a
//     `savepoint`, which outside a transaction begins a deferred one; or
//   - retries a statement inside a transaction: `retried` must refuse a BUSY when the connection is in one
//     (`if (open()) return Effect.die(e)`, after a BUSY is said).
// Scanned: launch.ts from `SQLITE_READ_WAIT` to the end of `sqliteStore`.
//
//   node test/sqlite-begin-gate.mjs             scans; exits 1 with one line per finding
//   node test/sqlite-begin-gate.mjs --mutants   also plants each kind of finding in a copy of the store's code and
//                                               requires the scan to flag it, and `begin immediate` not to be flagged
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const GUARD = "if (open()) return Effect.die(e)"

/** The store's code: from `SQLITE_READ_WAIT` to the end of `sqliteStore`. */
export const storeOf = (text) => {
  const a = text.indexOf("const SQLITE_READ_WAIT")
  const b = text.indexOf("export const sqliteStore")
  const c = b < 0 ? -1 : text.indexOf("\n})\n", b)
  if (a < 0 || b < 0 || c < 0) return undefined
  return { text: text.slice(a, c + 4), line: text.slice(0, a).split("\n").length }
}
/** The findings in the store's code: `line: what` each. */
export const findingsIn = (store) => {
  const out = []
  store.text.split("\n").forEach((l, i) => {
    if (/^\s*(\/\/|\/?\*)/.test(l)) return
    for (const m of l.matchAll(/["'`]\s*(begin\b[^"'`]*|savepoint\b[^"'`]*)/gi)) {
      if (!/^begin\s+(immediate|exclusive)\b/i.test(m[1])) out.push(`${store.line + i}: a transaction that is not begin immediate: ${m[1].slice(0, 40)}`)
    }
  })
  if (!store.text.includes(GUARD)) out.push(`${store.line}: retried does not refuse a BUSY inside a transaction (${GUARD})`)
  return out
}

const src = readFileSync(join(root, "src", "shem", "internal", "launch.ts"), "utf8")
const store = storeOf(src)
if (store === undefined) { console.log("not ok - sqlite-begin-gate: the store's code is not found in launch.ts"); process.exit(1) }
const found = findingsIn(store)
for (const f of found) console.log(`not ok - sqlite-begin-gate: launch.ts:${f}`)
let bad = found.length > 0
if (process.argv.includes("--mutants")) {
  const at = "  const open = () => w.isTransaction\n"
  if (!store.text.includes(at)) { console.log("not ok - sqlite-begin-gate mutants: the plant point is not found"); process.exit(1) }
  const plant = (what, from, to) => ({ what, text: store.text.replace(from, to) })
  const planted = [
    plant("plain-begin", at, at + '  w.exec("begin")\n'),
    plant("deferred-begin", at, at + "  const tx = w.prepare(`BEGIN DEFERRED`)\n"),
    plant("savepoint", at, at + "  w.exec('savepoint s1')\n"),
    plant("retried-in-transaction", GUARD, "if (false) return Effect.die(e)")
  ]
  for (const p of planted) {
    const n = findingsIn({ text: p.text, line: store.line }).length
    if (n === 0) { bad = true; console.log(`not ok - sqlite-begin-gate mutant ${p.what}: not flagged`) }
    else console.log(`ok - sqlite-begin-gate mutant ${p.what}: flagged`)
  }
  const fine = findingsIn({ text: store.text.replace(at, at + '  w.exec("begin immediate")\n'), line: store.line }).length
  if (fine !== 0) { bad = true; console.log("not ok - sqlite-begin-gate lookalike begin-immediate: flagged") }
  else console.log("ok - sqlite-begin-gate lookalike begin-immediate: not flagged")
}
if (!bad) console.log("ok - sqlite-begin-gate: the store opens no transaction but begin immediate, and retries no statement inside one")
process.exit(bad ? 1 : 0)
