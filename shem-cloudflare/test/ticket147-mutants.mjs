// The mutant of ticket 147 on Cloudflare (decision 1036), judged by test/ticket147.mjs run on a private copy of this
// package's `src` (the core's `privateCopy`, a folder of its own under the temp folder, removed after its run;
// SHEM_CF147_SRC):
// - forgotten-at-once: a call its caller stops is forgotten at once, its fiber only asked to stop, as before the fix
//   (T147-CF1: the call is forgotten while its run's uninterruptible part still runs).
// The control (the copy unmutated) must pass. Each edited file gets a first line logging a mark
// (`shem-mutant-mark <label>`); a run without its mark is a harness error, as are a crash, a timeout and no verdict
// line. A mutant is caught only when its check fails in its own words (`expect`). Prints `ok - ...` or `not ok - ...`;
// exits 0 every verdict right, 1 a verdict wrong, 2 a harness error. `--check`: each mutant's edits apply once (the
// core's `checkEdits`, ticket 315), nothing run.
//   node test/ticket147-mutants.mjs [--check]
import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { applied, checkEdits, exactSetsOrExit, privateCopy } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const HOST = "src/shem-cloudflare.ts"
const mutants = [
  { name: "forgotten-at-once", check: "T147-CF1", expect: /forgotten while its run's uninterruptible part still ran/, edits: [[HOST,
    // (in stopRunning, which both a caller's own stop and a keyed run's last caller leaving use: ticket 118 F3)
    "      Effect.runFork(Effect.ensuring(stopReported(fiber, name, handle), Effect.promise(forget)))\n",
    "      Effect.runFork(Fiber.interrupt(fiber))\n      this.ending.delete(handle)\n      await this.fnForget(handle)\n      this.stopped.delete(handle)\n"]] }
]
// (each mutant's exact set of failing checks, ticket 171, as a run of this batch alone printed it; a batch with a
// mutant without one is refused, the rule runBatch keeps: decision 1075, tickets 479 and 480)
const EXACT = {
  "forgotten-at-once": ["T147-CF1 a function call its caller's interruption stops is held until its run's uninterruptible part has ended, then forgotten"]
}
const sets = exactSetsOrExit({ title: "cloudflare ticket147 mutants", mutants, exact: EXACT })
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (process.argv.includes("--check")) process.exit(checkEdits({ title: "cloudflare ticket147 mutants", root, mutants }))

let wrong = false, harness = false
const say = (line) => console.log(line)
const runOn = (label, edits) => {
  // (a copy of its own under the temp folder, removed alone: ticket 329)
  const own = privateCopy(root, `ticket147-${label}`, ["src"])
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
    const r = spawnSync(process.execPath, [join(root, "test", "ticket147.mjs")], { cwd: root, encoding: "utf8", env: { ...process.env, SHEM_CF147_SRC: join(copy, "src") }, timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })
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
if (control.harness !== undefined) { say(`not ok - ticket147-mutants: control: harness error: ${control.harness}`); harness = true }
else if (/^not ok - /m.test(control.out) || !/^ok - T147-CF1 /m.test(control.out)) { say(`not ok - ticket147-mutants: control: ticket147.mjs unmutated did not pass\n${control.out.split("\n").filter((l) => /^(not )?ok - |^  /.test(l)).join("\n")}`); wrong = true }
else { controlPassed = true; say("ok - ticket147-mutants: control passes ticket147.mjs") }
for (const m of mutants) {
  const r = runOn(m.name, m.edits)
  if (r.harness !== undefined) { say(`not ok - ticket147-mutant ${m.name}: harness error: ${r.harness}`); harness = true; continue }
  const f = failure(r.out, m.check)
  if (f === null) { say(`not ok - ticket147-mutant ${m.name}: harness error: no verdict of ${m.check}`); harness = true }
  else if (f === undefined) { say(`not ok - ticket147-mutant ${m.name}: not caught (${m.check} passed)`); wrong = true }
  else if (!m.expect.test(f)) { say(`not ok - ticket147-mutant ${m.name}: ${m.check} failed, not in its own words:\n${f}`); wrong = true }
  else {
    const j = sets.judge(m, control.out, r.out, undefined, controlPassed)
    if (j.wrong) wrong = true
    say(`${j.wrong ? "not ok" : "ok"} - ticket147-mutant ${m.name}: caught by ${m.check}${j.note}`)
    if (j.paste !== undefined) say(j.paste)
  }
}
// (--record-sets: a batch that printed sets to paste does not pass)
const unset = sets.end()
if (unset !== undefined) { say(unset); wrong = true }
process.exit(harness ? 2 : wrong ? 1 : 0)
