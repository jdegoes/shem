// The mutants of what one actor's eviction on cloudflare-local says it cut (decision 708), each judged by
// test/evict-cut.mjs run on a private copy of this package's `src` (core's `privateCopy`, a folder of its
// own under the temp folder, ticket 329; the package's `node_modules` linked in;
// SHEM_EVICT_CUT_SRC), which goes after its run, the folder with the last:
// - count-after-abort: the object reads whether a turn is under way after its abort, not in the same step (EC-CF1:
//   the eviction is not seen, or not as cut).
// - never-counted: a serial step is never counted as under way (EC-CF1: a held turn evicted gives false).
// - requests-counted: requests in flight on the object (until each answer's body ends) are counted instead of turns
//   (EC-CF3: a call waiting on a function gives true).
// And the mutants of ticket 125's keep (a cut turn's work resumes, its effect once):
// - invoke-not-kept: a caller's invoke is not kept before its turn (EC-CF1: its caller hears Interrupted, not 7).
// - kept-not-resumed: a caller reconnecting does not have the kept invoke applied (EC-CF1: likewise).
// - kept-not-dropped: a caller's interruption does not drop its kept invoke, so a later try applies it with its caller
//   gone (test/refused-turn.mjs's RG-CF, run on the same copy, SHEM_REFUSED_TURN_SRC: the invoke is still kept).
// The control (the copy unmutated) must pass every check of both tests. Each edited file gets a first line logging a mark
// (`shem-mutant-mark <label>`) from wherever it runs; a run without its mark is a harness error, as are a crash, a
// timeout and no verdict line. A mutant is caught only when its check fails in its own words (`expect`). Prints
// `ok - ...` or `not ok - ...`; exits 0 every verdict right, 1 a verdict wrong, 2 a harness error.
//   node test/evict-cut-mutants.mjs
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { applied, checkEdits, exactSetsOrExit, privateCopy } from "../../shem/test/mutant-run.mjs"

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
    [LOCAL, "this.turnUnderWay)\",\n", "(this.inFlight ?? 0) > 0)\",\n"]] },
  { name: "invoke-not-kept", check: "EC-CF1", expect: /the cut turn's caller hears its real end/, edits: [[HOST,
    "\n          numbered && reconnects(handle) ? { lease: lease ?? \"\" } : undefined)", "\n          undefined)"]] },
  { name: "kept-not-resumed", check: "EC-CF1", expect: /the cut turn's caller hears its real end/, edits: [[HOST, "          await this.resumeKept(name, handle)\n", ""]] },
  { name: "kept-not-dropped", test: "refused-turn.mjs", check: "RG-CF", expect: /the invoke its caller left is still kept/, edits: [[HOST,
    "        if (stored === undefined) return false\n        await this.commit({}, [k, ...partKeysOf(k, stored)])", "        if (stored === undefined || true) return false\n        await this.commit({}, [k, ...partKeysOf(k, stored)])"]] }
]
// (each mutant's exact set of failing checks, ticket 171, as a run of this batch alone printed it; a batch with a
// mutant without one is refused, the rule runBatch keeps: decision 1075, tickets 479 and 480)
const EXACT = {
  "count-after-abort": ["EC-CF1 an actor's object evicted with a turn under way", "EC-CF2 an actor's object evicted idle", "EC-CF3 an actor's object evicted while a call on it waits on a function"],
  "never-counted": ["EC-CF1 an actor's object evicted with a turn under way"],
  "requests-counted": ["EC-CF3 an actor's object evicted while a call on it waits on a function"],
  "invoke-not-kept": ["EC-CF1 an actor's object evicted with a turn under way"],
  "kept-not-resumed": ["EC-CF1 an actor's object evicted with a turn under way"],
  "kept-not-dropped": ["RG-CF a caller over a request that goes away while the storage refuses its turn has nothing of it applied, once the storage recovers"]
}
const sets = exactSetsOrExit({ title: "cloudflare evict-cut mutants", mutants, exact: EXACT })
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (process.argv.includes("--check")) process.exit(checkEdits({ title: "cloudflare evict-cut mutants", root, mutants }))

