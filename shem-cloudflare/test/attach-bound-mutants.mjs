// The mutants of an attach's bound on Cloudflare (decision 517, applied where the attach is served: the actor's object
// answers `{"left":true}` at the bound and ends the attach there, its invocation running on; decision 662), each
// judged by test/ticket32-retention.mjs's T32-CF13 (the real ATTACH_BOUND, run alone: SHEM_T32_CF_ONLY):
// - object-never-leaves: the object ignores the bound (src/shem-cloudflare.ts's `attach`): the first attach is not
//   answered "still running" at its bound.
// - leave-interrupts: at its bound the object interrupts the invocation instead of leaving it running: the call
//   through Http.provider, attached again, ends interrupted.
// - leave-beside-the-end: the Worker's port takes no bound (`appliesBound` unread), so Http.handler leaves by its own
//   clock and nothing tells the object, whose request is then cut as the answer ends: leaving rests on the order of
//   messages beside the answer, the shape this replaced (a `/detach` sent before the abort, which the runtime
//   reordered as a stream's answer ended). The call through Http.provider ends interrupted.
// T32-CF13 bundles the Worker from `src` (esbuild, no type check), so each mutant edits a private copy of this
// package's `src` and `test` (core's `privateCopy`, under the temp folder, ticket 329; the package's `node_modules` linked in), which goes after its
// run. Resolution, recorded: the edited file of each copy, the control's too, gets a first line that logs a mark from
// inside the Worker (`shem-mutant-mark <label>`); a run without its mark is a harness error, as are a crash, a timeout
// and no verdict line. A control first (CF13 unmutated must pass), then each mutant, caught only when CF13 fails in its
// own words (`expect`, in the `not ok` line or the lines under it). Prints `ok - ...` or `not ok - ...`; exits 0 every
// mutant caught, 1 a verdict wrong, 2 a harness error. It is a file of `npm test` (test/manifest.json). Logs go in `[log dir]` (by default one under TMPDIR, removed
// when every verdict is right): node test/attach-bound-mutants.mjs [log dir]
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { applied, checkEdits, exactSetsOrExit, keepLogs, privateCopy } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const given = process.argv[2]
const logDir = given ?? join(tmpdir(), `cf-attach-bound-mutants-${process.pid}`)
const CHECK = "T32-CF13"
const FILE = "src/shem-cloudflare.ts"
const mutants = [
  { name: "object-never-leaves", edits: [["if (bound !== undefined && !signal.aborted) leaving = setTimeout(", "if (false) leaving = setTimeout("]], expect: "the first attach past its bound" },
  { name: "leave-interrupts", edits: [["over = true; leftQuietly = true; forget()", "over = true; forget(); this.stopPersistently(() => this.interrupt(name, handle))"]], expect: "the call through Http.provider, past its bound" },
  { name: "leave-beside-the-end", edits: [["const atBound = ops.appliesBound === true ? events.atBound : undefined", "const atBound = undefined"]], expect: "the call through Http.provider, past its bound" }
]
// (each mutant's exact set of failing checks, ticket 171, as a run of this batch alone printed it; a batch with a
// mutant without one is refused, the rule runBatch keeps: decision 1075, tickets 479 and 480)
const EXACT = {
  "object-never-leaves": ["T32-CF13 over HTTP an attach past ATTACH_BOUND answers still running, its invocation running on, and Http.provider attaches again to the end"],
  "leave-interrupts": ["T32-CF13 over HTTP an attach past ATTACH_BOUND answers still running, its invocation running on, and Http.provider attaches again to the end"],
  "leave-beside-the-end": ["T32-CF13 over HTTP an attach past ATTACH_BOUND answers still running, its invocation running on, and Http.provider attaches again to the end"]
}
const sets = exactSetsOrExit({ title: "attach-bound (Cloudflare)", mutants, exact: EXACT })
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (process.argv.includes("--check")) process.exit(checkEdits({ title: "cloudflare attach-bound mutants", root, mutants, file: FILE }))

