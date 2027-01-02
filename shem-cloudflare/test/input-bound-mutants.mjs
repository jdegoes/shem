// The mutants of Cloudflare's input bound (ticket 111), each judged by test/input-bound.mjs run on a private copy of
// this package's `src` (core's `privateCopy`, under the temp folder, ticket 329; the package's `node_modules` linked in;
// SHEM_INPUT_BOUND_SRC), which goes after its run, the folder with the last:
// - port-not-applies: the Worker's port does not say it tells each element applied, so its caller sends as its input
//   comes (IBCF1: the caller takes past the bound).
// - fn-answered-stored: a function object answers a Worker port's element once stored, not once its run takes it
//   (IBCF4: the client's body is read past the bound).
// - interrupt-behind-take: a function object answers that element only once its run takes it, so what its caller
//   sends after, its interruption among them, waits for the take (IBCF5: the run is not interrupted).
// - actor-streams-unbounded: an element an actor sends another actor is counted on no stream, so a turn sends it
//   whatever its receiver holds (IBCF2: the caller takes past the four streams' bounds).
// - fn-input-applied-stored: an element an actor sends a function call counts as applied once the function object
//   stored it, not once the run took it (IBCF3: the caller takes past the bound).
// The control (the copy unmutated) must pass every check. Each edited file gets a first line logging a mark
// (`shem-mutant-mark <label>`) from wherever it runs; a run without its mark is a harness error, as are a crash, a
// timeout and no verdict line. A mutant is caught only when its check fails in its own words (`expect`). Prints
// `ok - ...` or `not ok - ...`; exits 0 every verdict right, 1 a verdict wrong, 2 a harness error.
//   node test/input-bound-mutants.mjs
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { applied, checkEdits, exactSetsOrExit, privateCopy } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const HOST = "src/shem-cloudflare.ts"
const past = /past the \d+ the bounds leave it/
const mutants = [
  { name: "port-not-applies", check: "IBCF1", expect: past, edits: [[HOST, "        applies: true,\n", ""]] },
  { name: "fn-answered-stored", check: "IBCF4", expect: past, edits: [[HOST, "if ((body as { taken?: boolean }).taken !== true || taken === undefined) return", "if (true) return"]] },
  { name: "interrupt-behind-take", check: "IBCF5", expect: /its run not interrupted within 30 s/, edits: [[HOST,
    "if ((body as { taken?: boolean }).taken !== true || taken === undefined) return new Response(\"ok\")", "if ((body as { taken?: boolean }).taken === true) await taken\n        return new Response(\"ok\")"]] },
  { name: "actor-streams-unbounded", check: "IBCF2", expect: past, edits: [[HOST,
    "    : o.to.kind === \"actor\" ? streamKeyOf(o.wire.toCaller ? \"out\" : \"in\", o.wire.handle)", "    : o.to.kind === \"actor\" ? undefined"]] },
  { name: "fn-input-applied-stored", check: "IBCF3", expect: past, edits: [[HOST,
    "if (stream !== undefined && !stream.startsWith(\"~fin/\")) this.streamApplied(stream, o.seq!)", "if (stream !== undefined) this.streamApplied(stream, o.seq!)"]] }
]
// (each mutant's exact set of failing checks, ticket 171, as a run of this batch alone printed it; a batch with a
// mutant without one is refused, the rule runBatch keeps: decision 1075, tickets 479 and 480)
const EXACT = {
  "port-not-applies": ["IBCF1 a caller in Effect code to an echoing actor, reading the first only, takes 17 or 18 elements of 1,000,000 characters"],
  "fn-answered-stored": ["IBCF4 a client over HTTP to a function the Worker serves, whose run takes one and holds back"],
  "interrupt-behind-take": ["IBCF5 that client going away while its run holds elements untaken interrupts the run, without the request-signal flag"],
  "actor-streams-unbounded": ["IBCF2 through an actor relaying to an echoing actor, every stream between them holds 8 both ways"],
  "fn-input-applied-stored": ["IBCF3 through an actor feeding a function run that takes one and holds back"]
}
const sets = exactSetsOrExit({ title: "cloudflare input-bound mutants", mutants, exact: EXACT })
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (process.argv.includes("--check")) process.exit(checkEdits({ title: "cloudflare input-bound mutants", root, mutants }))

let wrong = false, harness = false
const say = (line) => console.log(line)
const runOn = (label, edits, only) => {
  // (a copy of its own under the temp folder, removed alone: ticket 329)
  const own = privateCopy(root, `input-bound-${label}`, ["src"])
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
    const env = { ...process.env, SHEM_INPUT_BOUND_SRC: join(copy, "src"), IB_DEBUG: "1" }
    if (only !== undefined) env.IB_ONLY = only; else delete env.IB_ONLY
    const r = spawnSync(process.execPath, [join(root, "test", "input-bound.mjs")], { cwd: root, encoding: "utf8", env, timeout: 600_000, maxBuffer: 256 * 1024 * 1024 })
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
let controlPassed = false
const control = runOn("control", [])
const verdicts = (out) => out.split("\n").filter((l) => /^(not )?ok - |^  /.test(l)).join("\n")
if (control.harness !== undefined) { say(`not ok - input-bound-mutants: control: harness error: ${control.harness}`); harness = true }
else if (/^not ok - /m.test(control.out) || !/^ok - IBCF5 /m.test(control.out)) { say(`not ok - input-bound-mutants: control: input-bound.mjs unmutated did not pass\n${verdicts(control.out)}`); wrong = true }
else { controlPassed = true; say("ok - input-bound-mutants: control passes input-bound.mjs") }
for (const m of mutants) {
  const r = runOn(m.name, m.edits, m.check)
  if (r.harness !== undefined) { say(`not ok - input-bound-mutant ${m.name}: harness error: ${r.harness}`); harness = true; continue }
  const f = failure(r.out, m.check)
  if (f === null) { say(`not ok - input-bound-mutant ${m.name}: harness error: no verdict of ${m.check}`); harness = true }
  else if (f === undefined) { say(`not ok - input-bound-mutant ${m.name}: not caught (${m.check} passed)`); wrong = true }
  else if (!m.expect.test(f)) { say(`not ok - input-bound-mutant ${m.name}: ${m.check} failed, not in its own words:\n${f}`); wrong = true }
  else {
    // (a mutant's run is its check alone, IB_ONLY, and the control every check: its set is the checks it said `not ok` for)
    const j = sets.judge(m, "", r.out, undefined, controlPassed)
    if (j.wrong) wrong = true
    say(`${j.wrong ? "not ok" : "ok"} - input-bound-mutant ${m.name}: caught by ${m.check}${j.note}`)
    if (j.paste !== undefined) say(j.paste)
  }
}
// (--record-sets: a batch that printed sets to paste does not pass)
const unset = sets.end()
if (unset !== undefined) { say(unset); wrong = true }
process.exit(harness ? 2 : wrong ? 1 : 0)
