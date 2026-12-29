/**
 * Ticket 118 F2's close check, CB2: a runner's close ends within its bound while one of its entities' turns waits on a
 * write a stopped process holds back, and the close refuses it at the deadline. Found at F2's landing (f2-land15f,
 * CB1's control): a `ShemCall` entity's write of its record (`~call/<handle>`) waited behind the holder's write lock;
 * past the close's deadline the store refused it (`CloseGaveUp`), the entity's turn died of it, Effect Cluster
 * restarted the entity, and its drain, begun within the restart's delay, waited out the whole entity termination
 * timeout, past CB1's bound then.
 *
 * - CB2: a runner on a file is asked a call; the call's `Open` turn (its record made, `~call/<handle>`) is held by a
 *   latch (the test hook `holdOpen`) until a holder process has taken the file's write lock and been
 *   stopped, and the close has set its deadline; let go, its write waits on the file and is refused at the deadline.
 *   The close ends within `CLOSED_WITHIN`, the deadline (2 s by `closeWait`) plus one statement in flight (5 s,
 *   `BUSY_TIMEOUT`): the turn's request is interrupted on termination, so Effect Cluster's termination timeout, the
 *   bound's third term, is not waited for. The turn held is Open, not Done: Done is
 *   sent with discard, and Effect Cluster never restarts an entity for a discarded request's death (f2fix-check1). Effect Cluster never restarts the entity (its log, read here, says no
 *   "Defect in entity"); the close says what it left, and the file is whole once the holder lets go. The turn is
 *   checked to have been held and its write refused (the control), so a run whose turn wrote nothing is no pass.
 *
 * Mutant (`close-frozen-mutants.mjs`): `refused-turn-dies`, the refused turn dying of its refusal again (as before the
 * fix), caught by CB2 saying "did not end within": its bound has no termination-timeout term, and the dead turn's
 * entity is waited for that long whether Effect Cluster restarts it or not (ticket 306).
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { spawn } from "node:child_process"
import { openSync, readFileSync, writeFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Context, Effect, Exit, Layer, Scope } from "effect"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Ledger, ledger } from "./fencing-app.js"
import { portBlock } from "./ports.js"
import { keepTemp, tempDir } from "./temp.js"

// (the close's bound less its third term, Effect Cluster's termination timeout, which a turn interrupted on termination
// does not wait for: the deadline, `closeWait` here, and one statement in flight, SQLite's busy timeout, `BUSY_TIMEOUT`)
const PHASE = 2_000
const BUSY_TIMEOUT = 5_000
const CLOSED_WITHIN = PHASE + BUSY_TIMEOUT
const REPORT_WITHIN = 120_000
const name = "CB2 a runner's close ends within its bound, its entity not restarted, while an entity's turn waits on a write a stopped process holds back, refused at the deadline"

const left: Array<string> = []
const dir = tempDir(join(tmpdir(), "shem-cluster-close-entity-"))
const kept = () => { keepTemp(dir); return `kept: ${dir}` }
const at = () => new Date().toISOString()
// (the latch: the call's Open turn, held until the holder is stopped and the close has set its deadline)
let handle: string | undefined
const heldTurns: Array<string> = []
const refusedWrites: Array<string> = []
let letGo: () => void = () => {}
const latch = new Promise<void>((r) => { letGo = r })
// (Effect Cluster's log, read for its restarts)
const restarts: Array<string> = []
for (const k of ["log", "error", "warn", "info"] as const) {
  const write = console[k].bind(console)
  console[k] = (...args: Array<unknown>) => { const line = args.map(String).join(" "); if (line.includes("Defect in entity")) restarts.push(line.split("\n")[0]!); write(...args) }
}
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  ...(globalThis as { [k: symbol]: object | undefined })[Symbol.for("shem/cluster/testing")],
  closeWait: () => PHASE,
  closeLeft: (said: string) => { left.push(said) },
  closeStep: (step: string) => {
    console.log(`# the close: ${step} ${at()}`)
    if (step.startsWith("deadline set")) letGo()
  },
  stored: (entry: string, _value: string | undefined, _own: boolean, _tx: boolean, ok: boolean) => {
    if (!ok) console.log(`# refused: ${entry} ${at()}`)
    if (!ok && handle !== undefined && entry === `~call/${handle}`) refusedWrites.push(entry)
  },
  holdOpen: (h: string) => {
    if (heldTurns.length > 0) return undefined
    handle = h
    heldTurns.push(h)
    console.log(`# held: Open of ${h} ${at()}`)
    return latch
  }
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
  // (the control: the call's Open turn held by the latch)
  yield* Effect.promise(() => until(() => heldTurns.length > 0, 30_000, () => "the control: the call's Open turn was never held"))
  const holder = spawn(process.execPath, ["--input-type=module", "-e", HOLDER, sqlite, release], { stdio: ["ignore", openSync(hLogFile, "a"), openSync(hLogFile, "a")] })
  children.push(holder)
  yield* Effect.promise(() => until(() => hLog().includes("holding"), 60_000, () => `the control: the holder never took the file's write lock: ${hLog()}`))
  holder.kill("SIGSTOP")
  const t = performance.now()
  console.log(`# the close begins ${at()}`)
  const closing = setTimeout(() => {
    // (a restart said first when there was one: it is why a close overruns, mutant refused-turn-dies, f2fix-check2)
    const why = restarts.length > 0 ? `\n  Effect Cluster restarted an entity during the close: ${restarts.join("; ")}` : ""
    console.log(`not ok - ${name}${why}\n  the close did not end within ${CLOSED_WITHIN} ms: still closing at ${at()}\n  ${kept()}`)
    process.exit(1)
  }, CLOSED_WITHIN)
  yield* Scope.close(scope, Exit.void)
  clearTimeout(closing)
  console.log(`# the close ends ${at()}`)
  const took = performance.now() - t
  if (took > CLOSED_WITHIN) wrong.push(`the close did not end within ${CLOSED_WITHIN} ms: it took ${Math.round(took)} ms`)
  if (left.length === 0) wrong.push("the close said nothing of what it left")
  if (refusedWrites.length === 0) wrong.push(`the control: the Open turn's write of ~call/${handle} was not refused by the close`)
  if (restarts.length > 0) wrong.push(`Effect Cluster restarted an entity during the close: ${restarts.join("; ")}`)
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
if (wrong.length === 0) console.log(`ok - ${name} (closed in ${Math.round(Exit.isSuccess(exit) ? exit.value.took : 0)} ms; left ${left.length}; held ${heldTurns.length}; refused ${refusedWrites.length})`)
else console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}\n  ${kept()}`)
process.exit(wrong.length === 0 ? 0 : 1)
