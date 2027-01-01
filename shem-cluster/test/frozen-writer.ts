/**
 * A limit of one SQLite file, stated as a law and checked (decision 799, ticket 159): a process stopped while it holds
 * the file's write lock (SIGSTOP here; a debugger, a VM's freeze or a pause inside a commit alike) freezes every other
 * writer on the file, the runners' heartbeats and lock refreshes among them. SQLite cannot take the lock back. On one
 * node a runner's lease is its process's life (ticket 123), so the freeze makes the runners wait, never lose a shard:
 * each holds every shard it held, says no lapse, and moves no generation; once the holder lets the lock go, every
 * runner renews all its own locks at its first refresh, within its lease, and no write is lost or doubled.
 *
 * The renewal is judged by progress, not a wall (ticket 457): each runner's first refresh once the file is free, the
 * first commit that renews any lock of its, renews every lock it held, in one commit (a read of the file sees a commit
 * whole), and it comes within the lease from the holder's release, past which the law is broken whatever the load: a
 * lock not renewed within its lease is lost. The renewal's time is the file's own, the `acquired_at` its commit wrote,
 * not when this process looked: a fixed 4 s (the refresh interval, 1 s, and the lease's margin, 3 s), judged by when
 * the check's own polls ran, failed under the suite's load with every lock renewed (CB1's suite, 2027-01-01): a
 * starved check woke past its deadline and failed without looking again. The wait now looks once more past the lease.
 *
 * Two runners on one SQLite file, on the default leases: p in this process, c a child (`fencing-runner.ts`), and once
 * every shard is held by its runner, a holder process (`node -e`) that takes the file's write lock (`BEGIN IMMEDIATE`)
 * and is stopped holding it for 16 s, past the lease (15 s). Two ledgers, one on a shard of each runner, are sent a
 * stamp every 250 ms from 2 s before the stop until 3 s after the locks are renewed. Checked (FW1): no runner says its
 * lease lapsed, and every lock is its holder's at the stop, while stopped and after, under the same generations; once
 * the holder resumes and rolls back, each runner renews every lock of its at its first refresh, within the lease, and
 * says no lapse; and every stamp sent is in its ledger once. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 *
 * A failure during the freeze ends the check, whatever the runners do: p's scope is closed with the holder still
 * stopped, and the close ends within its bound (ticket 176: the close has one deadline, a lease from its start, past
 * which every statement and store write of the runner fails at once). Before 176 that close waited on the frozen file for ever: under the mutant `lapse-by-time` the check
 * failed in its words, "said its lease lapsed", and never printed them; the mutant harness killed it at 300 s (f123b,
 * 2026-12-27). The holder is killed only after the close, as cleanup. Its bounds only fail it: the body's, 150 s; p's
 * close's, `CLOSE_WITHIN`, measured from the close's start to its end; and `REPORT_WITHIN` for the whole check, the
 * body's plus the close's, after which it prints its failure and exits, its cleanup unfinished. `CLOSE_WITHIN`, 20 s,
 * derived: the close's one deadline, a lease from its start (15 s, the default lease, `closeWaitOf`), plus at most one
 * statement in flight as it passes, which `node:sqlite` waits for synchronously up to its busy timeout (5 s,
 * `BUSY_TIMEOUT`).
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { openSync, readFileSync, writeFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { type Context, Effect, Exit, Fiber, Layer, Scope } from "effect"
import { Sharding } from "effect/cluster"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Ledger, ledger } from "./fencing-app.js"
import { portBlock } from "./ports.js"
import { shardsShared } from "./shards.js"
import { keepTemp, tempDir } from "./temp.js"
import { HOLDER } from "./writes.js"

const STALL = 16_000
const BODY_WITHIN = 150_000
const CLOSE_WITHIN = 15_000 + 5_000
// (how long p's close took, once it ended)
let closeTook: number | undefined
const REPORT_WITHIN = BODY_WITHIN + CLOSE_WITHIN
// (the default lease: a lock not renewed within it, from the holder's release, is lost, above)
const LEASE = 15_000
const here = dirname(fileURLToPath(import.meta.url))
const children: Array<ReturnType<typeof spawn>> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL") })
const until = async (ok: () => boolean | Promise<boolean>, ms: number, what: string | (() => string)) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await ok()) return; await new Promise((r) => setTimeout(r, 100)) }
  throw new Error(`${typeof what === "string" ? what : what()}, in ${ms} ms`)
}
// (p's own word that its lease lapsed, written to this process's stderr)
const pSaid: Array<number> = []
const error = console.error.bind(console)
console.error = (...args: Array<unknown>) => { const m = /lease lapsed at (\S+):/.exec(String(args[0])); if (m) pSaid.push(Date.parse(m[1]!)); error(...args) }

// (the holder: the file's write lock taken as soon as it is free, then let go once the file `release` exists. Taken
// with SQLite's busy timeout (5 s), it lost to the runners' writes under the suite's load ("database is locked", the
// verdict run of 2026-12-25): SQLite's busy handler sleeps between tries and the lock is not handed in turn, so it is
// asked for at once, and again every 2 ms, waiting in the file's turn, until got: the rule the store's own writers
// keep, shared by every writer to the file, `HOLDER` in writes.ts)

// (the check's folder: its store, the child's and the holder's logs; kept, and named, when the check fails)
const dir = tempDir(join(tmpdir(), "shem-cluster-frozen-writer-"))
const kept = () => { keepTemp(dir); return `kept: ${dir}` }
// (p's close, step by step, with the time: a timeline of a failure needs no trace, ticket 176)
const at = () => new Date().toISOString()
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { ...(globalThis as { [k: symbol]: object | undefined })[Symbol.for("shem/cluster/testing")], closeStep: (step: string) => console.log(`# p's close: ${step} ${at()}`) }
const body = Effect.gen(function* () {
  const sqlite = join(dir, "frozen.db")
  const release = join(dir, "release")
  const base = yield* Effect.promise(() => portBlock(20))
  const cLogFile = join(dir, "c.log"), hLogFile = join(dir, "holder.log")
  const child = spawn(process.execPath, [join(here, "fencing-runner.js"), sqlite, String(base + 1)], {
    env: { ...process.env, FENCE_NAME: "c", FENCE_DEFAULTS: "1" }, stdio: ["ignore", openSync(cLogFile, "a"), openSync(cLogFile, "a")]
  })
  children.push(child)
  const textOf = (f: string) => () => { try { return readFileSync(f, "utf8") } catch { return "" } }
  const cLog = textOf(cLogFile), hLog = textOf(hLogFile)
  const P = `localhost:${base}`, C = `localhost:${base + 1}`
  const read = <A>(f: (db: DatabaseSync) => A, otherwise: A): A => {
    const db = new DatabaseSync(sqlite, { readOnly: true })
    try { db.exec("pragma busy_timeout = 5000"); return f(db) } catch { return otherwise } finally { db.close() }
  }
  const locks = () => read((db) => db.prepare("select shard_id, address, acquired_at from cluster_locks").all() as Array<{ shard_id: string; address: string; acquired_at: string }>, [])
  const cSaid = () => [...cLog().matchAll(/lease lapsed at (\S+):/g)].map((m) => Date.parse(m[1]!))
  const scope = yield* Scope.make()
  return yield* Effect.gen(function* () {
    const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [ledger], sqlite, runner: { port: base } }) as never, scope) as Effect.Effect<Context.Context<never>>
    const inCtx = <A>(e: Effect.Effect<A, unknown, unknown>) => Effect.runPromise(Effect.provide(e, ctx) as Effect.Effect<A>)
    const shardOf = (key: string) => inCtx(Effect.gen(function* () { const s = yield* Sharding.Sharding; return s.getShardId(key as never, "default").toString() }))
    yield* shardsShared(sqlite, [P, C])
    // (a ledger on a shard of each runner)
    const keys: Record<string, string> = {}
    for (let next = 0; next < 400 && (keys[P] === undefined || keys[C] === undefined); next++) {
      const s = yield* Effect.promise(() => shardOf(`arg:{"k":"l${next}"}`))
      const owner = locks().find((l) => l.shard_id === s)?.address
      if (owner !== undefined && keys[owner] === undefined) keys[owner] = `l${next}`
    }
    assert.ok(keys[P] !== undefined && keys[C] !== undefined, `the control: no ledger found on each runner's shards (${JSON.stringify(keys)})`)
    const books = [keys[P]!, keys[C]!].map((k) => ({ k, book: Actor.client(Ledger)({ k }), sent: [] as Array<string> }))
    let sending = true
    const calls: Array<Fiber.Fiber<unknown>> = []
    const sender = Effect.runFork(Effect.gen(function* () {
      for (let i = 0; sending; i++) {
        const b = books[i % 2]!
        b.sent.push(`t${i}`)
        calls.push(Effect.runFork(Effect.provide(Effect.exit(Effect.timeout(b.book.stamp({ tag: `t${i}` }), "90 seconds")), ctx) as Effect.Effect<unknown>))
        yield* Effect.sleep("250 millis")
      }
    }))
    yield* Effect.sleep("2 seconds")
    // the holder takes the file's write lock, and is stopped holding it
    const holder = spawn(process.execPath, ["--input-type=module", "-e", HOLDER, sqlite, release], { stdio: ["ignore", openSync(hLogFile, "a"), openSync(hLogFile, "a")] })
    children.push(holder)
    // (as long as the runners leave the file no gap; a control, failing by name)
    yield* Effect.promise(() => until(() => hLog().includes("holding"), 60_000, () => `the control: the holder never took the file's write lock: ${hLog()}`))
    holder.kill("SIGSTOP")
    const stopped = Date.now()
    const before = new Map(locks().map((l) => [l.shard_id, l.acquired_at]))
    const owners = new Map(locks().map((l) => [l.shard_id, l.address]))
    const gens = () => read((db) => new Map((db.prepare("select shard, gen from shem_fence").all() as Array<{ shard: string; gen: number }>).map((g) => [g.shard, Number(g.gen)])), new Map<string, number>())
    const gensBefore = gens()
    assert.ok(before.size > 0, "the control: no shard locks before the stop")
    // (every lock its holder's, each second of the freeze: a read of committed rows, which the freeze does not stop)
    const moved = () => locks().filter((l) => owners.get(l.shard_id) !== l.address).map((l) => `${l.shard_id} ${owners.get(l.shard_id)} -> ${l.address}`)
    const lapsed = () => [...pSaid.filter((t) => t >= stopped).map(() => "p"), ...cSaid().filter((t) => t >= stopped).map(() => "c")]
    for (let waited = 0; waited < STALL; waited += 1000) {
      yield* Effect.sleep("1 second")
      assert.deepEqual(moved(), [], `locks moved ${Date.now() - stopped} ms into the freeze`)
      assert.deepEqual(lapsed(), [], `a runner said its lease lapsed ${Date.now() - stopped} ms into the freeze`)
    }
    // (the control: the file was frozen: no lock was renewed while the holder was stopped)
    const renewedFrozen = locks().filter((l) => before.has(l.shard_id) && l.acquired_at > before.get(l.shard_id)!).length
    assert.equal(renewedFrozen, 0, `the control: ${renewedFrozen} lock(s) renewed with the holder stopped (the file was not frozen)`)
    // (the release's time, taken before the holder can let go: no renewal can come before it)
    const releasedAt = Date.now()
    writeFileSync(release, "")
    holder.kill("SIGCONT")
    yield* Effect.promise(() => until(() => hLog().includes("released"), 5_000, () => `the control: the holder, resumed, did not let the lock go: ${hLog()}`))
    const resumed = Date.now()
    // each runner's first refresh once the file is free renews every lock of its, in one commit; within the lease
    const mine = (runner: string) => [...owners].filter(([shard, address]) => address === runner && before.has(shard)).map(([shard]) => shard)
    // (a lock row's time, as SQLite's CURRENT_TIMESTAMP writes it: UTC, to the second, so at most a second early)
    const timeOf = (acquiredAt: string) => Date.parse(`${acquiredAt.replace(" ", "T")}Z`)
    const first = new Map<string, { readonly at: number; readonly left: ReadonlyArray<string> }>()
    const look = () => {
      const now = new Map(locks().map((l) => [l.shard_id, l]))
      for (const runner of [P, C]) {
        if (first.has(runner)) continue
        const its = mine(runner)
        const renewed = its.filter((s) => { const l = now.get(s); return l !== undefined && l.address === runner && l.acquired_at > before.get(s)! })
        if (renewed.length > 0) first.set(runner, { at: Math.min(...renewed.map((s) => timeOf(now.get(s)!.acquired_at))) - releasedAt, left: its.filter((s) => !renewed.includes(s)) })
      }
      return first.size === 2
    }
    // (looked at until both runners have renewed, and once more when the lease has passed by this process's clock: a
    // look that comes late, the check starved, still sees what was renewed in time)
    for (;;) {
      if (look()) break
      if (Date.now() - releasedAt > LEASE) { look(); break }
      yield* Effect.sleep("100 millis")
    }
    const none = [P, C].filter((r) => !first.has(r))
    assert.deepEqual(none, [], `not renewed within the lease: ${none.join(", ")} renewed none of its ${none.map((r) => mine(r).length).join(", ")} lock(s) in the ${LEASE} ms after the holder let the lock go`)
    const late = [...first].filter(([, f]) => f.at > LEASE).map(([r, f]) => `${r} at ${f.at} ms`)
    assert.deepEqual(late, [], `not renewed within the lease: renewed past ${LEASE} ms after the holder let the lock go, by the file's own time`)
    for (const [runner, f] of first)
      assert.deepEqual(f.left, [], `${runner}'s first refresh after the holder let the lock go renewed only ${mine(runner).length - f.left.length} of its ${mine(runner).length} locks (not: ${f.left.slice(0, 5).join(", ")})`)
    assert.deepEqual(lapsed(), [], "a runner said its lease lapsed once the holder let the lock go")
    const heldAgain = Math.max(...[...first.values()].map((f) => f.at))
    assert.deepEqual(moved(), [], "locks moved once the holder let the lock go")
    const genMoved = [...gensBefore].filter(([shard, g]) => gens().get(shard) !== g).map(([shard]) => shard)
    assert.deepEqual(genMoved, [], "generations moved over the freeze")
    yield* Effect.sleep("3 seconds")
    sending = false
    yield* Fiber.await(sender)
    const exits = yield* Effect.forEach(calls, (f) => Fiber.await(f))
    const failed = exits.filter((e) => Exit.isFailure(e) || Exit.isFailure(e.value as Exit.Exit<unknown, unknown>)).length
    // every stamp once
    let stamps = 0
    for (const b of books) {
      const tags = (yield* Effect.promise(() => inCtx(b.book.log()))).map((e) => e.split("@")[0]!)
      const twice = tags.filter((t, i) => tags.indexOf(t) !== i)
      assert.deepEqual(twice, [], `stamps applied twice to ${b.k}: ${twice.join(", ")}`)
      const missing = b.sent.filter((t) => !tags.includes(t))
      assert.deepEqual(missing, [], `stamps sent to ${b.k} but not in it: ${missing.join(", ")} (${failed} call(s) failed)`)
      stamps += b.sent.length
    }
    return `${STALL} ms frozen, no lapse, no lock or generation moved; ${before.size} locks renewed by their holders, each runner's at its first refresh, by ${heldAgain} ms after the holder let go (the lease ${LEASE} ms); ${stamps} stamps each once`
  }).pipe(Effect.ensuring(Effect.gen(function* () {
    // (closed with the holder as it is, stopped or not: the close ends within its bound, ticket 176)
    console.log(`# p's close begins ${at()}`)
    const t = performance.now()
    yield* Scope.close(scope, Exit.void)
    closeTook = performance.now() - t
    console.log(`# p's close ends ${at()}`)
    for (const c of children) c.kill("SIGKILL")
  })))
}) as unknown as Effect.Effect<string, unknown, never>

const name = "FW1 a writer stopped holding the file's write lock freezes the file's other writers, and each runner keeps its shards; once it lets the lock go, every runner renews all its own locks at its first refresh, within its lease, and no write is lost or doubled"
// (the check's report, whatever its cleanup does: printed and exited past the body's bound and the close's)
const reported = setTimeout(() => {
  console.log(`not ok - ${name}\n  the check did not end within ${REPORT_WITHIN} ms (the body's ${BODY_WITHIN} ms and the close's ${CLOSE_WITHIN} ms)\n  ${kept()}`)
  process.exit(1)
}, REPORT_WITHIN)
const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, `${BODY_WITHIN} millis`)))
clearTimeout(reported)
const wrong: Array<string> = []
if (Exit.isFailure(exit)) wrong.push(String(exit.cause).split("\n").slice(0, 20).join("\n  "))
if (closeTook !== undefined && closeTook > CLOSE_WITHIN) wrong.push(`p's close did not end within ${CLOSE_WITHIN} ms: it took ${Math.round(closeTook)} ms`)
if (wrong.length === 0 && Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value}; p closed in ${Math.round(closeTook ?? 0)} ms)`)
else console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}\n  ${kept()}`)
process.exit(wrong.length === 0 ? 0 : 1)
