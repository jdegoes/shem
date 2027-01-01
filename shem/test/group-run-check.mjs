// Ticket 178: a control or mutant the mutant runners kill leaves nothing it started running (test/group-run.mjs, run
// by test/mutant-run.mjs's runBatch for each). A toy batch on a toy package: its control passes, and three mutants of
// its one check each leave a grandchild behind:
// - GR-1: the mutant `term` starts a grandchild that ignores `SIGTERM` and hangs past the batch's timeout: the batch
//   says the timeout as a harness error, and the grandchild is gone after it;
// - GR-2: `stop`, the same with the grandchild stopped by `SIGSTOP`, as ticket 118's F2 lock holder was;
// - GR-3: `escape` starts a grandchild detached (a process group of its own, out of the group kill's reach), waits
//   until the runner has looked at its processes once (the test-only count `GROUP_RUN_LOOKS`), and passes: the batch
//   names the grandchild as a survivor, a harness error, and it is gone after it.
// Gone: no such process, or a zombie, with the toy's tag in its command. `--mutants` runs the batch again on copies of
// the runner, each mutated, and each must fail its cases: `group-not-killed` (the group never killed: GR-1 and GR-2)
// and `survivors-ignored` (no survivor named or killed: GR-3). Any grandchild a run leaves is killed by pid after it,
// its command checked first. (`group-not-killed` is the runner as it was: only the process it started killed.)
// Each mutant is declared a harness error by design (`outcome: HARNESS_ERROR`, ticket 482): it fails no check, so it has
// no exact set, and runBatch passes it only as a harness error. A batch that writes no verdicts (refused at its start)
// fails GR-0 with what runBatch said.
//   node test/group-run-check.mjs [--mutants]
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const here = fileURLToPath(new URL(".", import.meta.url))
/** The toy batch's timeout: what GR-1 and GR-2's mutants hang past (any would do: they hang for good), and what
 *  GR-3's toy must not reach before the runner's first look after its spawn (`LOOK_EVERY`, 1 s, after a node start). */
const TOY_TIMEOUT = 10_000
const TAG = `shem-group-run-toy-${process.pid}`
const toy = `import { spawn } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
const mode = "none"
const dir = process.env.TOY_DIR
const grandchild = (detached) => {
  const c = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000) // ${TAG}"], { stdio: "ignore", detached })
  writeFileSync(dir + "/" + mode + ".pid", String(c.pid))
  return c
}
const looks = () => { try { return readFileSync(process.env.GROUP_RUN_LOOKS, "utf8").split("\\n").length } catch { return 0 } }
if (mode === "none") console.log("ok - TOY1 the toy check passes")
else if (mode === "term") { grandchild(false); setInterval(() => {}, 1000) }
else if (mode === "stop") { const c = grandchild(false); process.kill(c.pid, "SIGSTOP"); setInterval(() => {}, 1000) }
else if (mode === "escape") {
  const c = grandchild(true); c.unref()
  const n = looks()
  const wait = setInterval(() => { if (looks() > n) { clearInterval(wait); console.log("ok - TOY1 the toy check passes") } }, 20)
}
`
/** A grandchild as `ps` has it now: undefined if gone or a zombie, or not the toy's (a pid reused). */
const living = (pid) => {
  let line
  try { line = execFileSync("ps", ["-o", "stat=,command=", "-p", String(pid)], { encoding: "utf8" }).trim() } catch { return undefined }
  if (line === "" || line.startsWith("Z") || !line.includes(TAG)) return undefined
  return line
}