let wrong = false, harness = false
const say = (line) => console.log(line)
const runOn = (label, edits, test = "evict-cut.mjs") => {
  // (a copy of its own under the temp folder, removed alone: ticket 329)
  const own = privateCopy(root, `evict-cut-${label}`, ["src"])
  const copy = own.copy
  try {
    // (each file's edits in order, the core's `applied`, as `--check` checks them: ticket 315)
    const files = new Map()
    for (const file of new Set(edits.map(([f]) => f))) {
      const made = applied(readFileSync(join(copy, file), "utf8"), edits.filter(([f]) => f === file).map(([, from, to]) => [from, to]))
      if (made.why !== undefined) return { harness: `the edit of ${file} does not apply once: ${made.why}` }
      files.set(file, made.text)
    }
    for (const f of edits.length === 0 ? [HOST] : [...files.keys()]) {
      const text = files.get(f) ?? readFileSync(join(copy, f), "utf8")
      writeFileSync(join(copy, f), `console.log("shem-mutant-mark ${label}");\n${text}`)
    }
    const r = spawnSync(process.execPath, [join(root, "test", test)], { cwd: root, encoding: "utf8", env: { ...process.env, SHEM_EVICT_CUT_SRC: join(copy, "src"), SHEM_REFUSED_TURN_SRC: join(copy, "src") }, timeout: 300_000, maxBuffer: 256 * 1024 * 1024 })
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`
    if (r.error !== undefined) return { harness: r.error.message }
    if (!out.includes(`shem-mutant-mark ${label}`)) return { harness: "its edited source was not loaded (no mark)" }
    return { out }
  } finally { own.remove() }
}
/** The `not ok` block of check `name` (its line and the indented lines under it), or undefined when it passed. */
const failure = (out, name) => {
  const lines = out.split("\n"), at = lines.findIndex((l) => l.startsWith(`not ok - ${name} `))
  if (at < 0) return lines.some((l) => l.startsWith(`ok - ${name} `)) ? undefined : null
  const block = [lines[at]]
  for (let i = at + 1; i < lines.length && lines[i].startsWith("  "); i++) block.push(lines[i])
  return block.join("\n")
}
// (each test's control, its mutants' sets judged against it)
const controls = new Map(), passedControls = new Set()
for (const [test, last] of [["evict-cut.mjs", "EC-CF4"], ["refused-turn.mjs", "RO-CF"]]) {
  const control = runOn("control", [], test)
  controls.set(test, control.out ?? "")
  if (control.harness !== undefined) { say(`not ok - evict-cut-mutants: control (${test}): harness error: ${control.harness}`); harness = true }
  else if (/^not ok - /m.test(control.out) || !new RegExp(`^ok - ${last} `, "m").test(control.out)) { say(`not ok - evict-cut-mutants: control: ${test} unmutated did not pass\n${control.out.split("\n").filter((l) => /^(not )?ok - |^  /.test(l)).join("\n")}`); wrong = true }
  else { passedControls.add(test); say(`ok - evict-cut-mutants: control passes ${test}`) }
}
for (const m of mutants) {
  const r = runOn(m.name, m.edits.map(([f, a, b]) => [f, a, b]), m.test)
  if (r.harness !== undefined) { say(`not ok - evict-cut-mutant ${m.name}: harness error: ${r.harness}`); harness = true; continue }
  const f = failure(r.out, m.check)
  if (f === null) { say(`not ok - evict-cut-mutant ${m.name}: harness error: no verdict of ${m.check}`); harness = true }
  else if (f === undefined) { say(`not ok - evict-cut-mutant ${m.name}: not caught (${m.check} passed)`); wrong = true }
  else if (!m.expect.test(f)) { say(`not ok - evict-cut-mutant ${m.name}: ${m.check} failed, not in its own words:\n${f}`); wrong = true }
  else {
    // (its control: the one of the test it runs, evict-cut.mjs when it names none, as runOn's default)
    const test = m.test ?? "evict-cut.mjs"
    const j = sets.judge(m, controls.get(test) ?? "", r.out, undefined, passedControls.has(test))
    if (j.wrong) wrong = true
    say(`${j.wrong ? "not ok" : "ok"} - evict-cut-mutant ${m.name}: caught by ${m.check}${j.note}`)
    if (j.paste !== undefined) say(j.paste)
  }
}
// (--record-sets: a batch that printed sets to paste does not pass)
const unset = sets.end()
if (unset !== undefined) { say(unset); wrong = true }
process.exit(harness ? 2 : wrong ? 1 : 0)
