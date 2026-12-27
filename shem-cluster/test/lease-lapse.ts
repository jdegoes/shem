/**
 * On one node a runner's lease is its process's life (ticket 123): a runner whose lock operations stop completing,
 * alive, keeps its shards however long they stall, and a slow file makes it slower, never makes it fail over; a runner
 * that dies has its shards held by another within a bound of its death, not of its lease.
 *
 * Every lock operation of a runner (refresh, heartbeat, acquire, release) is a write, and on one SQLite file every write
 * waits for the file's one write lock: a runner judged by its renewals' times was judged gone when the file was only
 * slow (the file busy 15 s under the suite's load), and dropped its shards, spuriously, again and again. Judged by its
 * process (`lifeOf`), it holds them until it releases them or its process ends.
 *
 * Two runners on one SQLite file, on the default leases: p in this process, c a child (`fencing-runner.ts`, with
 * `FENCE_BLOCK_FILE`). A ledger whose shard c holds is sent a stamp every 250 ms (`<tag>@<runner>`: which runner
 * applied it; when, c's log line saying so). Then every lock operation c makes is held back while the file exists (the
 * provider's test hook), as a file too busy to let any through would. Checked, in each case: every stamp sent is in
 * the ledger once. Then:
 * - LL1, c's lock operations held back `HELD` (20 s, past the 15 s lease), then let through: c holds the ledger's shard
 *   throughout, says no lapse, and applies stamps while held back; afterwards it holds it still, under the same fencing
 *   generation (nothing moved);
 * - LL2, c's lock operations held back for good, then c killed 5 s later: p's acquire commits the ledger's shard
 *   within `KILL_BOUND` of the kill (its derivation, and what it assumes, below), and c applied none of the stamps
 *   after it.
 * Watched with no read of the file while it runs: p is in this process, so a synchronous read here (busy up to its
 * timeout on a busy file) would hold up the very runner it times. p's takes are heard from the provider's `acquired`
 * hook, c's releases from its own lock operations on its output (`FENCE_TRACE`), through a pipe; the file is read
 * only to find a ledger c holds, before, and for the shard's generation, after.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createWriteStream, rmSync, writeFileSync } from "node:fs"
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

const here = dirname(fileURLToPath(import.meta.url))
const children: Array<ReturnType<typeof spawn>> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL") })

/** How long LL1 holds c's lock operations back: past the default lease (15 s), by which a runner judged by time had
 *  dropped its shards. */
const HELD = 20_000
/**
 * Within how long of c's death p's acquire commits c's shard, term by term:
 * - p learns of the death at its next assignments read (`getRunners`, every `refreshAssignmentsInterval`, 1 s, the
 *   death just after one): c's process is gone, so `kill(pid, 0)` says so (ESRCH) and c is left out, with no start
 *   time read (c's row is not past the lease: its heartbeat stopped 5 s before);
 * - the new assignments open p's shard acquisition loop, which waits on a latch also opened every
 *   `entityMessagePollInterval` (500 ms) and pauses 1 s after each acquire it makes (Effect Cluster's `Sharding`);
 * - one round of those, 1000 + 500 + 1000, twice: once as the loop may have just begun its pause, and once more as an
 *   acquire of other shards may be in flight when the assignments change: the loop waits for it and its pause before
 *   it asks for c's shards, and a storage `acquire` called while one runs joins it (`acquires.single`) and answers
 *   with what that one was asked, so the shard is asked only by the next round. Both are Effect Cluster's and main's
 *   storage's, not ticket 123's; 123 adds the holders' judgement (`holdersJudged`) at the acquire's start, a read;
 * - a second for the acquire itself: that read, its transaction and its commit.
 * It assumes (1) this process's timers fire about on time, each interval above taking about its length, and (3) each
 * statement once given the connection (`connectionLock`: its wait bounded in grants, ticket 179) ends within its term:
 * the assignments read and the acquire within the last second. Neither is bounded here; a run that breaks one says
 * so by failing, and the watching itself takes no time of p's: p's take is heard from its own hook, `acquired`.
 */
const KILL_BOUND = 2 * (1000 + 500 + 1000) + 1000
/** How long LL2 waits for p's take at most: only so that a take that never comes ends the run (four bounds). */
const HANG_GUARD = 4 * KILL_BOUND