mkdirSync(logDir, { recursive: true })
const verdicts = []
const say = (line) => { console.log(line); verdicts.push(line) }
/** One run of CF13 on a fresh copy with `edits` applied: its output, or why it is a harness error. */
const runOn = (label, edits) => {
  // (a copy of its own under the temp folder, removed alone: ticket 329)
  const own = privateCopy(root, label, ["package.json", "src", "test"])
  const copy = own.copy
  try {
    // (the core's `applied`, as `--check` checks it: ticket 315)
    const made = applied(readFileSync(join(copy, FILE), "utf8"), edits)
    if (made.why !== undefined) return { harness: `the edit does not apply once: ${made.why}` }
    writeFileSync(join(copy, FILE), `console.log("shem-mutant-mark ${label}");\n${made.text}`)
    const r = spawnSync(process.execPath, [join(copy, "test/ticket32-retention.mjs")], { cwd: copy, encoding: "utf8", env: { ...process.env, SHEM_T32_CF_ONLY: CHECK }, timeout: 600_000, maxBuffer: 256 * 1024 * 1024 })
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`
    writeFileSync(join(logDir, `${label}.out`), out)
    if (r.error !== undefined) return { harness: `${r.error.message}` }
    if (!out.includes(`shem-mutant-mark ${label}`)) return { harness: `its edited ${FILE} was not loaded (no mark)` }
    const lines = out.split("\n")
    const i = lines.findIndex((l) => l.startsWith(`ok - ${CHECK} `) || l.startsWith(`not ok - ${CHECK} `))
    if (i < 0) return { harness: `no verdict line for ${CHECK} (exit ${r.status})` }
    if (lines[i].startsWith("ok - ")) return { passed: true, out }
    const cause = [lines[i], ...lines.slice(i + 1).filter((l) => l.startsWith("  "))].join("\n")
    return { passed: false, cause, out }
  } finally { own.remove() }
}

let code = 0
const control = runOn("control", [])
if (control.harness !== undefined || control.passed !== true) {
  say(`not ok - attach-bound (Cloudflare) control: ${control.harness ?? `${CHECK} failed unmutated: ${control.cause}`}`)
  code = 2
} else {
  say(`ok - attach-bound (Cloudflare) control: ${CHECK} passes unmutated`)
  for (const m of mutants) {
    const r = runOn(m.name, m.edits)
    if (r.harness !== undefined) { code = Math.max(code, 2); say(`not ok - attach-bound (Cloudflare) mutant ${m.name}: harness error: ${r.harness}`); continue }
    if (r.passed) { code = Math.max(code, 1); say(`not ok - attach-bound (Cloudflare) mutant ${m.name}: not caught, ${CHECK} passed`); continue }
    if (r.cause.includes(m.expect)) {
      const j = sets.judge(m, control.out, r.out, logDir, control.passed === true)
      if (j.wrong) code = Math.max(code, 1)
      say(`${j.wrong ? "not ok" : "ok"} - attach-bound (Cloudflare) mutant ${m.name} caught by ${CHECK}: "${m.expect}"${j.note}`)
      if (j.paste !== undefined) say(j.paste)
      continue
    }
    code = Math.max(code, 1); say(`not ok - attach-bound (Cloudflare) mutant ${m.name}: not caught by "${m.expect}", ${CHECK} failed otherwise: ${r.cause.slice(0, 400)}`)
  }
}
// (--record-sets: a batch that printed sets to paste does not pass)
const unset = sets.end()
if (unset !== undefined) { say(unset); code = Math.max(code, 1) }
writeFileSync(join(logDir, "verdicts.txt"), verdicts.join("\n") + "\n")
if (code === 0 && given === undefined) rmSync(logDir, { recursive: true, force: true })
else {
  console.log(`# logs: ${logDir}`)
  // (kept for the test runner too, the shared path: ticket 553)
  if (given === undefined) keepLogs(logDir)
}
process.exit(code)
