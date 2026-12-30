// oplog-cursor.mjs's reader against a stand-in oplog that cuts its pages by budget, as Golem's REST oplog does (ticket
// 287): 250 entries whose sizes make a page of 100 overrun the budget, so pages end short of 100 well before the
// last entry. The reader must answer every entry, in order, the last one (the one a check looks for) included.
// Mutant `count-paged`: the reader that steps `from` by 100 and stops at the first page shorter than 100 (DR-10's
// before 287) must miss it. No Golem server.
//   node scripts/oplog-cursor-check.mjs [--mutants]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const COUNT = 100, BUDGET = 8 * 1024 * 1024, N = 250
// (entries of 0.1 to 0.3 MiB: a page fits about 40 of them, so every page is cut by the budget, never by the count)
const sizeOf = (i) => (1 + (i * 7) % 3) * 100 * 1024
const oplog = Array.from({ length: N }, (_, k) => ({ oplogIndex: k + 1, entry: { type: k + 1 === N ? "Wanted" : "Other" }, size: sizeOf(k + 1) }))
/** One page from `from`: at most COUNT entries and at most BUDGET bytes (at least one), `next` unless it reached the end. */
const page = async (from) => {
  const out = []
  let bytes = 0
  for (let i = from; i <= N && out.length < COUNT; i++) {
    const e = oplog[i - 1]
    if (out.length > 0 && bytes + e.size > BUDGET) break
    out.push(e)
    bytes += e.size
  }
  const last = out.at(-1)?.oplogIndex ?? from - 1
  return { entries: out, next: last < N ? { nextOplogIndex: last + 1 } : undefined }
}
const judge = async (read) => {
  const got = await read(page, 1)
  const idx = got.map((e) => e.oplogIndex)
  const whole = idx.length === N && idx.every((x, k) => x === k + 1)
  const wanted = got.some((e) => e.entry.type === "Wanted")
  const cut = (await page(1)).entries.length
  return { ok: whole && wanted, said: `${idx.length} of ${N} entries read, the wanted one (index ${N}) ${wanted ? "found" : "missed"}; the first page cut at ${cut} by its budget` }
}
const source = readFileSync(join(here, "oplog-cursor.mjs"), "utf8")
const load = async (text) => {
  const dir = mkdtempSync(join(tmpdir(), "oplog-cursor-"))
  try {
    // (its import of oplog-items.mjs named by its full URL: the copy is read from a scratch folder)
    writeFileSync(join(dir, "m.mjs"), text.replace('"./oplog-items.mjs"', JSON.stringify(pathToFileURL(join(here, "oplog-items.mjs")).href)))
    return (await import(pathToFileURL(join(dir, "m.mjs")).href)).oplogEntries
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
let failed = false
// (the stand-in's own premise: its first page is cut short of COUNT by the budget, with entries past it)
const first = await page(1)
if (!(first.entries.length < COUNT && first.next !== undefined)) { failed = true; console.log(`not ok - oplog-cursor: the stand-in does not cut its first page by budget (${first.entries.length} entries)`) }
const r = await judge(await load(source))
console.log(`${r.ok ? "ok" : "not ok"} - oplog-cursor: the reader reads every page by its cursor: ${r.said}`)
failed ||= !r.ok
if (process.argv.includes("--mutants")) {
  const LOOP = "  for (;;) {\n    const j = await page(from)\n    const entries = items(j.entries)\n    all.push(...entries)\n    if (!j.next || entries.length === 0) return all\n    from = j.next.nextOplogIndex\n  }\n"
  const COUNTED = "  for (;; from += 100) {\n    const j = await page(from)\n    const entries = items(j.entries)\n    all.push(...entries)\n    if (entries.length < 100) return all\n  }\n"
  const mutated = source.replace(LOOP, COUNTED)
  if (mutated === source) { failed = true; console.log("not ok - oplog-cursor mutant count-paged: it does not apply (oplog-cursor.mjs changed)") }
  else {
    const m = await judge(await load(mutated))
    if (m.ok) { failed = true; console.log(`not ok - oplog-cursor mutant count-paged: not caught (${m.said})`) }
    else if (!/the wanted one \(index \d+\) missed/.test(m.said)) { failed = true; console.log(`not ok - oplog-cursor mutant count-paged: caught, but the wanted entry was not missed (${m.said})`) }
    else console.log(`ok - oplog-cursor mutant count-paged caught: ${m.said}`)
  }
}
process.exit(failed ? 1 : 0)