/** One case: c's lock operations blocked, then (`recover`) let through again after `HELD`, or c killed. */
const scenario = (recover: boolean) => Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-lease-lapse-"))
  const sqlite = join(dir, "lapse.db")
  const block = join(dir, "block")
  const base = yield* Effect.promise(() => portBlock(20))
  // (c's output, its lock operations among it (`FENCE_TRACE`), kept as it comes, through a pipe: nothing here reads a
  // file or the database to watch c or p, so the watching never holds up p, whose event loop is this one; a copy
  // written beside the file for a failure's reading)
  const log = createWriteStream(join(dir, "c.log"))
  const child = spawn(process.execPath, [join(here, "fencing-runner.js"), sqlite, String(base + 1)], {
    env: { ...process.env, FENCE_NAME: "c", FENCE_BLOCK_FILE: block, FENCE_DEFAULTS: "1", FENCE_TRACE: "1" }, stdio: ["ignore", "pipe", "pipe"]
  })
  children.push(child)
  let cOut = ""
  const P = `localhost:${base}`, C = `localhost:${base + 1}`
  // (each time c let a shard go, by a release or every shard's that ended: the times of its lines)
  const cLet = new Map<string, Array<number>>()
  const cLetAll: Array<number> = []
  const heard = (chunk: Buffer) => {
    const text = chunk.toString("utf8")
    cOut += text
    log.write(text)
    for (const m of text.matchAll(new RegExp(`^\\[(\\d+)\\] lock ${C.replace(/[.]/g, "\\.")} (release|releaseAll) ended \\d+ms asked=\\[([^\\]]*)\\]`, "gm"))) {
      if (m[2] === "releaseAll") cLetAll.push(Number(m[1]))
      else for (const s of m[3]!.split(",")) if (s !== "") cLet.set(s, [...(cLet.get(s) ?? []), Number(m[1])])
    }
  }
  child.stdout!.on("data", heard)
  child.stderr!.on("data", heard)
  const cLog = () => cOut
  // (each time p took a shard: the provider's `acquired` hook, as p's acquire commits, in this process, with no
  // read of the file)
  const pTook = new Map<string, Array<number>>()
  const tookWaiters: Array<() => void> = []
  /** p's first take of `shard` at or after `since` (Date.now()), as heard. */
  const pTookSince = (shard: string, since: number) => pTook.get(shard)?.find((t) => t >= since)
  const hooks = globalThis as { [k: symbol]: object | undefined }
  const hookKey = Symbol.for("shem/cluster/testing")
  hooks[hookKey] = { ...hooks[hookKey], acquired: (runner: string, shards: ReadonlyArray<string>) => {
    if (runner !== P) return
    const now = Date.now()
    for (const s of shards) pTook.set(s, [...(pTook.get(s) ?? []), now])
    for (const w of tookWaiters.splice(0)) w()
  } }
  const bare = (shard: string) => shard.replace(/^default:/, "")
  /** Who let `shard` go or took it from c since `since` (Date.now()), as heard: undefined, c holds it still. */
  const moved = (shard: string, since: number): string | undefined => {
    const took = pTookSince(shard, since), let_ = cLet.get(bare(shard))?.find((t) => t >= since), all = cLetAll.find((t) => t >= since)
    if (took !== undefined) return `p took it ${took - since} ms after`
    if (let_ !== undefined) return `c released it ${let_ - since} ms after`
    if (all !== undefined) return `c released every shard ${all - since} ms after`
    return undefined
  }
  /** When p took `shard` at or after `since`, waiting at most `ms` of this process's timers (a guard against a hang,
   *  not the bound). */
  const pTakes = (shard: string, since: number, ms: number) => new Promise<number | undefined>((resolve) => {
    const timer = setTimeout(() => resolve(pTookSince(shard, since)), ms)
    const look = () => { const t = pTookSince(shard, since); if (t !== undefined) { clearTimeout(timer); resolve(t) } else tookWaiters.push(look) }
    look()
  })
  const read = <A>(f: (db: DatabaseSync) => A, otherwise: A): A => {
    const db = new DatabaseSync(sqlite)
    try { db.exec("pragma busy_timeout = 5000"); return f(db) } catch { return otherwise } finally { db.close() }
  }
  const lockOf = (shard: string) => read((db) => (db.prepare("select address from cluster_locks where shard_id = ?").get(shard) as { address?: string } | undefined)?.address, undefined)
  const genOf = (shard: string) => read((db) => Number((db.prepare("select gen from shem_fence where shard = ?").get(shard) as { gen?: number } | undefined)?.gen ?? 0), 0)
  const lapsedAt = (): number | undefined => { const m = /lease lapsed at (\S+):/.exec(cLog()); return m ? Date.parse(m[1]!) : undefined }
  const scope = yield* Scope.make()
  // (closed by Effect.ensuring, not a `finally`: a failed or interrupted `yield*` skips a generator's `finally`)
  return yield* Effect.gen(function* () {
    const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [ledger], sqlite, runner: { port: base } }) as never, scope) as Effect.Effect<Context.Context<never>>
    const inCtx = <A>(e: Effect.Effect<A, unknown, unknown>) => Effect.runPromise(Effect.provide(e, ctx) as Effect.Effect<A>)
    const shardOf = (key: string) => inCtx(Effect.gen(function* () { const s = yield* Sharding.Sharding; return s.getShardId(key as never, "default").toString() }))
    yield* shardsShared(sqlite, [P, C])
    // a ledger whose shard c holds, and that c applies a stamp to
    let k = "", shard = ""
    for (let next = 0; next < 400 && k === ""; next++) {
      const s = yield* Effect.promise(() => shardOf(`arg:{"k":"l${next}"}`))
      if (lockOf(s) !== C) continue
      yield* Effect.promise(() => inCtx(Actor.client(Ledger)({ k: `l${next}` }).stamp({ tag: `first-l${next}` })))
      if (cLog().includes(`stamped first-l${next}@c\n`)) { k = `l${next}`; shard = s }
    }
    assert.ok(k !== "", "the control: c applied no ledger's stamp")
    // (c holds the shard from here: what moves it from now on is heard, `moved`)
    const heldFrom = Date.now()
    // (the control: c's lock operations are heard, in the form its releases are read from: its acquires' ends)
    assert.ok(new RegExp(`^\\[\\d+\\] lock ${C} acquire ended \\d+ms asked=\\[`, "m").test(cLog()), "the control: no lock operation of c's heard on its output")
    const book = Actor.client(Ledger)({ k })
    const genBefore = genOf(shard)
    // stamps every 250 ms, from before the block until the ledger is held again
    let sending = true
    const sent: Array<string> = []
    const calls: Array<Fiber.Fiber<unknown>> = []
    const sender = Effect.runFork(Effect.gen(function* () {
      for (let i = 0; sending; i++) {
        sent.push(`t${i}`)
        calls.push(Effect.runFork(Effect.provide(Effect.exit(Effect.timeout(book.stamp({ tag: `t${i}` }), "90 seconds")), ctx) as Effect.Effect<unknown>))
        yield* Effect.sleep("250 millis")
      }
    }))
    yield* Effect.sleep("2 seconds")
    // from now on every lock operation c makes is held back
    const blocked = Date.now()
    writeFileSync(block, "")
    let killed = Infinity
    let held: string
    if (recover) {
      // (c holds the shard every moment it is held back, and says no lapse: no take of p's and no release of c's
      // heard since c was found holding it, each as it happened, not sampled)
      yield* Effect.sleep(HELD)
      const during = moved(shard, heldFrom)
      assert.ok(during === undefined, `c let the ledger's shard go while its lock operations were held back: ${during} c was found holding it (held back ${blocked - heldFrom} ms after)`)
      assert.ok(lapsedAt() === undefined, `c said its lease lapsed ${(lapsedAt() ?? 0) - blocked} ms after its lock operations were held back`)
      rmSync(block)
      yield* Effect.sleep("3 seconds")
      const after = moved(shard, heldFrom)
      assert.ok(after === undefined, `c let the ledger's shard go once its lock operations were let through: ${after} c was found holding it`)
      assert.equal(genOf(shard), genBefore, `the ledger's shard moved: generation ${genBefore} -> ${genOf(shard)}`)
      held = `held by c throughout ${HELD} ms of its lock operations held back and after, generation ${genBefore} unmoved`
    } else {
      yield* Effect.sleep("5 seconds")
      const before = moved(shard, heldFrom)
      assert.ok(before === undefined, `c let the ledger's shard go within 5 s of its lock operations held back: ${before} c was found holding it`)
      child.kill("SIGKILL")
      killed = Date.now()
      // (when p's acquire committed the shard, from p's own hook, against the kill: waited for at most HANG_GUARD, which
      // only stops a run that would hang; the bound judged is KILL_BOUND)
      const took = yield* Effect.promise(() => pTakes(shard, killed, HANG_GUARD))
      assert.ok(took !== undefined, `p did not take the ledger's shard within ${HANG_GUARD} ms of c's death (the bound is ${KILL_BOUND} ms)`)
      assert.ok(took - killed <= KILL_BOUND, `p took the ledger's shard ${took - killed} ms after c's death, past the bound, ${KILL_BOUND} ms`)
      held = `taken by p ${took - killed} ms after c was killed (bound ${KILL_BOUND} ms)`
    }
    yield* Effect.sleep("3 seconds")
    sending = false
    yield* Fiber.await(sender)
    const exits = yield* Effect.forEach(calls, (f) => Fiber.await(f))
    // (each call's own exit, in the exit of its fiber)
    const failed = exits.filter((e) => Exit.isFailure(e) || Exit.isFailure(e.value as Exit.Exit<unknown, unknown>))
    const entries = yield* Effect.promise(() => inCtx(book.log()))
    // every stamp once
    const tags = entries.map((e) => e.split("@")[0]!)
    const twice = tags.filter((t, i) => tags.indexOf(t) !== i)
    assert.deepEqual(twice, [], `stamps applied twice: ${twice.join(", ")}`)
    const missing = sent.filter((t) => !tags.includes(t))
    assert.deepEqual(missing, [], `stamps sent but not in the ledger: ${missing.join(", ")} (${failed.length} call(s) failed)`)
    // none by c after its death
    // (when c applied each: its runner's line `[<ms>] stamped <tag>@c`, the first of a turn evaluated more than once)
    const appliedAt = new Map<string, number>()
    for (const m of cLog().matchAll(/^\[(\d+)\] stamped (\S+)$/gm)) if (!appliedAt.has(m[2]!)) appliedAt.set(m[2]!, Number(m[1]))
    const timed = (e: string) => { const [, who] = e.split("@"); return { who, at: appliedAt.get(e) ?? NaN } }
    const late = entries.filter((e) => { const { who, at } = timed(e); return who === "c" && at > killed })
    assert.deepEqual(late, [], `c's writes after its death landed: ${late.join(", ")}`)
    // (the control: c applied stamps while its lock operations were held back)
    const unstamped = entries.filter((e) => e.endsWith("@c") && !appliedAt.has(e))
    assert.deepEqual(unstamped, [], `c's entries with no line of c's saying when: ${unstamped.join(", ")}`)
    const byCBlocked = entries.filter((e) => { const { who, at } = timed(e); return who === "c" && at > blocked && at < Math.min(killed, blocked + HELD) }).length
    assert.ok(byCBlocked > 0, "the control: c applied no stamp while its lock operations were held back")
    return `the ledger's shard ${held}; ${sent.length} stamps each once, ${byCBlocked} by c while its lock operations were held back`
  }).pipe(Effect.ensuring(Effect.gen(function* () {
    yield* Scope.close(scope, Exit.void)
    child.kill("SIGKILL")
  })))
}) as unknown as Effect.Effect<string, unknown, never>

let bad = false
const check = async (name: string, recover: boolean) => {
  const exit = await Effect.runPromise(Effect.exit(Effect.timeout(scenario(recover), "150 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { bad = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`) }
}
await check("LL1 lease lapse: a live runner whose lock operations stop completing past its lease keeps its shards, says no lapse and goes on applying, and holds them still once they complete, under the same generation", true)
await check("LL2 lease lapse: a runner whose lock operations stop completing, then killed, has its shards held by another runner within a bound of its death, and writes nothing after it", false)
process.exit(bad ? 1 : 0)
