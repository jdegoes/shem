// Ticket 455: the runner's liveness phase (test/run-file.mjs). A file the manifest marks `"phase": "liveness"` starts
// only once every other file of the run has ended, and those files run under a budget of at most `LIVENESS_WIDTH`
// cores: beside the rest of shem-cluster's suite, the files a storage probe judges found their storage saturated.
// A toy package at width 8: one ordinary file, and six liveness files of a core each. Each file says when it started
// and ended; a liveness file waits until all six have started, or 2 s, so any that the runner starts together are
// seen together (no sleep decides it: under a runner that starts them all at once, all six overlap).
// - PH-1 no liveness file starts while the ordinary file still runs;
// - PH-2 at most LIVENESS_WIDTH (4) liveness files run at once, though the width is 8;
// - PH-3 and PH-4 the same under a shared budget (`SHEM_TEST_BROKER`, as code/test-all.mjs runs it).
// `--mutants` runs them again on copies of the runner, each mutated, each failing exactly its cases:
// `phase-dropped` (the liveness files queued with the rest: PH-1 to PH-4) and `cap-ignored` (the phase at the run's
// whole width: PH-2 and PH-4).
//   node test/phase-check.mjs [--mutants]
import { spawn } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { serveBudget } from "./budget.mjs"

const here = fileURLToPath(new URL(".", import.meta.url))
const WIDTH = 8, LIVENESS = 6
const { LIVENESS_WIDTH } = await import(join(here, "run-file.mjs"))
const toy = (name) => `import { appendFileSync, readFileSync } from "node:fs"
const events = process.env.PHASE_EVENTS
const at = () => performance.timeOrigin + performance.now()
appendFileSync(events, "start ${name} " + at() + "\\n")
const starts = () => readFileSync(events, "utf8").split("\\n").filter((l) => l.startsWith("start l")).length
const until = at() + ${name.startsWith("l") ? 2000 : 500}
const wait = setInterval(() => {
  if (${name.startsWith("l") ? `starts() < ${LIVENESS} && ` : ""}at() < until) return
  clearInterval(wait)
  appendFileSync(events, "end ${name} " + at() + "\\n")
  console.log("ok - TOY ${name}")
}, 10)
`
const NAMES = ["a0", ...Array.from({ length: LIVENESS }, (_, i) => `l${i}`)]

