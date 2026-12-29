/**
 * Ticket 118 F2's close check, CB3: a runner's close ends within its bound while one of its entities dies of a defect
 * during it, and Effect Cluster restarts it. A defect of the entity's own (not the close's refusal, CB2) is Effect
 * Cluster's to restart: it rebuilds the entity after a delay (500 ms first), and its drain, begun within that delay,
 * waits out the whole entity termination timeout (an Effect Cluster finding, see the README). That is the bound's
 * third term, and this check holds the close to all three.
 *
 * - CB3: a runner on a file serves a call; the call's `Open` turn is held (the test hook `holdOpen`, a turn of the
 *   entity's own while held) until a holder process has taken the file's write lock and been stopped, and the close
 *   has begun (its deadline set, the test hook `closeStep`); then it dies (its latch rejected), and Effect Cluster
 *   restarts it while the close goes on. (Killed once the provider's close had begun, the turn found the entity's
 *   handlers closing: Effect Cluster neither restarted the entity nor ended the request, and the drain waited out the
 *   termination timeout, still within the third term; f2fix-check2.) The close ends within its bound, `CLOSED_WITHIN`: the
 *   deadline (2 s by `closeWait`), one statement in flight (5 s, `BUSY_TIMEOUT`) and Effect Cluster's entity termination
 *   timeout (`entityTerminationTimeout`, 5 s under `shardingDefaults`); and the file is whole once the holder lets go.
 *   The turn is checked to have been held and Effect Cluster to have restarted the entity (the control).
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { spawn } from "node:child_process"
import { openSync, readFileSync, writeFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Context, Duration, Effect, Exit, Layer, Scope } from "effect"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Ledger, ledger } from "./fencing-app.js"
import { portBlock } from "./ports.js"
import { keepTemp, tempDir } from "./temp.js"

// (the close's bound, its three terms: the deadline, `closeWait` here; one statement in flight as it passes, SQLite's
// busy timeout, `BUSY_TIMEOUT`; and Effect Cluster's entity termination timeout, which its drain waits for a turn
// still running)
const PHASE = 2_000
const BUSY_TIMEOUT = 5_000
const TERMINATION = Duration.toMillis(ShemCluster.shardingDefaults.entityTerminationTimeout!)
const CLOSED_WITHIN = PHASE + BUSY_TIMEOUT + TERMINATION
const REPORT_WITHIN = 120_000
const name = "CB3 a runner's close ends within its bound, all three terms, while one of its entities, its turn dead of a defect, is restarted during it, a stopped process holding the file"

const left: Array<string> = []
const dir = tempDir(join(tmpdir(), "shem-cluster-close-entity-"))
const kept = () => { keepTemp(dir); return `kept: ${dir}` }
const at = () => new Date().toISOString()
// (the latch: the call's Open turn, held, then dying once the provider's close has begun)
const heldTurns: Array<string> = []
let kill: (e: Error) => void = () => {}
const latch = new Promise<void>((_, reject) => { kill = reject })
latch.catch(() => {})
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  ...(globalThis as { [k: symbol]: object | undefined })[Symbol.for("shem/cluster/testing")],
  closeWait: () => PHASE,
  closeLeft: (said: string) => { left.push(said) },
  closeStep: (step: string) => {
    console.log(`# the close: ${step} ${at()}`)
    // (the defect at the close's start, while the entity is active: a defect once the provider's close has begun finds
    // the entity's handlers closing, and Effect Cluster neither restarts it nor ends its request, f2fix-check2)
    if (step.startsWith("deadline set")) kill(new Error("CB3's defect: the Open turn dies as the close begins"))
  },
  holdOpen: (handle: string) => {
    if (heldTurns.length > 0) return undefined
    heldTurns.push(handle)
    console.log(`# held: Open of ${handle} ${at()}`)
    return latch
  }
}
// (Effect Cluster's log, read for its restart: the control)
const restarts: Array<string> = []
for (const k of ["log", "error", "warn", "info"] as const) {
  const write = console[k].bind(console)
  console[k] = (...args: Array<unknown>) => { const line = args.map(String).join(" "); if (line.includes("Defect in entity")) restarts.push(line.split("\n")[0]!); write(...args) }
}
const children: Array<ReturnType<typeof spawn>> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) { c.kill("SIGCONT"); c.kill("SIGKILL") } })
const reported = setTimeout(() => {
  console.log(`not ok - ${name}\n  the check never reported within ${REPORT_WITHIN} ms\n  ${kept()}`)
  process.exit(1)
}, REPORT_WITHIN)

const HOLDER = `
import { DatabaseSync } from "node:sqlite"
import { existsSync } from "node:fs"
const [sqlite, release] = process.argv.slice(1)
const db = new DatabaseSync(sqlite)
db.exec("pragma busy_timeout = 0")
const take = () => {
  try { db.exec("begin immediate") } catch (e) { if (/locked|busy/i.test(String(e))) return setTimeout(take, 1); throw e }
  console.log("holding")
  const t = setInterval(() => { if (existsSync(release)) { db.exec("rollback"); db.close(); console.log("released"); clearInterval(t) } }, 20)
}
take()
`
const until = async (ok: () => boolean, ms: number, what: () => string) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (ok()) return; await new Promise((r) => setTimeout(r, 50)) }
  throw new Error(`${what()}, in ${ms} ms`)
}

const body = Effect.gen(function* () {
  const wrong: Array<string> = []
  const sqlite = join(dir, "frozen.db"), release = join(dir, "release"), hLogFile = join(dir, "holder.log")
  const hLog = () => { try { return readFileSync(hLogFile, "utf8") } catch { return "" } }
  const port = yield* Effect.promise(() => portBlock(1))
  const scope = yield* Scope.make()
  const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [ledger], sqlite, runner: { port } }) as never, scope) as Effect.Effect<Context.Context<never>>
  // (the call, forked: its Open turn is held, and the close cuts it off)
  yield* Effect.forkChild(Effect.exit(Effect.provide(Actor.client(Ledger)({ k: "l" }).add({ tag: "t1" }), ctx)))
  // (the control: the call's record's next write held by the latch)
  yield* Effect.promise(() => until(() => heldTurns.length > 0, 30_000, () => "the control: the call's Open turn was never held"))
  const holder = spawn(process.execPath, ["--input-type=module", "-e", HOLDER, sqlite, release], { stdio: ["ignore", openSync(hLogFile, "a"), openSync(hLogFile, "a")] })
  children.push(holder)
  yield* Effect.promise(() => until(() => hLog().includes("holding"), 60_000, () => `the control: the holder never took the file's write lock: ${hLog()}`))
  holder.kill("SIGSTOP")
  const t = performance.now()
  console.log(`# the close begins ${at()}`)
  const closing = setTimeout(() => {
    console.log(`not ok - ${name}\n  the close did not end within ${CLOSED_WITHIN} ms: still closing at ${at()}\n  ${kept()}`)
    process.exit(1)
  }, CLOSED_WITHIN)
  yield* Scope.close(scope, Exit.void)
  clearTimeout(closing)
  console.log(`# the close ends ${at()}`)
  const took = performance.now() - t
  if (took > CLOSED_WITHIN) wrong.push(`the close did not end within ${CLOSED_WITHIN} ms: it took ${Math.round(took)} ms`)
  if (restarts.length === 0) wrong.push("the control: Effect Cluster did not restart the entity")
  writeFileSync(release, "")
  holder.kill("SIGCONT")
  yield* Effect.promise(() => until(() => hLog().includes("released"), 10_000, () => `the control: the holder, resumed, did not let the lock go: ${hLog()}`))
  const db = new DatabaseSync(sqlite)
  try { const ok = (db.prepare("pragma integrity_check").get() as { integrity_check: string }).integrity_check; if (ok !== "ok") wrong.push(`the file is not whole: ${ok}`) } finally { db.close() }
  return { wrong, took }
})

const exit = await Effect.runPromise(Effect.exit(body as unknown as Effect.Effect<{ wrong: Array<string>; took: number }>))
clearTimeout(reported)
const wrong = Exit.isSuccess(exit) ? exit.value.wrong : [`the case failed: ${String(exit.cause).split("\n").slice(0, 6).join(" ")}`]
if (wrong.length === 0) console.log(`ok - ${name} (closed in ${Math.round(Exit.isSuccess(exit) ? exit.value.took : 0)} ms; left ${left.length}; held ${heldTurns.length})`)
else console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}\n  ${kept()}`)
process.exit(wrong.length === 0 ? 0 : 1)
