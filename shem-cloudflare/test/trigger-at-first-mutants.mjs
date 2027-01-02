// The mutant of ticket 326's derived bound, judged by test/trigger-at-first.mjs run on a private copy of this package's
// `src` (core's `privateCopy`, under the temp folder, ticket 329; the package's `node_modules` linked in; SHEM_TAF_SRC), which goes after
// its run:
// - refusal-after-layer: a /fn/ request's bad Trigger-At is refused only after its wait for the functions Layer, not
//   before it (TAF-CF1: "it waited on the functions Layer").
// The control (the copy unmutated) must pass every check. A run that did not bundle its copy (its `# bundled from`
// line), a crash, a timeout and no verdict line are harness errors. A mutant is caught only when its check fails in
// its own words. Prints `ok - ...` or `not ok - ...`; exits 0 every verdict right, 1 a verdict wrong, 2 a harness
// error. `--check`: only that each edit applies once.
//   node test/trigger-at-first-mutants.mjs [--check]
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { applied, checkEdits, exactSetsOrExit, privateCopy } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const HOST = "src/shem-cloudflare.ts"
const mutants = [
  { name: "refusal-after-layer", check: "TAF-CF1", expect: /it waited on the functions Layer/, edits: [[HOST,
    "if (atHeader !== null && atGiven === undefined) return new Response(",
    "if (atHeader !== null && atGiven === undefined && !path.startsWith(\"/fn/\")) return new Response("]] }
]
// (each mutant's exact set of failing checks, ticket 171, as a run of this batch alone printed it; a batch with a
// mutant without one is refused, the rule runBatch keeps: decision 1075, tickets 479 and 480)
const EXACT = {
  "refusal-after-layer": ["TAF-CF1 a /fn/ request with a bad Trigger-At while the functions Layer is still building", "TAF-CF2 a /fn/ request with a bad Trigger-At whose functions Layer failed to build"]
}
const sets = exactSetsOrExit({ title: "trigger-at-first", mutants, exact: EXACT })
// (`--check`: the core's one check, ticket 315)
if (process.argv.includes("--check")) process.exit(checkEdits({ title: "trigger-at-first", root, mutants }))

let wrong = false, harness = false
const say = (line) => console.log(line)
const runOn = (label, edits) => {
  // (a copy of its own under the temp folder, removed alone: ticket 329)
  const own = privateCopy(root, `taf-${label}`, ["src"])
  const copy = own.copy
  try {
    for (const [file, from, to] of edits) {
      const r = applied(readFileSync(join(copy, file), "utf8"), [[from, to]])
      if (r.why !== undefined) return { harness: `the edit of ${file} does not apply once: ${r.why}` }
      writeFileSync(join(copy, file), r.text)
    }
    const r = spawnSync(process.execPath, [join(root, "test", "trigger-at-first.mjs")], { cwd: root, encoding: "utf8", env: { ...process.env, SHEM_TAF_SRC: join(copy, "src") }, timeout: 300_000, maxBuffer: 64 * 1024 * 1024 })
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`
    if (r.error !== undefined) return { harness: r.error.message }
    if (!out.includes(`# bundled from ${join(copy, "src")}`)) return { harness: "its copy was not bundled (no `# bundled from` line naming it)" }
    return { out }
  } finally { own.remove() }
}
/** The `not ok` block of check `name` (its line and the indented lines under it), undefined when it passed, null when
 *  neither was said. */
const failure = (out, name) => {
  const lines = out.split("\n"), at = lines.findIndex((l) => l.startsWith(`not ok - ${name} `))
  if (at < 0) return lines.some((l) => l.startsWith(`ok - ${name} `)) ? undefined : null
  const block = [lines[at]]
  for (let i = at + 1; i < lines.length && lines[i].startsWith("  "); i++) block.push(lines[i])
  return block.join("\n")
}
let controlPassed = false
const control = runOn("control", [])
if (control.harness !== undefined) { say(`not ok - trigger-at-first-mutants: control: harness error: ${control.harness}`); harness = true }
else if (/^not ok - /m.test(control.out) || !/^ok - TAF-CF5 /m.test(control.out)) { say(`not ok - trigger-at-first-mutants: control: trigger-at-first.mjs unmutated did not pass\n${control.out.split("\n").filter((l) => l.startsWith("not ok") || l.startsWith("  ")).slice(0, 12).join("\n")}`); harness = true }
else { controlPassed = true; say("ok - trigger-at-first-mutants: control passes trigger-at-first.mjs") }
for (const m of mutants) {
  const r = runOn(m.name, m.edits)
  if (r.harness !== undefined) { say(`not ok - trigger-at-first-mutant ${m.name}: harness error: ${r.harness}`); harness = true; continue }
  const f = failure(r.out, m.check)
  if (f === null) { say(`not ok - trigger-at-first-mutant ${m.name}: harness error: no verdict of ${m.check}`); harness = true }
  else if (f === undefined) { say(`not ok - trigger-at-first-mutant ${m.name}: not caught (${m.check} passed)`); wrong = true }
  else if (!m.expect.test(f)) { say(`not ok - trigger-at-first-mutant ${m.name}: ${m.check} failed, not in its own words:\n${f}`); wrong = true }
  else {
    const j = sets.judge(m, control.out, r.out, undefined, controlPassed)
    if (j.wrong) wrong = true
    say(`${j.wrong ? "not ok" : "ok"} - trigger-at-first-mutant ${m.name}: caught by ${m.check}${j.note}`)
    if (j.paste !== undefined) say(j.paste)
  }
}
// (--record-sets: a batch that printed sets to paste does not pass)
const unset = sets.end()
if (unset !== undefined) { say(unset); wrong = true }
process.exit(harness ? 2 : wrong ? 1 : 0)
