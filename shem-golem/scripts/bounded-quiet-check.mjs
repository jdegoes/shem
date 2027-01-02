// bounded.mjs's --quiet (ticket 420): a wait cut by no progress, not by a total wall time. No server: progress is read
// from a file's size (SHEM_BOUNDED_PROGRESS_FILE), which this check writes to, or not, while a command runs 6 s.
//   - quiet-moving: --quiet 2, the file growing every 0.5 s: the command runs its 6 s to its end, exit 0, not cut;
//   - quiet-stalled: --quiet 2, the file left alone (a stalled actor): cut after about 2 s, "bounded: no progress in 2 s",
//     exit 124;
//   - total-moving (the control, the old wait): bounded 2 s, the file growing: cut at 2 s all the same, "no answer".
// quiet-moving is judged by its feed's progress, not by the wall (ticket 618, decision 1416): under load the 0.5 s
// interval fires late and skips, so a cut fails it at once only if it came under 2 s after the feed's last append. A
// later cut was right, the feed having stalled, and the case goes on with the next run, its feed's own, with no count
// (a feed that never writes again is stopped as hung by the silence guard, the line said before naming it).
// Mutant (--mutants), which must fail: quiet-total (bounded.mjs's --quiet a total timer of its seconds, the old wait),
// run on a copy of bounded.mjs in a directory of its own, so nothing in the package is written.
//   node scripts/bounded-quiet-check.mjs [--mutants]
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure.
import { spawn } from "node:child_process"
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const BOUNDED = new URL("./bounded.mjs", import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), "bounded-quiet-")), file = join(dir, "progress")
/** One run of `bounded` over a 6 s command, the file growing every 0.5 s if `moving`: its exit, output and time, and
 *  `gap`, how long before its end the feed last appended. */
const run = (args, moving, bounded = BOUNDED) => new Promise((resolve) => {
  writeFileSync(file, "")
  const t0 = Date.now(), writes = [t0]
  const tick = moving ? setInterval(() => { appendFileSync(file, "x"); writes.push(Date.now()) }, 500) : undefined
  const c = spawn("node", [bounded, ...args, "--", "node", "-e", "setTimeout(() => {}, 6000)"],
    { env: { ...process.env, SHEM_BOUNDED_PROGRESS_FILE: file }, stdio: ["ignore", "pipe", "pipe"] })
  let out = ""
  c.stdout.on("data", (d) => { out += d })
  c.on("close", (code) => {
    const end = Date.now()
    clearInterval(tick)
    resolve({ code, out, ms: end - t0, gap: end - (writes.filter((w) => w <= end).at(-1) ?? t0) })
  })
})
/** quiet-moving on `bounded`: `{ ok }`, or why not. A cut 2 s or more after its feed's last append was right (the feed
 *  stalled): said, and the case goes on with the next run. */
const quietMoving = async (bounded) => {
  for (;;) {
    const m = await run(["--quiet", "2", "-"], true, bounded)
    if (m.code === 0 && !m.out.includes("bounded:") && m.ms >= 6000) return { ok: true }
    if (m.out.includes("bounded: no progress") && m.gap >= 2000) {
      console.log(`# bounded-quiet: quiet-moving: cut ${m.ms} ms in, ${m.gap} ms after its feed's last append, rightly (its feed stalled); going on with its next run's feed`)
      continue
    }
    return { ok: false, why: `exit ${m.code} after ${m.ms} ms, ${m.gap} ms after its feed's last append: ${m.out.slice(0, 200)}` }
  }
}
let failed = false
const check = (name, ok, why) => { if (!ok) failed = true; console.log(ok ? `ok - bounded-quiet ${name}` : `not ok - bounded-quiet ${name}: ${why}`) }
const moving = await quietMoving(BOUNDED)
check("quiet-moving: a command whose agent moves runs to its end", moving.ok, moving.why)
const stalled = await run(["--quiet", "2", "-"], false)
check("quiet-stalled: a command whose agent makes no progress is cut", stalled.code === 124 && stalled.out.startsWith("bounded: no progress in 2 s") && stalled.ms < 6000, `exit ${stalled.code} after ${stalled.ms} ms: ${stalled.out.slice(0, 200)}`)
const total = await run(["2", "-"], true)
check("total-moving (control): the total bound cuts a moving command", total.code === 124 && total.out.startsWith("bounded: no answer in 2 s"), `exit ${total.code} after ${total.ms} ms: ${total.out.slice(0, 200)}`)
if (process.argv.includes("--mutants")) {
  // (quiet-total: --quiet as a total timer, which cuts a moving command at 2 s while its feed still appends)
  const from = "if (quietMode) untilQuiet(closed, progress, Number(seconds) * 1000, 5_000).then((x) => { if (!x.done) stop() }, () => {})"
  const to = "if (quietMode) setTimeout(stop, Number(seconds) * 1000)"
  const src = readFileSync(BOUNDED, "utf8")
  if (!src.includes(from) || !src.includes('import "./env.mjs"')) check("mutant quiet-total", false, "its edit no longer applies")
  else {
    const mdir = mkdtempSync(join(tmpdir(), "bounded-quiet-mut-")), copy = join(mdir, "bounded.mjs")
    writeFileSync(copy, src.replace(from, to).replace('import "./env.mjs"', `import ${JSON.stringify(new URL("./env.mjs", import.meta.url).href)}`)
      .replace('from "shem/test-clock"', `from ${JSON.stringify(import.meta.resolve("shem/test-clock"))}`))
    try {
      const m = await quietMoving(copy)
      check("mutant quiet-total caught by quiet-moving", !m.ok, "not caught: the moving command ran to its end")
      if (!m.ok) console.log(`# bounded-quiet: quiet-total: ${m.why}`)
    } finally { rmSync(mdir, { recursive: true, force: true }) }
  }
}
rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
