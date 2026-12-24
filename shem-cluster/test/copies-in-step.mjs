// Cluster's suites hold some of Shem's test code as copies, since an installed `shem` ships only its sources' build
// and Cluster's tsc takes no file from outside its package. A copy that must stay in step with Shem's is a file of its
// own here, byte for byte Shem's, and this checks that each still is (`COPIES`): today the unhappy-path table, which
// went stale once (decision 636 changed what a crashed function answers, and only Shem's table followed it).
// The check is mutant-backed: a control (the files as they are) must pass, and each mutant must be caught in its own
// words: a row changed in the copy, a row changed in Shem's file, the copy missing.
// Run by `npm test` before the suite: node test/copies-in-step.mjs
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
/** Each copy and Shem's file it holds, from this package's folder. */
const COPIES = [{ copy: "test/unhappy-table.ts", of: "../shem/test/properties/unhappy-table.ts" }]

/** What is out of step, given how to read a file (undefined: it is missing). */
const outOfStep = (read) => COPIES.flatMap(({ copy, of }) => {
  const mine = read(copy), theirs = read(of)
  if (theirs === undefined) return [`${of} is missing`]
  if (mine === undefined) return [`${copy} is missing (it holds ${of})`]
  if (mine === theirs) return []
  const a = mine.split("\n"), b = theirs.split("\n")
  const line = a.findIndex((l, i) => l !== b[i])
  return [`${copy} differs from ${of} at line ${(line < 0 ? b.length : line) + 1}`]
})
const onDisk = (path) => { const p = join(root, path); return existsSync(p) ? readFileSync(p, "utf8") : undefined }
/** Reads the files on disk, one of them replaced (`text` undefined: missing). */
const changed = (path, text) => (p) => p === path ? text : onDisk(p)
const row = '    case "fn": return o.how === "ok" ? "ok 1" : o.how === "fail" ? \'error "nope"\''
const stale = (text) => {
  const at = text.indexOf(row)
  if (at < 0) throw new Error(`the mutant's row is not in the table: ${row}`)
  const end = text.indexOf("\n", at)
  return text.slice(0, at) + row + ' : "defect"' + text.slice(end)
}

const mutants = [
  { name: "copy-stale", read: changed(COPIES[0].copy, stale(onDisk(COPIES[0].copy) ?? "")), expect: `${COPIES[0].copy} differs from ${COPIES[0].of} at line` },
  { name: "shem-moved-on", read: changed(COPIES[0].of, stale(onDisk(COPIES[0].of) ?? "")), expect: `${COPIES[0].copy} differs from ${COPIES[0].of} at line` },
  { name: "copy-missing", read: changed(COPIES[0].copy, undefined), expect: `${COPIES[0].copy} is missing` }
]

let failed = 0
const control = outOfStep(onDisk)
if (control.length === 0) console.log(`ok - copies in step: ${COPIES.map((c) => c.copy).join(", ")} byte for byte Shem's`)
else { failed++; console.log(`not ok - copies in step: ${control.join("; ")}`) }
for (const m of mutants) {
  const said = outOfStep(m.read)
  if (said.some((s) => s.includes(m.expect))) console.log(`ok - copies in step: mutant ${m.name} caught (${said.join("; ")})`)
  else { failed++; console.log(`not ok - copies in step: mutant ${m.name} not caught in its words (${JSON.stringify(m.expect)}); said ${JSON.stringify(said)}`) }
}
process.exit(failed === 0 ? 0 : 1)
