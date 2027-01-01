// bounded.mjs's --quiet (ticket 420): a wait cut by no progress, not by a total wall time. No server: progress is read
// from a file's size (SHEM_BOUNDED_PROGRESS_FILE), which this check writes to, or not, while a command runs 6 s.
//   - quiet-moving: --quiet 2, the file growing every 0.5 s: the command runs its 6 s to its end, exit 0, not cut;
//   - quiet-stalled: --quiet 2, the file left alone (a stalled actor): cut after about 2 s, "bounded: no progress in 2 s",
//     exit 124;
//   - total-moving (the control, the old wait): bounded 2 s, the file growing: cut at 2 s all the same, "no answer".
//   node scripts/bounded-quiet-check.mjs
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure.
import { spawn } from "node:child_process"
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "bounded-quiet-")), file = join(dir, "progress")
const run = (args, moving) => new Promise((resolve) => {
  writeFileSync(file, "")
  const t0 = Date.now()
  const tick = moving ? setInterval(() => appendFileSync(file, "x"), 500) : undefined
  const c = spawn("node", [new URL("./bounded.mjs", import.meta.url).pathname, ...args, "--", "node", "-e", "setTimeout(() => {}, 6000)"],
    { env: { ...process.env, SHEM_BOUNDED_PROGRESS_FILE: file }, stdio: ["ignore", "pipe", "pipe"] })
  let out = ""
  c.stdout.on("data", (d) => { out += d })
  c.on("close", (code) => { clearInterval(tick); resolve({ code, out, ms: Date.now() - t0 }) })
})
let failed = false
const check = (name, ok, why) => { if (!ok) failed = true; console.log(ok ? `ok - bounded-quiet ${name}` : `not ok - bounded-quiet ${name}: ${why}`) }
const moving = await run(["--quiet", "2", "-"], true)
check("quiet-moving: a command whose agent moves runs to its end", moving.code === 0 && !moving.out.includes("bounded:") && moving.ms >= 6000, `exit ${moving.code} after ${moving.ms} ms: ${moving.out.slice(0, 200)}`)
const stalled = await run(["--quiet", "2", "-"], false)
check("quiet-stalled: a command whose agent makes no progress is cut", stalled.code === 124 && stalled.out.startsWith("bounded: no progress in 2 s") && stalled.ms < 6000, `exit ${stalled.code} after ${stalled.ms} ms: ${stalled.out.slice(0, 200)}`)
const total = await run(["2", "-"], true)
check("total-moving (control): the total bound cuts a moving command", total.code === 124 && total.out.startsWith("bounded: no answer in 2 s"), `exit ${total.code} after ${total.ms} ms: ${total.out.slice(0, 200)}`)
rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