/** The toy batch run by the runner in `runnerDir`: its exit, its verdicts, and each mutant's grandchild left alive. */
const batch = async (runnerDir, label) => {
  const work = mkdtempSync(join(tmpdir(), `shem-group-run-${label}-`))
  try {
    const root = join(work, "pkg"), dir = join(work, "pids"), logDir = join(work, "logs")
    mkdirSync(join(root, "test"), { recursive: true }); mkdirSync(dir)
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "group-run-toy", type: "module" }))
    writeFileSync(join(root, "test", "toy.mjs"), toy)
    const { runBatch, HARNESS_ERROR } = await import(join(runnerDir, "mutant-run.mjs"))
    // (each a harness error by design, declared so: no exact set, since it fails no check, ticket 482)
    const mutant = (name) => ({ name, target: "toy", file: "test/toy.mjs", edits: [['const mode = "none"', `const mode = "${name}"`]], expect: "(never: each is a harness error)", outcome: HARNESS_ERROR })
    // (its lines kept in its verdicts file, not said here: a toy's `not ok` is no verdict of this check. Kept, not
    // dropped: a batch that writes no verdicts, refused at its start, says why in them, ticket 482)
    const log = console.log, said = []
    console.log = (l) => { said.push(String(l)) }
    let code
    try { code = runBatch({ title: "group-run toy", root, logDir, folders: ["test"], timeout: TOY_TIMEOUT,
      targets: { toy: { test: "test/toy.mjs", check: "TOY1", style: "tap", env: { TOY_DIR: dir, GROUP_RUN_LOOKS: join(work, "looks") } } },
      mutants: ["term", "stop", "escape"].map(mutant) }) } finally { console.log = log }
    const written = existsSync(join(logDir, "verdicts.txt"))
    const verdicts = written ? readFileSync(join(logDir, "verdicts.txt"), "utf8") : ""
    const unwritten = written ? undefined : `the toy batch wrote no verdicts (exit ${code}); runBatch said: ${said.join(" | ") || "nothing"}`
    const left = {}
    for (const m of ["term", "stop", "escape"]) {
      const f = join(dir, `${m}.pid`)
      const pid = existsSync(f) ? Number(readFileSync(f, "utf8")) : undefined
      left[m] = { pid, alive: pid === undefined ? undefined : living(pid) }
      // (whatever the verdict, nothing of the toy is left: killed by pid, its command checked)
      if (left[m].alive !== undefined) { try { process.kill(pid, "SIGKILL") } catch {} }
    }
    return { code, verdicts, left, unwritten }
  } finally { rmSync(work, { recursive: true, force: true }) }
}
/** What is wrong with a batch's case `m`, as the fix has it. */
const judge = ({ verdicts, left, unwritten }, m, words) => {
  if (unwritten !== undefined) return [`HARNESS: ${unwritten}`]
  const wrong = [], line = verdicts.split("\n").find((l) => l.includes(` mutant ${m}:`)) ?? ""
  if (left[m].pid === undefined) wrong.push(`HARNESS: the toy started no grandchild`)
  if (left[m].alive !== undefined) wrong.push(`its grandchild ${left[m].pid} is still running after the batch: ${left[m].alive}`)
  if (!line.startsWith("ok - ") || !line.includes("a harness error, as its outcome says") || !line.includes(words)) wrong.push(`the batch did not say "${words}" as the harness error its outcome says: ${line || "(no line)"}`)
  if (m === "escape" && left[m].pid !== undefined && !line.includes(`${left[m].pid} `)) wrong.push(`the survivor is not named by its pid ${left[m].pid}: ${line}`)
  return wrong
}
const CASES = [["GR-1", "term", "timed out"], ["GR-2", "stop", "timed out"], ["GR-3", "escape", "left running outside its process group"]]
let failed = false
const say = (name, wrong) => { if (wrong.length === 0) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${wrong.join("; ")}`) } }

const real = await batch(here, "real")
say("GR-0 the toy batch's control passes", real.unwritten !== undefined ? [real.unwritten] : real.verdicts.includes("ok - group-run toy control: TOY1 passes unmutated") ? [] : [`no passing control: ${real.verdicts.slice(0, 400)}`])
for (const [id, m, words] of CASES) say(`${id} the ${m} mutant's grandchild is gone after its batch, which says "${words}"`, judge(real, m, words))

if (process.argv[2] === "--mutants") {
  const MUTANTS = {
    // (as the runner was before: only the process it started killed, and nothing waited out)
    "group-not-killed": { edits: [['try { if (group !== undefined) process.kill(-group, "SIGKILL") }', 'try { if (group !== undefined) process.kill(group, "SIGKILL") }'],
      ["    if (still.length === 0) break\n", "    break\n"]], fails: ["GR-1", "GR-2"] },
    "survivors-ignored": { edits: [["const survivors = [...seen.values()].filter((p) => p.pgid !== group && now.has(keyOf(p)))", "const survivors = []"]], fails: ["GR-3"] },
  }
  for (const [name, { edits, fails }] of Object.entries(MUTANTS)) {
    const copy = mkdtempSync(join(tmpdir(), `shem-group-run-mutant-`))
    try {
      cpSync(join(here, "mutant-run.mjs"), join(copy, "mutant-run.mjs"))
      let text = readFileSync(join(here, "group-run.mjs"), "utf8")
      for (const [from, to] of edits) {
        if (text.split(from).length !== 2) { say(`mutant ${name}`, [`does not apply: ${from}`]); continue }
        text = text.replace(from, to)
      }
      writeFileSync(join(copy, "group-run.mjs"), text)
      const b = await batch(copy, name)
      const caught = CASES.filter(([id, m, words]) => judge(b, m, words).length > 0).map(([id]) => id)
      say(`mutant ${name} fails exactly ${fails.join(", ")}`, JSON.stringify(caught) === JSON.stringify(fails) ? [] : [`it failed ${caught.join(", ") || "none"}`])
    } finally { rmSync(copy, { recursive: true, force: true }) }
  }
}
process.exit(failed ? 1 : 0)
