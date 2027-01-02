// Ticket 105: a file the runner judged hung that ends on its own while the runner waits for its hang report
// (test/run-file.mjs). Before, the wait's next look read the file's output after `finish` had closed it: the runner
// died with `EBADF: bad file descriptor, read` and every other file's verdict was lost (Cluster's npm test, 2026-12-25
// on main's base and 2026-12-31 in ticket 455's confirmation, pre-read judged hung at 14.5 s), or, the descriptor
// reused, it read another file's output without an error. A toy suite: one file, silent past a 500 ms deadline, that
// ends on the runner's SIGUSR2 with no report (its hang-report listener removed), and one that runs on until the toy
// has been finished, so the runner stays. The runner's hook `SHEM_RUN_HOLD_WAIT_FOR_TESTING` holds the wait's looks
// until the file has been finished, says when a file is, and says each look after and each read of a closed output
// (which a reused descriptor can make silent). So the order the race needs is forced, not hoped for: the other file
// ends only once the toy's finish is said, and then past one period of the wait's looks, so a wait left running has
// looked before the runner sees the other file end (Node runs due timers in the order they fall due). Before ticket
// 583 the other file ran a fixed 2 s: a hang judged after it (the deadline stretched by load) came with the runner
// ending, no look after, and `unguarded` went uncaught:
// - HR-1 the file is reported hung in the run's own words, the runner surviving, and its output is never read once
//   closed;
// - HR-2 the wait ends with the file: it takes no look after the file was finished.
// `--mutants` runs them again on copies of the runner, each mutated, each failing exactly its cases:
// `clear-dropped` (finish leaves the wait running: HR-2; its read still does nothing on a closed output) and
// `unguarded` (that, and read() reading a closed output, as the runner was: HR-1 and HR-2).
//   node test/hang-race-check.mjs [--mutants]
import { spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const here = fileURLToPath(new URL(".", import.meta.url))
const toy = `process.removeAllListeners("SIGUSR2")
process.on("SIGUSR2", () => process.exit(0))
console.log("# toy: silent from here")
setInterval(() => {}, 1000)
`
// (a second file, running on after the toy ends, as a suite's other files do: the runner stays, and a wait left
// running looks again. It speaks every 100 ms, under the 500 ms deadline; once the hook says the toy was finished, it
// passes a wait's period later and a millisecond, so the runner's next look of a wait left running falls due before
// the runner's tick that can see it end: ticket 583)
const WAIT_PERIOD = 100
const other = (looks) => `import { existsSync, readFileSync } from "node:fs"
const t = setInterval(() => console.log("# other: on"), 100)
const latch = setInterval(() => {
  if (!existsSync(${JSON.stringify(looks)}) || !readFileSync(${JSON.stringify(looks)}, "utf8").split("\\n").includes("finished toy")) return
  clearInterval(latch)
  setTimeout(() => { clearInterval(t); console.log("ok - OTHER the other file passes") }, ${WAIT_PERIOD + 1})
}, 10)
`

/** The toy suite run by the runner in `runnerDir`: its exit, its output, and the looks its wait took after finish. */
const run = async (runnerDir) => {
  const work = mkdtempSync(join(tmpdir(), "shem-hang-race-"))
  try {
    const root = join(work, "pkg"), looks = join(work, "looks")
    mkdirSync(join(root, "test"), { recursive: true })
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "hang-race-toy", type: "module" }))
    writeFileSync(join(root, "test", "manifest.json"), JSON.stringify({ test: { toy: { oks: 1, wall: 1, cpu: 0.1, kind: "timer", deadline: 60 }, other: { oks: 1, wall: 2, cpu: 0.1, kind: "timer", deadline: 60 } } }))
    writeFileSync(join(root, "test", "toy.mjs"), toy)
    writeFileSync(join(root, "test", "other.mjs"), other(looks))
    writeFileSync(join(root, "test", "run.mjs"), `import { runSuite } from ${JSON.stringify(join(runnerDir, "run-file.mjs"))}
await runSuite({ root: ${JSON.stringify(root)}, suite: "test", steps: [{ name: "toy", file: "test/toy.mjs" }, { name: "other", file: "test/other.mjs" }] })
`)
    const env = { ...process.env, SHEM_TEST_WIDTH: "2", SHEM_RUN_SILENT_MS: "500", SHEM_RUN_HOLD_WAIT_FOR_TESTING: looks, SHEM_TEST_BASE: work, SHEM_TEST_FAILURES: join(work, "failures") }
    delete env.SHEM_TEST_BROKER
    const { code, output } = await new Promise((resolve) => {
      const c = spawn(process.execPath, [join(root, "test", "run.mjs")], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] })
      let output = ""
      c.stdout.on("data", (d) => { output += d }); c.stderr.on("data", (d) => { output += d })
      c.on("close", (code) => resolve({ code, output }))
    })
    const after = existsSync(looks) ? readFileSync(looks, "utf8").split("\n").filter(Boolean) : []
    return { code, output, after }
  } finally { rmSync(work, { recursive: true, force: true }) }
}
/** What is wrong with a run, by case. */
const judge = ({ code, output, after }) => {
  const hr1 = [], hr2 = [], reads = after.filter((l) => l.startsWith("a read")).length, looks = after.filter((l) => l.startsWith("a look")).length
  if (!output.includes("# toy: silent from here")) return { harness: [`HARNESS: the toy never ran: ${output.slice(-400)}`] }
  if (output.includes("the runner failed")) hr1.push(`the runner died: ${output.split("\n").find((l) => l.includes("the runner failed"))}`)
  else if (!output.includes("not ok - toy: hung") || code !== 1) hr1.push(`the toy was not reported hung in the run's own words (exit ${code}): ${output.slice(-400)}`)
  if (reads > 0) hr1.push(`the file's output was read ${reads} time${reads === 1 ? "" : "s"} after it was closed`)
  if (looks > 0) hr2.push(`the wait took ${looks} look${looks === 1 ? "" : "s"} after the file was finished`)
  return { hr1, hr2 }
}
const CASES = [["HR-1", "hr1", "a hung file that ends during its hang report's wait is reported hung, the runner surviving, its output never read once closed"],
  ["HR-2", "hr2", "the hang report's wait ends with the file: no look after it was finished"]]
