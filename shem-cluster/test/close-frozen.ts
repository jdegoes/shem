/**
 * Ticket 176 on Effect Cluster: a runner's close ends within a bound whatever its SQLite file does. A process stopped
 * while it holds the file's write lock (SIGSTOP here; a debugger or a VM's freeze alike) froze every write of the close:
 * the removal of its callers' lease keys and of its protocol mark. On one node a runner's lease is its process's life
 * (ticket 123), so those writes of no shard waited for ever, and so did the close (found through `frozen-writer` at
 * 123's landing), and Effect Cluster's own close waited on it as well (a statement starved of the connection by its
 * storage read loop, each holding it for SQLite's busy timeout). Now the close has one deadline, a lease from its start
 * (`closeWaitOf`), held by the runner's SQL client and store: past it every statement fails at once (as it is asked,
 * while it waits for the connection, as it takes it) and every store write at its next try, whichever fiber makes it,
 * forked before the close or during it; the close says what it left and ends. What it leaves is a dead runner's,
 * collected as such, and fencing keeps a later runner's takeover safe.
 *
 * - CB1: a runner on a file, once it has served a call (its caller's lease key written) and holds its shards; a holder
 *   process takes the file's write lock and is stopped holding it, and nothing is killed. The runner's scope is closed:
 *   the close ends within its bound, and says what it left (its protocol mark at least: the swap that removes it is a
 *   write). The holder is then resumed and lets go; the file is checked to be whole (`pragma integrity_check`).
 *   The close's deadline is shortened here to 2 s (the test hook `closeWait`; a lease, 15 s, by default).
 *   `CLOSED_WITHIN`, derived, only fails the check: the deadline, 2 s, plus at most one statement in flight as it
 *   passes, which `node:sqlite` waits for synchronously up to its busy timeout (5 s, `BUSY_TIMEOUT`): 7 s. Past the
 *   deadline the close's work per shard is bookkeeping only, with no IO: Effect Cluster releases each of the runner's
 *   shards in turn (300 here), and each release past the deadline asks no statement and is said once per close, so
 *   the term is no statement per shard, not a refusal per shard (300 refusals cost 9.3 s past the deadline under the
 *   full suite, f123g, 2026-12-27). A timer
 *   races the close: at `CLOSED_WITHIN` it prints "the close did not end within" and exits, so a close that hangs is
 *   failed at 7 s in those words; a close that ends later than that (the timer delayed) is failed in the same words.
 *   `REPORT_WITHIN`, the check's backstop for a check that never reports (its setup hung, say), prints "the check
 *   never reported" and exits.
 *
 * Mutants (`close-frozen-mutants.mjs`), each caught by CB1 saying "the close did not end within": `close-unbounded`, the close
 * under no deadline again (as before ticket 176); `forked-before-close`, the deadline heeded only by fibers forked
 * after the close began, so Effect Cluster's loops, forked as the runner was built, wait on as before;
 * `refusal-skips-then`, a wait refused past the deadline as it is asked skipping its `then`, so a lender waiting for
 * the connection it lent never gets it back and hangs in its pause; `release-per-shard-past-deadline`, each shard's
 * release past the deadline asking its statement again, each refusal costing a fixed 30 ms of the event loop's time
 * (standing in for load).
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

const PHASE = 2_000
const CLOSED_WITHIN = PHASE + 5_000
const REPORT_WITHIN = 120_000
const name = "CB1 a runner's close ends within its bound while a stopped process holds the file's write lock, and says what it left"

const left: Array<string> = []
// (the check's folder: its store and the holder's log; kept, and named, when the check fails)
const dir = tempDir(join(tmpdir(), "shem-cluster-close-frozen-"))
const kept = () => { keepTemp(dir); return `kept: ${dir}` }
// (the close, step by step, with the time: a timeline of a failure needs no trace)
const at = () => new Date().toISOString()
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  ...(globalThis as { [k: symbol]: object | undefined })[Symbol.for("shem/cluster/testing")],
  closeWait: () => PHASE,
  closeLeft: (said: string) => { left.push(said) },
  closeStep: (step: string) => console.log(`# the close: ${step} ${at()}`)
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
  // (a call served: the caller's lease key written, and the runner holding its shards)
  yield* Effect.provide(Actor.client(Ledger)({ k: "l" }).add({ tag: "t1" }), ctx)
  const holder = spawn(process.execPath, ["--input-type=module", "-e", HOLDER, sqlite, release], { stdio: ["ignore", openSync(hLogFile, "a"), openSync(hLogFile, "a")] })
  children.push(holder)
  yield* Effect.promise(() => until(() => hLog().includes("holding"), 60_000, () => `the control: the holder never took the file's write lock: ${hLog()}`))
  holder.kill("SIGSTOP")
  // (the close, nothing killed)
  const t = performance.now()
  console.log(`# the close begins ${at()}`)
  // (the close's bound, racing it: a close that hangs is failed at CLOSED_WITHIN, in its own words)
  const closing = setTimeout(() => {
    console.log(`not ok - ${name}\n  the close did not end within ${CLOSED_WITHIN} ms: still closing at ${at()}\n  ${kept()}`)
    process.exit(1)
  }, CLOSED_WITHIN)
  yield* Scope.close(scope, Exit.void)
  clearTimeout(closing)
  console.log(`# the close ends ${at()}`)
  const took = performance.now() - t
  if (took > CLOSED_WITHIN) wrong.push(`the close did not end within ${CLOSED_WITHIN} ms: it took ${Math.round(took)} ms`)
  if (!left.some((l) => l.includes("protocol mark"))) wrong.push(`the close said nothing of its protocol mark left: ${left.join(" | ") || "nothing said"}`)
  // (the holder resumed: it lets go, and the file is whole)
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
if (wrong.length === 0) console.log(`ok - ${name} (closed in ${Math.round(Exit.isSuccess(exit) ? exit.value.took : 0)} ms; left ${left.length})`)
else console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}\n  ${kept()}`)
process.exit(wrong.length === 0 ? 0 : 1)