/** The toy suite run by the runner in `runnerDir`, with a shared budget or without: its exit and each file's span. */
const run = async (runnerDir, brokered) => {
  const work = mkdtempSync(join(tmpdir(), "shem-phase-"))
  let broker
  try {
    const root = join(work, "pkg"), events = join(work, "events")
    mkdirSync(join(root, "test"), { recursive: true })
    writeFileSync(events, "")
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "phase-toy", type: "module" }))
    const manifest = { test: Object.fromEntries(NAMES.map((n) => [n, { oks: 1, wall: 1, cpu: 1, kind: "cpu", deadline: 60, ...(n.startsWith("l") ? { phase: "liveness" } : {}) }])) }
    writeFileSync(join(root, "test", "manifest.json"), JSON.stringify(manifest))
    for (const n of NAMES) writeFileSync(join(root, "test", `${n}.mjs`), toy(n))
    writeFileSync(join(root, "test", "run.mjs"), `import { runSuite } from ${JSON.stringify(join(runnerDir, "run-file.mjs"))}
await runSuite({ root: ${JSON.stringify(root)}, suite: "test", steps: ${JSON.stringify(NAMES.map((n) => ({ name: n, file: `test/${n}.mjs` })))} })
`)
    const env = { ...process.env, SHEM_TEST_WIDTH: String(WIDTH), PHASE_EVENTS: events, SHEM_TEST_BASE: work, SHEM_TEST_FAILURES: join(work, "failures") }
    delete env.SHEM_TEST_BROKER
    if (brokered) { const sock = join(work, "b.sock"); broker = await serveBudget(sock, WIDTH, []); env.SHEM_TEST_BROKER = sock }
    const { code, output } = await new Promise((resolve) => {
      const c = spawn(process.execPath, [join(root, "test", "run.mjs")], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] })
      let output = ""
      c.stdout.on("data", (d) => { output += d }); c.stderr.on("data", (d) => { output += d })
      c.on("close", (code) => resolve({ code, output }))
    })
    const spans = {}
    for (const l of readFileSync(events, "utf8").split("\n").filter(Boolean)) {
      const [what, name, t] = l.split(" ")
      spans[name] ??= {}
      spans[name][what] = Number(t)
    }
    return { code, output, spans }
  } finally { await broker?.close(); rmSync(work, { recursive: true, force: true }) }
}
/** What is wrong with a run, as the phase has it: [order, cap]. */
const judge = ({ code, output, spans }) => {
  const harness = []
  if (code !== 0) harness.push(`HARNESS: the toy suite failed (exit ${code}): ${output.slice(-600)}`)
  for (const n of NAMES) if (spans[n]?.start === undefined || spans[n]?.end === undefined) harness.push(`HARNESS: ${n} did not start and end`)
  if (harness.length > 0) return { harness }
  const lives = NAMES.filter((n) => n.startsWith("l"))
  const early = lives.filter((n) => spans[n].start < spans.a0.end)
  const order = early.length === 0 ? [] : [`${early.join(", ")} started while a0 ran (it ended at +${Math.round(spans.a0.end - spans.a0.start)} ms)`]
  // (the most liveness files running at once: counted at each start)
  const most = Math.max(...lives.map((n) => lives.filter((m) => spans[m].start <= spans[n].start && spans[m].end > spans[n].start).length))
  const cap = most <= LIVENESS_WIDTH ? [] : [`${most} liveness files ran at once, more than ${LIVENESS_WIDTH}`]
  return { order, cap }
}
const CASES = [["PH-1", false, "order", "no liveness file starts while another file runs"], ["PH-2", false, "cap", `at most ${LIVENESS_WIDTH} liveness files run at once at width ${WIDTH}`],
  ["PH-3", true, "order", "under a shared budget, no liveness file starts while another file runs"], ["PH-4", true, "cap", `under a shared budget, at most ${LIVENESS_WIDTH} liveness files run at once`]]
let failed = false
const say = (name, wrong) => { if (wrong.length === 0) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${wrong.join("; ")}`) } }
/** Each case's failures, against runs by the runner in `dir` (harness errors kept apart). */
const cases = async (dir) => {
  const plain = judge(await run(dir, false)), brokered = judge(await run(dir, true))
  return CASES.map(([id, b, key, what]) => { const j = b ? brokered : plain; return { id, what, wrong: j.harness ?? j[key] } })
}

for (const { id, what, wrong } of await cases(here)) say(`${id} ${what}`, wrong)

if (process.argv[2] === "--mutants") {
  const MUTANTS = {
    "phase-dropped": { edits: [['const later = queue.filter((s) => entries[s.name]?.phase === "liveness")', "const later = queue.filter(() => false)"]], fails: ["PH-1", "PH-2", "PH-3", "PH-4"] },
    "cap-ignored": { edits: [["const cap = Math.min(budget, LIVENESS_WIDTH)", "const cap = budget"]], fails: ["PH-2", "PH-4"] },
  }
  for (const [name, { edits, fails }] of Object.entries(MUTANTS)) {
    const copy = mkdtempSync(join(tmpdir(), "shem-phase-mutant-"))
    try {
      for (const f of ["budget.mjs", "remove.mjs", "lock.mjs", "hang-report.mjs"]) cpSync(join(here, f), join(copy, f))
      let text = readFileSync(join(here, "run-file.mjs"), "utf8"), applies = true
      for (const [from, to] of edits) {
        if (text.split(from).length !== 2) { say(`mutant ${name}`, [`does not apply: ${from}`]); applies = false; continue }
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
