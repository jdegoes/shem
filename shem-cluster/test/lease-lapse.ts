/**
 * A runner whose lock operations stop completing keeps its shards for the lease less 3 s since its last refresh began
 * (12 s at the default 15 s lease), then lets them go, and from then on none of its writes lands; its shards are held
 * again within a bound, by it once its storage answers again (under a new fencing generation), or by another runner
 * while it does not.
 *
 * A runner's lock refreshes are answered within half a second from what its last successful refresh confirmed
 * (`leased`), while that confirmation provably holds: on a busy file a refresh may take seconds, and Effect Cluster,
 * which gives a refresh one interval (a second), dropped every shard of a runner whose refresh overran. Once the
 * confirmation lapses with no refresh having ended, the shards are answered gone, Effect Cluster releases them, and
 * the runner's store refuses their writes (`stillHeld`): its fencing generation is dead, and its next take of the
 * shard moves the generation on. Its heartbeat is a lock operation too: while none completes it ages, and once it is
 * a lease old the other runners take the runner as gone and share its shards among themselves.
 *
 * Two runners on one SQLite file, on the default leases: p in this process, c a child (`fencing-runner.ts`, with
 * `FENCE_BLOCK_FILE`). A ledger whose shard c holds is sent a stamp every 250 ms (`<tag>@<runner>`: which runner
 * applied it; when, c's log line saying so, stamped with its time by its runner, not by the handler, which reads no
 * clock). Then every lock operation c makes (refresh, heartbeat, acquire, release) is held back while
 * the file exists (the provider's test hook). Checked, in each case: c keeps its shards for 9 s at least and says its
 * lease lapsed 10 to 14 s after the block; every stamp sent is in the ledger once; and none applied by c after its
 * lapse (while blocked) is. Then:
 * - LL1, its storage answers again 2 s after the lapse: the ledger's shard is held again within 5 s of that, and its
 *   fencing generation has moved on;
 * - LL2, its storage never answers again: p holds the ledger's shard within 25 s of the block (c's heartbeat a lease
 *   old, 15 s, and the assignment refreshed).
 * c is never killed: a runner alive, but whose storage stopped answering, must not hold its shards from everyone.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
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

const here = dirname(fileURLToPath(import.meta.url))
const children: Array<ReturnType<typeof spawn>> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL") })
const until = async (ok: () => boolean | Promise<boolean>, ms: number, what: string | (() => string)) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await ok()) return; await new Promise((r) => setTimeout(r, 100)) }
  throw new Error(`${typeof what === "string" ? what : what()}, in ${ms} ms`)
}

/** One case: c's lock operations blocked, then (`recover`) let through again 2 s after its lease lapsed, or never. */
const scenario = (recover: boolean) => Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-lease-lapse-"))
  const sqlite = join(dir, "lapse.db")
  const block = join(dir, "block")
  const base = yield* Effect.promise(() => portBlock(20))
  const log = join(dir, "c.log")
  const child = spawn(process.execPath, [join(here, "fencing-runner.js"), sqlite, String(base + 1)], {
    env: { ...process.env, FENCE_NAME: "c", FENCE_BLOCK_FILE: block, FENCE_DEFAULTS: "1" }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")]
  })
  children.push(child)
  const cLog = () => { try { return readFileSync(log, "utf8") } catch { return "" } }
  const P = `localhost:${base}`, C = `localhost:${base + 1}`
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
    yield* Effect.sleep("9 seconds")
    assert.ok(lapsedAt() === undefined, `c said its lease lapsed ${(lapsedAt() ?? 0) - blocked} ms after the block, before 9 s`)
    assert.equal(lockOf(shard), C, "c let the ledger's shard go within 9 s of the block")
    yield* Effect.promise(() => until(() => lapsedAt() !== undefined, 20_000, "c never said its lease lapsed"))
    const lapse = lapsedAt()!
    assert.ok(lapse - blocked >= 10_000 && lapse - blocked <= 14_000, `c's lease lapsed ${lapse - blocked} ms after the block, not within 10 to 14 s`)
    let unblocked = Infinity
    let heldAgain: string
    if (recover) {
      yield* Effect.sleep("2 seconds")
      unblocked = Date.now()
      rmSync(block)
      yield* Effect.promise(() => until(() => lockOf(shard) !== undefined && genOf(shard) > genBefore, 5_000, () => `the ledger's shard not held again under a new generation 5 s after c's storage answered again (held by ${lockOf(shard)}, generation ${genOf(shard)}, was ${genBefore})`))
      heldAgain = `held again by ${lockOf(shard) === C ? "c" : "p"} ${Date.now() - unblocked} ms after c's storage answered again, generation ${genBefore} -> ${genOf(shard)}`
    } else {
      yield* Effect.promise(() => until(() => lockOf(shard) === P, Math.max(0, blocked + 25_000 - Date.now()), () => `p did not hold the ledger's shard within 25 s of the block (held by ${lockOf(shard)})`))
      heldAgain = `held by p ${Date.now() - blocked} ms after the block`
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
    // none by c after its lapse while its storage stayed blocked
    // (when c applied each: its runner's line `[<ms>] stamped <tag>@c`, the first of a turn evaluated more than once)
    const appliedAt = new Map<string, number>()
    for (const m of cLog().matchAll(/^\[(\d+)\] stamped (\S+)$/gm)) if (!appliedAt.has(m[2]!)) appliedAt.set(m[2]!, Number(m[1]))
    const timed = (e: string) => { const [, who] = e.split("@"); return { who, at: appliedAt.get(e) ?? NaN } }
    const late = entries.filter((e) => { const { who, at } = timed(e); return who === "c" && at > lapse && at < unblocked })
    assert.deepEqual(late, [], `c's writes after its lease lapsed landed: ${late.join(", ")}`)
    // (the control: c applied stamps after the block, before its lapse)
    const unstamped = entries.filter((e) => e.endsWith("@c") && !appliedAt.has(e))
    assert.deepEqual(unstamped, [], `c's entries with no line of c's saying when: ${unstamped.join(", ")}`)
    const byCBlocked = entries.filter((e) => { const { who, at } = timed(e); return who === "c" && at > blocked && at < lapse }).length
    assert.ok(byCBlocked > 0, "the control: c applied no stamp while its lock operations were blocked")
    return `c's lease lapsed ${lapse - blocked} ms after the block; the ledger's shard ${heldAgain}; ${sent.length} stamps each once, ${byCBlocked} by c while blocked, none by c after its lapse while blocked`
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
await check("LL1 lease lapse: a runner whose lock operations stop completing keeps its shards for the lease less 3 s, then lets them go and writes nothing; once its storage answers again its shards are held again within 5 s, under a new generation", true)
await check("LL2 lease lapse: a runner whose lock operations never complete again, though alive, has its shards held by another runner within 25 s, and writes nothing after its lapse", false)
process.exit(bad ? 1 : 0)
