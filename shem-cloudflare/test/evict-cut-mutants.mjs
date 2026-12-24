// The mutants of what one actor's eviction on cloudflare-local says it cut (decision 708), each judged by
// test/evict-cut.mjs run on a private copy of this package's `src` (`.mut/<label>/src`, `node_modules` resolved from
// the package above it; SHEM_EVICT_CUT_SRC), which goes after its run:
// - count-after-abort: the object reads whether a turn is under way after its abort, not in the same step (EC-CF1:
//   the eviction is not seen, or not as cut).
// - never-counted: a serial step is never counted as under way (EC-CF1: a held turn evicted gives false).
// - requests-counted: requests in flight on the object (until each answer's body ends) are counted instead of turns
//   (EC-CF3: a call waiting on a function gives true).
// The control (the copy unmutated) must pass every check. Each edited file gets a first line logging a mark
// (`shem-mutant-mark <label>`) from wherever it runs; a run without its mark is a harness error, as are a crash, a
// timeout and no verdict line. A mutant is caught only when its check fails in its own words (`expect`). Prints
// `ok - ...` or `not ok - ...`; exits 0 every verdict right, 1 a verdict wrong, 2 a harness error.
//   node test/evict-cut-mutants.mjs
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const LOCAL = "src/local.mjs", HOST = "src/shem-cloudflare.ts"
const mutants = [
  { name: "count-after-abort", check: "EC-CF1", expect: /a turn under way: cut|was not seen by its object/, edits: [[LOCAL,
    "  \"    evictions.set(u.searchParams.get(\\\"id\\\"), this.turnUnderWay)\",\n  \"    this.evictable.abort(\\\"evicted by shem restart\\\")\",\n",
    "  \"    this.evictable.abort(\\\"evicted by shem restart\\\")\",\n  \"    return Promise.resolve().then(() => { evictions.set(u.searchParams.get(\\\"id\\\"), this.turnUnderWay) })\",\n"]] },
  { name: "never-counted", check: "EC-CF1", expect: /a turn under way: cut/, edits: [[HOST, "this.stepsUnderWay++; try", "try"]] },
  { name: "requests-counted", check: "EC-CF3", expect: /a call waiting on a function is no turn/, edits: [[LOCAL,
    "  `    if (u.pathname !== ${JSON.stringify(EVICT)}) return super.fetch(request)`,\n",
    "  `    if (u.pathname !== ${JSON.stringify(EVICT)}) { this.inFlight = (this.inFlight ?? 0) + 1; const done = () => { this.inFlight-- }; return Promise.resolve(super.fetch(request)).then((r) => r.body === null ? (done(), r) : new Response(r.body.pipeThrough(new TransformStream({ flush: done })), r), (e) => { done(); throw e }) }`,\n"],
    [LOCAL, "this.turnUnderWay)\",\n", "(this.inFlight ?? 0) > 0)\",\n"]] }
]

let wrong = false, harness = false
const say = (line) => console.log(line)
const runOn = (label, edits) => {
  const copy = join(root, ".mut", `evict-cut-${label}`)
  rmSync(copy, { recursive: true, force: true })
  mkdirSync(copy, { recursive: true })
  try {
    cpSync(join(root, "src"), join(copy, "src"), { recursive: true })
    const files = new Map()
    for (const [file, from, to] of edits) {
      const text = files.get(file) ?? readFileSync(join(copy, file), "utf8")
      const at = text.indexOf(from)
      if (at < 0 || text.indexOf(from, at + 1) >= 0) return { harness: `the edit of ${file} does not apply once: ${JSON.stringify(from)}` }
      files.set(file, text.replace(from, to))
    }
    for (const f of edits.length === 0 ? [LOCAL] : [...files.keys()]) {
      const text = files.get(f) ?? readFileSync(join(copy, f), "utf8")
      writeFileSync(join(copy, f), `console.log("shem-mutant-mark ${label}");\n${text}`)
    }
    const r = spawnSync(process.execPath, [join(root, "test", "evict-cut.mjs")], { cwd: root, encoding: "utf8", env: { ...process.env, SHEM_EVICT_CUT_SRC: join(copy, "src") }, timeout: 300_000, maxBuffer: 256 * 1024 * 1024 })
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`
    if (r.error !== undefined) return { harness: r.error.message }
    if (!out.includes(`shem-mutant-mark ${label}`)) return { harness: "its edited source was not loaded (no mark)" }
    return { out }
  } finally { rmSync(copy, { recursive: true, force: true }) }
}
/** The `not ok` block of check `name` (its line and the indented lines under it), or undefined when it passed. */
const failure = (out, name) => {
  const lines = out.split("\n"), at = lines.findIndex((l) => l.startsWith(`not ok - ${name} `))
  if (at < 0) return lines.some((l) => l.startsWith(`ok - ${name} `)) ? undefined : null
  const block = [lines[at]]
  for (let i = at + 1; i < lines.length && lines[i].startsWith("  "); i++) block.push(lines[i])
  return block.join("\n")
}
const control = runOn("control", [])
if (control.harness !== undefined) { say(`not ok - evict-cut-mutants: control: harness error: ${control.harness}`); harness = true }
else if (/^not ok - /m.test(control.out) || !/^ok - EC-CF4 /m.test(control.out)) { say(`not ok - evict-cut-mutants: control: evict-cut.mjs unmutated did not pass\n${control.out.split("\n").filter((l) => /^(not )?ok - |^  /.test(l)).join("\n")}`); wrong = true }
else say("ok - evict-cut-mutants: control passes")
for (const m of mutants) {
  const r = runOn(m.name, m.edits.map(([f, a, b]) => [f, a, b]))
  if (r.harness !== undefined) { say(`not ok - evict-cut-mutant ${m.name}: harness error: ${r.harness}`); harness = true; continue }
  const f = failure(r.out, m.check)
  if (f === null) { say(`not ok - evict-cut-mutant ${m.name}: harness error: no verdict of ${m.check}`); harness = true }
  else if (f === undefined) { say(`not ok - evict-cut-mutant ${m.name}: not caught (${m.check} passed)`); wrong = true }
  else if (!m.expect.test(f)) { say(`not ok - evict-cut-mutant ${m.name}: ${m.check} failed, not in its own words:\n${f}`); wrong = true }
  else say(`ok - evict-cut-mutant ${m.name}: caught by ${m.check}`)
}
process.exit(harness ? 2 : wrong ? 1 : 0)