let failed = false
const say = (name, wrong) => { if (wrong.length === 0) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${wrong.join("; ")}`) } }
const cases = async (dir) => { const j = judge(await run(dir)); return CASES.map(([id, key, what]) => ({ id, what, wrong: j.harness ?? j[key] })) }

for (const { id, what, wrong } of await cases(here)) say(`${id} ${what}`, wrong)

if (process.argv[2] === "--mutants") {
  const CLEAR = "    clearInterval(tick)\n    clearInterval(wait)\n", GUARD = "    if (closed) return\n"
  // (the other file's latch waits out one period of the wait's looks: a runner whose wait looks at another period is a
  // harness error here, not a mutant let through)
  if (!readFileSync(join(here, "run-file.mjs"), "utf8").includes(`    }, ${WAIT_PERIOD})\n  }, 250)\n`)) { say("mutants", [`HARNESS: the runner's wait no longer looks every ${WAIT_PERIOD} ms`]); process.exit(2) }
  const MUTANTS = {
    "clear-dropped": { edits: [[CLEAR, "    clearInterval(tick)\n"]], fails: ["HR-2"] },
    "unguarded": { edits: [[CLEAR, "    clearInterval(tick)\n"], [GUARD, ""]], fails: ["HR-1", "HR-2"] },
  }
  for (const [name, { edits, fails }] of Object.entries(MUTANTS)) {
    const copy = mkdtempSync(join(tmpdir(), "shem-hang-race-mutant-"))
    try {
      for (const f of ["budget.mjs", "remove.mjs", "lock.mjs", "hang-report.mjs"]) cpSync(join(here, f), join(copy, f))
      let text = readFileSync(join(here, "run-file.mjs"), "utf8"), applies = true
      for (const [from, to] of edits) {
        if (text.split(from).length !== 2) { say(`mutant ${name}`, [`does not apply: ${JSON.stringify(from)}`]); applies = false; continue }
        text = text.replace(from, to)
      }
      if (!applies) continue
      writeFileSync(join(copy, "run-file.mjs"), text)
      const got = await cases(copy)
      const harness = got.filter((c) => c.wrong.some((w) => w.startsWith("HARNESS")))
      const caught = got.filter((c) => c.wrong.length > 0).map((c) => c.id)
      say(`mutant ${name} fails exactly ${fails.join(", ")}`, harness.length > 0 ? harness.flatMap((c) => c.wrong) : JSON.stringify(caught) === JSON.stringify(fails) ? [] : [`it failed ${caught.join(", ") || "none"}`])
    } finally { rmSync(copy, { recursive: true, force: true }) }
  }
}
process.exit(failed ? 1 : 0)
