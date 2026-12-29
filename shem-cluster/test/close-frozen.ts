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
 *   The close's bound is composed term by term, and `CLOSED_WITHIN` only fails the check: the deadline, 2 s; past it,
 *   the release of each of the runner's shards (300 here; Effect Cluster releases them in turn), bookkeeping only, with
 *   no statement, said once per close, so the term is no statement per shard, not a refusal per shard (300 refusals
 *   cost 9.3 s past the deadline under the full suite, f123g, 2026-12-27); at most one statement in flight as the
 *   deadline passes, which `node:sqlite` waits for synchronously up to its busy timeout (5 s, `BUSY_TIMEOUT`); and
 *   Effect Cluster's entity termination timeout (`entityTerminationTimeout`, 5 s under `shardingDefaults`), which its
 *   drain waits for an entity's turn still running: 12 s in all. The per-shard term is checked by itself, in its own
 *   unit, since the other terms' slack would hide a per-shard cost: each release and each release statement is
 *   traced (the provider's `trace` hook), and a statement for a shard whose release was made past the deadline
 *   (`release`, or `releaseAll` for every shard) fails the check as "a shard's release asked a statement past the
 *   deadline", with how many. A timer
 *   races the close: at `CLOSED_WITHIN` it prints "the close did not end within" (with the per-shard count, if any)
 *   and exits, so a close that hangs is failed at 12 s in those words; a close that ends later than that (the timer
 *   delayed) is failed in the same words. `REPORT_WITHIN`, the check's backstop for a check that never reports (its
 *   setup hung, say), prints "the check never reported" and exits.
 *
 * Mutants (`close-frozen-mutants.mjs`), each caught by CB1 saying "the close did not end within": `close-unbounded`, the close
 * under no deadline again (as before ticket 176); `forked-before-close`, the deadline heeded only by fibers forked
 * after the close began, so Effect Cluster's loops, forked as the runner was built, wait on as before;
 * `refusal-skips-then`, a wait refused past the deadline as it is asked skipping its `then`, so a lender waiting for
 * the connection it lent never gets it back and hangs in its pause; `release-per-shard-past-deadline`, each shard's
 * release past the deadline asking its statement again, each refusal costing a fixed 30 ms of the event loop's time
 * (standing in for load), caught instead by the per-shard term's words, "a shard's release asked a statement past the
 * deadline".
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
// (the per-shard term past the deadline: statements per shard's release, none; checked by itself below)
const SHARD_STATEMENTS = 0
const CLOSED_WITHIN = PHASE + SHARD_STATEMENTS * BUSY_TIMEOUT + BUSY_TIMEOUT + TERMINATION
const REPORT_WITHIN = 120_000
const name = "CB1 a runner's close ends within its bound while a stopped process holds the file's write lock, and says what it left"

const left: Array<string> = []
// (the close's deadline, as `performance.now()`, once set; the shards released past it (and whether every shard
// was); and each release statement asked for one of them)
let deadline: number | undefined
const pastReleases: Array<string> = []
const pastShards = new Set<string>()
let allPast = false
// (the check's folder: its store and the holder's log; kept, and named, when the check fails)
const dir = tempDir(join(tmpdir(), "shem-cluster-close-frozen-"))
const kept = () => { keepTemp(dir); return `kept: ${dir}` }
// (the close, step by step, with the time: a timeline of a failure needs no trace)
const at = () => new Date().toISOString()
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  ...(globalThis as { [k: symbol]: object | undefined })[Symbol.for("shem/cluster/testing")],
  closeWait: () => PHASE,
  closeLeft: (said: string) => { left.push(said) },
  closeStep: (step: string) => {
    const set = /^deadline set by the .*, (\d+) ms$/.exec(step)
    if (set) deadline = performance.now() + Number(set[1])
    console.log(`# the close: ${step} ${at()}`)
  },
  // (each release as it is made, `<runner> release asked=[<shard>]`, and each release statement as it ends,
  // `<runner> release ended|failed <ms>ms asked=[<shards>]`: a statement for a shard whose release was made past the
  // deadline is counted; a batch made before the deadline may still be asked after it, behind the statement in
  // flight, and is not; `releaseAll` alike, its statement for every shard)
  trace: (line: string) => {
    const made = /^\S+ (release|releaseAll) asked=\[([^\]]*)\]$/.exec(line)
    const past = deadline !== undefined && performance.now() >= deadline
    if (made) {
      if (past) { if (made[1] === "release") pastShards.add(made[2]!); else allPast = true }
      return
    }
    const st = /^\S+ (release|releaseAll) (?:ended|failed) \d+ms[^[]*asked=\[([^\]]*)\]/.exec(line)
    if (st && (st[1] === "releaseAll" ? allPast : st[2]!.split(",").some((x) => pastShards.has(x)))) pastReleases.push(line.slice(0, 160))
  }
}
const shardTerm = () => pastReleases.length === 0 ? [] : [`a shard's release asked a statement past the deadline: ${pastReleases.length} (the term is ${SHARD_STATEMENTS}): ${pastReleases[0]}`]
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
    console.log(`not ok - ${name}\n  ${[`the close did not end within ${CLOSED_WITHIN} ms: still closing at ${at()}`, ...shardTerm()].join("\n  ")}\n  ${kept()}`)
    process.exit(1)
  }, CLOSED_WITHIN)
  yield* Scope.close(scope, Exit.void)
  clearTimeout(closing)
  console.log(`# the close ends ${at()}`)
  const took = performance.now() - t
  if (took > CLOSED_WITHIN) wrong.push(`the close did not end within ${CLOSED_WITHIN} ms: it took ${Math.round(took)} ms`)
  wrong.push(...shardTerm())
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
