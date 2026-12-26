/**
 * A limit of one SQLite file, stated as a law and checked (decision 799, ticket 159): a process stopped while it holds
 * the file's write lock (SIGSTOP here; a debugger, a VM's freeze or a pause inside a commit alike) freezes every other
 * writer on the file, the runners' heartbeats and lock refreshes among them. SQLite cannot take the lock back, so past
 * the lease less its margin each runner lets its shards go and refuses their writes (fencing). Once the holder resumes
 * and lets the lock go, every runner holds its shards again within a bound, and no write is lost or doubled.
 *
 * The bound, 11 s at the defaults, is what recovery waits on, in order. While the file is frozen, Effect Cluster's lock
 * refresh fails, so it marks lock storage unhealthy, forgets its shards and force-releases them (`Sharding.js`,
 * `markShardLocksUnhealthy`); recovery is then:
 * - the probe: every `shardLockRefreshInterval` (1 s) Cluster asks storage, with a refresh of no shards, whether it is
 *   healthy, and the provider answers yes once a heartbeat of the runner began since the lease less its margin and
 *   ended (`leased`, in `src/shem-cluster.ts`): the heartbeat the frozen file held back, made once it is free;
 * - the forced release: the delete of the shards' locks, answered once made or after half that interval (0.5 s);
 * - the acquisition loop's next pass, every `entityMessagePollInterval` (0.5 s);
 * - the acquire: its transaction renews the shards' lock rows, which this check reads.
 * Three statements on a file the freeze left busy (its queued writes go first) wait in that order: the heartbeat, the
 * delete and the acquire, each given the lease's margin (`LEASE_MARGIN`, 3 s), the provider's allowance for a statement
 * on a busy file (its lease keeping is cut by it). So the bound is `shardLockRefreshInterval` + half of it +
 * `entityMessagePollInterval` + 3 × `LEASE_MARGIN`: 11 s. (A first derivation, two assignment refreshes and one margin,
 * 5 s, left out the unhealthy storage's probe and release, and the full suite took 3.8 s and then over 5 s.)
 *
 * Two runners on one SQLite file, on the default leases: p in this process, c a child (`fencing-runner.ts`), and once
 * every shard is held by its runner, a holder process (`node -e`) that takes the file's write lock (`BEGIN IMMEDIATE`)
 * and is stopped holding it for 16 s, past the lease (15 s). Two ledgers, one on a shard of each runner, are sent a
 * stamp every 250 ms from 2 s before the stop until 3 s after the shards are held again. Checked (FW1): each runner
 * says its lease lapsed while the holder is stopped (the control: the file was frozen); once the holder resumes and
 * rolls back, every shard's lock is renewed, by p or c, each holding some, within 11 s; and every stamp sent is in its
 * ledger once. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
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
import { tempDir } from "./temp.js"

const STALL = 16_000
// (shardLockRefreshInterval + half of it + entityMessagePollInterval + 3 × LEASE_MARGIN, the defaults: above)
const BOUND = 1_000 + 500 + 500 + 3 * 3_000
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
// asked for here at once, every millisecond, until got)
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

const body = Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-frozen-writer-"))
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
    assert.ok(before.size > 0, "the control: no shard locks before the stop")
    yield* Effect.sleep(STALL)
    // (the control: the file was frozen, and each runner let its shards go)
    const pLapse = pSaid.find((t) => t >= stopped), cLapse = cSaid().find((t) => t >= stopped)
    assert.ok(pLapse !== undefined && cLapse !== undefined, `the control: a runner never said its lease lapsed with the holder stopped (p ${pLapse}, c ${cLapse})`)
    writeFileSync(release, "")
    holder.kill("SIGCONT")
    yield* Effect.promise(() => until(() => hLog().includes("released"), 5_000, () => `the control: the holder, resumed, did not let the lock go: ${hLog()}`))
    const resumed = Date.now()
    // every shard held again, by p or c, each holding some, within the bound
    const renewed = () => {
      const now = new Map(locks().map((l) => [l.shard_id, l]))
      const stale = [...before.keys()].filter((s) => { const l = now.get(s); return l === undefined || (l.address !== P && l.address !== C) || l.acquired_at <= before.get(s)! })
      const by = new Set([...now.values()].filter((l) => before.has(l.shard_id) && l.acquired_at > before.get(l.shard_id)!).map((l) => l.address))
      return { stale, by }
    }
    yield* Effect.promise(() => until(() => { const r = renewed(); return r.stale.length === 0 && r.by.has(P) && r.by.has(C) }, BOUND,
      () => { const r = renewed(); return `not held again: ${r.stale.length} of ${before.size} shard(s) not renewed (${r.stale.slice(0, 5).join(", ")}), renewed by ${[...r.by].join(", ") || "none"}, after the holder let the lock go` }))
    const heldAgain = Date.now() - resumed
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
    return `p's lease lapsed ${pLapse - stopped} ms and c's ${cLapse - stopped} ms after the stop; ${before.size} shards held again ${heldAgain} ms after the holder let go (bound ${BOUND} ms); ${stamps} stamps each once`
  }).pipe(Effect.ensuring(Effect.gen(function* () {
    yield* Scope.close(scope, Exit.void)
    for (const c of children) c.kill("SIGKILL")
    rmSync(dir, { recursive: true, force: true })
  })))
}) as unknown as Effect.Effect<string, unknown, never>

const name = "FW1 a writer stopped holding the file's write lock freezes the file's other writers, and each runner lets its shards go; once it lets the lock go, every runner holds its shards again within the probe's interval, half of it, the acquisition loop's interval and three statements' margins, and no write is lost or doubled"
const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "150 seconds")))
if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
else console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`)
process.exit(Exit.isSuccess(exit) ? 0 : 1)
