/**
 * The liveness gates' ceiling (`gates.ts`): a gate widens with the storage's latency, W, a probe in flight counting for
 * as long as it has taken, so a storage that stops altogether would widen every gate without end and a hang would never
 * fail. W is capped at `W_MAX` (the lease, 15 s), so a gate fails by `base + k × W_MAX` however slow the storage.
 *
 * Here the storage freezes: another process takes the file's write lock and never lets it go, so the probe's commit
 * and a runner's write (a child process writing the file) both block for ever. A step waiting on the runner's write,
 * gated `base + 1 × W` (base 1 s), and a wait on a condition that never holds, gated the same, must both fail within
 * their ceiling, 16 s, and the probe must say the storage hung. The control: on the free file, before the freeze, W is
 * a few milliseconds and the gate about its base, read once the probe has completed a commit and has none in flight,
 * from completed commits only (ticket 183: read after a fixed 1 s sleep, it counted the probe child's start and first
 * commit, in flight under a full suite's load, as storage latency, 2024 to 2580 ms).
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit } from "effect"
import { probe, until, untilDense, W_MAX, within } from "./gates.js"
import { tempDir } from "./temp.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-gates-hang-"))
const file = join(dir, "frozen.db")
{ const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
const children: Array<ReturnType<typeof spawn>> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null) c.kill("SIGKILL") })
/** A child process running `code` on the file. */
const child = (code: string) => {
  const c = spawn(process.execPath, ["-e", `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 600000"); ${code}`], { stdio: ["ignore", "pipe", "inherit"] })
  children.push(c)
  return c
}

const name = "gates: a frozen storage (the probe and a runner's write both blocked for ever) fails each gate within its ceiling, base + k × W_MAX, not never"
const body = Effect.gen(function* () {
  const gauge = probe(file)
  // the control: the free file, its gate read from completed commits, none in flight, once its samples give a verdict
  // (a guard, not a window: the probe's first commits on a free file; then its samples until they give a verdict,
  // judged by their arrival: while too sparse a gate is its ceiling, ticket 593)
  const settled = yield* until(() => gauge.commits() >= 1 && gauge.inFlight() === 0, () => 30_000)
  assert.ok(settled.done, `the control: the probe completed no commit on the free file (${gauge.commits()} completed, one in flight ${Math.round(gauge.inFlight())} ms)`)
  const dense = yield* untilDense(gauge)
  assert.ok(dense.dense, `the control: ${dense.why}`)
  const idle = yield* until(() => gauge.inFlight() === 0, () => W_MAX)
  assert.ok(idle.done, `the control: the probe had a commit in flight ${Math.round(gauge.inFlight())} ms once its samples gave a verdict`)
  const free = gauge.gate(1000, 1)
  assert.ok(free < 1500, `the control: on a free file, after ${gauge.commits()} commits and none in flight, the gate was ${Math.round(free)} ms, not about its base`)
  // the freeze: the write lock taken and kept
  const holder = child(`db.exec("begin immediate"); db.exec("insert into w values (1)"); console.log("held"); setInterval(() => {}, 1000)`)
  yield* Effect.callback<void>((resume) => { holder.stdout!.once("data", () => resume(Effect.void)) })
  const start = performance.now()
  const runner = child(`db.exec("insert into w values (2)"); process.exit(0)`)
  const write = Effect.callback<void>((resume) => { runner.once("exit", () => resume(Effect.void)) })
  const ceiling = 1000 + 1 * W_MAX
  const [stepped, waited] = yield* Effect.all([
    Effect.exit(within(write, () => gauge.gate(1000, 1))),
    until(() => false, () => gauge.gate(1000, 1))
  ], { concurrency: 2 })
  const took = performance.now() - start
  assert.ok(Exit.isFailure(stepped) && String(stepped.cause).includes("not done within its gate"), `the step on the frozen storage did not fail at its gate: ${String(stepped)}`)
  assert.ok(!waited.done, "the wait on a condition never holding said it held")
  assert.ok(took < ceiling + 2000, `the gates failed ${Math.round(took)} ms after the freeze, past their ceiling, ${ceiling} ms`)
  assert.ok(took > ceiling - 1000, `the gates failed ${Math.round(took)} ms after the freeze, before W reached W_MAX: the ceiling is not what ended them`)
  assert.ok(gauge.hung(), "the probe did not say the storage hung")
  return `both failed ${Math.round(took)} ms after the freeze (ceiling ${ceiling} ms); ${gauge.summary()}`
})

const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "60 seconds")))
if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
else console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`)
process.exit(Exit.isSuccess(exit) ? 0 : 1)
