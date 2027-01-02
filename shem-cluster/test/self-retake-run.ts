/**
 * Ticket 86: a call survives its runner losing its shard and taking it back. On one node a runner is judged by its
 * process and keeps its shards while it lives (ticket 123, `runner-life.ts`); while a registered runner of the file
 * cannot be so judged (no identity, as a runner of an earlier version), every runner keeps the time rule for itself
 * (RL4), and one whose lock operations stall past the lease loses its shards, and takes them back once it can. Here
 * one runner on a file, with short leases, is made to keep the time rule (such a runner registered beside it); a
 * client over its HTTP port holds an actor's turn back (HB-CH1's setup, `held-bound-http.ts`: a first turn of
 * `FIRST` elements of `SIZE` characters, admitted whole, then a turn that waits while the client reads nothing);
 * then every lock operation of the process is held back (`blockLocks`) until the runner's own lock on the actor's
 * shard has lapsed and its lease keeping has let the shard go, and let go again:
 *
 * - SR1 (`self-retake.ts`) the runner lets the shard go and takes it back, and the call goes on as the client reads: its
 *   turn is applied once (the tally reaches `FIRST + 1`, by two turns), and the client reads every element once, in
 *   order. (The ticket's hypothesis, from the fences of 2026-12-16: the restarted entity never waits again for the
 *   turn, and the call never goes on.)
 * - SR2 (`self-retake-order.ts`) the same, with the release and the take back both between two looks at the lock row:
 *   no look is made until the shard's fencing generation (`shem_fence`) has moved on. Ticket 582: SR1 knew the shard
 *   was let go only by a look that found no lock row, so a release and take back between two looks (505's suite, under
 *   load) left it waiting with no bound. A take back is now told by either: a look that found no row, or the runner
 *   holding the shard at a later generation than the one it held, which a take after the lapse moves on and a refresh
 *   of the lock does not. The wait for it ends on no progress (`STALLED`), not at the mutant harness's 600 s.
 * Their mutants (`self-retake-mutants.mjs`): `parked-forgotten` restores a stored actor without what it kept waiting
 * (SR1); `no-row-only` tells a take back only by a look that found no row, as before ticket 582 (SR2).
 *
 * Handshakes, not times: each stage waits on state (the lock row's holder, the provider's lease mode and its account
 * of what waits, the tally's handler), and says each change (`# SR1 ...`), so the runner's silence deadline bounds a
 * stage with no progress. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { request as httpRequest } from "node:http"
import type { IncomingMessage } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Context, Effect, Exit, Layer, Schema } from "effect"
import { Runner, RunnerAddress, RunnerStorage } from "effect/cluster"
import { Actor, Call, Method, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let latest = 0
const Tally = Actor.define("srtally", { methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  // (each turn's new total, told as it is computed: the check waits on it, making no call. A turn may be computed more
  // than once, so the check counts no computations: its total, asked at the end, says each turn was applied once)
  methods: { add: ({ state, argument }) => { latest = state + argument.by; return { state: latest } }, total: ({ state, succeed }) => [succeed(state)] }
})
const Tap = Actor.define("srtap", { methods: {
  pour: { argument: { first: Schema.Number, size: Schema.Number }, receives: Schema.Struct({ count: Schema.Number }), emits: Schema.String, result: Schema.Number } } })
const tap = Actor.implement(Tap)({
  methods: {
    pour: Method.implement(Tap.methods.pour)({
      calls: { add: Call.one(Tally.methods.add) },
      on: {
        start: ({ argument, trigger, emit }) => [...Array.from({ length: argument.first }, () => emit("x".repeat(argument.size))), trigger.add({ by: argument.first }, Actor.idFor(Tally)())],
        received: ({ element, trigger, emit }) => [...Array.from({ length: element.count }, () => emit("y")), trigger.add({ by: element.count }, Actor.idFor(Tally)())]
      }
    })
  }
})

const FIRST = 40, SIZE = 1_000_000
/** No change for this long (ms), once the client reads, is a stopped call: a guard on progress only. */
const STALLED = 60_000
const sharding = { shardLockExpiration: "6 seconds", shardLockRefreshInterval: "1 second", runnerHealthCheckInterval: "1 second" } as const
let blocked = false
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { blockLocks: () => blocked }

/** SR1 (`latched` false) or SR2 (`latched`: no look at the lock row until the shard's generation has moved on): prints
 *  `ok - <name>` or `not ok - <name>`, and gives the exit code. */
export const retake = async (tag: "SR1" | "SR2", latched: boolean): Promise<number> => {
const dir = tempDir(join(tmpdir(), "shem-cluster-sr-"))
const file = join(dir, "sr.db")
const base = await portBlock(20)
const ME = `localhost:${base}`, OLD = `localhost:${base + 7}`
latest = 0
const name = `${tag} a call whose runner loses its shard and takes it back${latched ? " between two looks at its lock" : ""} goes on as its client reads: its turn applied once, every element heard once, in order`
const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Effect.gen(function* () {
  const t0 = performance.now()
  let was = ""
  const say = (what: string) => Effect.sync(() => { if (what !== was) { was = what; console.log(`# ${tag} ${Math.round(performance.now() - t0)} ms: ${what}`) } })
  const tick = Effect.promise(() => new Promise((r) => setTimeout(r, 20)))
  const ctx = yield* Layer.build(ShemCluster.host({ actors: [tap, tally] as never, sqlite: file, runner: { port: base }, http: { port: base + 1 }, sharding }) as never) as Effect.Effect<Context.Context<any>, unknown, never>
  const internals = (Context.get(ctx, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { testing: { parked: Map<string, number> } }>)[Symbol.for("shem/internal/system")]!
  const parked = () => [...(internals.testing.parked ?? [])].filter(([k]) => k.startsWith("srtap/")).reduce((a, [, n]) => a + n, 0)
  const read = (f: (db: DatabaseSync) => unknown) => { const db = new DatabaseSync(file, { readOnly: true }); try { return f(db) } finally { db.close() } }
  /** The holder of the lock on the shard of the actor's entity, its age (s) and the shard, or undefined. */
  const lock = () => read((db) => db.prepare("select l.shard_id as shard, l.address as address, strftime('%s', 'now') - strftime('%s', l.acquired_at) as age from cluster_locks l join cluster_messages m on m.shard_id = l.shard_id where m.entity_type = 'Shem/srtap' limit 1").get()) as { shard: string; address: string; age: number } | undefined
  /** The fencing generation of `shard` (`shem_fence`: moved on by a take after the holder's lease lapsed, never by a
   *  refresh of its lock), 0 if none yet. */
  const gen = (shard: string) => read((db) => { try { return Number((db.prepare("select gen from shem_fence where shard = ?").get(shard) as { gen?: number | bigint } | undefined)?.gen ?? 0) } catch { return 0 } }) as number
  // (the call: its answer not read (paused) until told)
  let response: IncomingMessage | undefined
  const chunks: Array<Buffer> = []
  const req = httpRequest({ host: "127.0.0.1", port: base + 1, method: "POST", path: "/srtap/arg%3A/pour", headers: { "content-type": "application/x-ndjson" } })
  yield* Effect.addFinalizer(() => Effect.sync(() => { req.destroy() }))
  const answered = new Promise<IncomingMessage>((resolve, reject) => { req.on("response", (r) => { r.pause(); r.on("data", (c: Buffer) => chunks.push(c)); response = r; resolve(r) }); req.on("error", reject) })
  req.write(JSON.stringify({ argument: { first: FIRST, size: SIZE } }) + "\n")
  yield* Effect.promise(() => answered)
  while (latest !== FIRST) { yield* say(`the first turn: the tally ${latest}`); yield* tick }
  req.write(JSON.stringify({ element: { count: 1 } }) + "\n")
  while (parked() === 0 && latest !== FIRST + 1) { yield* say(`the second turn: parked ${parked()}, the tally ${latest}`); yield* tick }
  assert.equal(parked(), 1, "the control: the turn waits while the client reads nothing")
  yield* say("the turn waits")
  // (a runner that cannot be judged by process, registered: the time rule, RL4)
  const storage = Context.get(ctx, RunnerStorage.RunnerStorage as any) as unknown as RunnerStorage.RunnerStorage["Service"]
  const [h, p] = OLD.split(":")
  yield* storage.register(new Runner.Runner({ address: new RunnerAddress.RunnerAddress({ host: h!, port: Number(p) }), groups: ["default"], weight: 1 }), true)
  while (ShemCluster.leaseModeForTesting(ME)?.timed !== true) { yield* say(`the time rule: ${JSON.stringify(ShemCluster.leaseModeForTesting(ME))}`); yield* tick }
  yield* say("the runner keeps the time rule")
  const held = lock()
  assert.equal(held?.address, ME, `the control: the actor's shard is held by ${held?.address}, not this runner`)
  // (its lock operations held back until its lock has lapsed and its lease keeping let the shard go)
  blocked = true
  for (;;) {
    const l = lock()
    yield* say(`held back: the lock ${l?.address ?? "none"} ${l?.age ?? ""} s old, parked ${parked()}`)
    if (l === undefined || l.age > 8) break
    yield* tick
  }
  // (the generation the runner held the shard at)
  const shard = held!.shard, g0 = gen(shard)
  blocked = false
  // (SR2's order: no look at the lock row until the shard's generation has moved on, so the release and the take back
  // both come between two looks)
  while (latched && gen(shard) <= g0) { yield* say(`not looking: the generation ${gen(shard)}, held at ${g0}`); yield* tick }
  // (the runner takes the shard back, once it has let it go: a look found no lock row, or it holds the shard at a later
  // generation, a take since the lapse, not a refresh; judged by progress, the row's holder and generation, with no
  // bound while they change)
  let gone = false, was2 = "", since2 = performance.now()
  for (;;) {
    const l = lock()
    const g = gen(shard)
    yield* say(`let go: the lock ${l?.address ?? "none"} ${l?.age ?? ""} s old, the generation ${g} (held at ${g0}), parked ${parked()}`)
    if (l === undefined) gone = true
    if (l?.address === ME && (gone || g > g0)) break
    const now = `${l?.address ?? "none"} at ${g}`
    if (now !== was2) { was2 = now; since2 = performance.now() }
    assert.ok(performance.now() - since2 < STALLED, `the shard was not seen taken back: nothing changed for ${STALLED / 1000} s, its lock ${now} (held at ${g0}), no look having found it gone`)
    yield* tick
  }
  yield* say("the shard taken back")
  response!.resume()
  // (the lines read whole, each an element or the call's end; the last, unended, still coming)
  const lines = () => { const all = Buffer.concat(chunks).toString("utf8"); return all.slice(0, all.lastIndexOf("\n") + 1).split("\n").filter((l) => l !== "") }
  const newlines = () => chunks.reduce((a, c) => { let n = 0; for (const b of c) if (b === 10) n++; return a + n }, 0)
  const elements = () => lines().map((l) => JSON.parse(l) as { element?: string }).filter((l) => l.element !== undefined).map((l) => l.element!)
  // (judged by progress: the call has stopped once nothing it is heard by changes for `STALLED` ms, what was read and
  // the tally alike; a guard, never reached while it goes on)
  let mark = "", since = performance.now()
  while (!(newlines() >= FIRST + 1 && latest === FIRST + 1)) {
    const now = `${newlines()} lines, the tally ${latest}`
    if (now !== mark) { mark = now; since = performance.now() }
    assert.ok(performance.now() - since < STALLED, `the call did not go on once its shard was taken back: nothing changed for ${STALLED / 1000} s, at ${now} (of ${FIRST + 1} lines, the tally ${FIRST + 1})`)
    yield* say(`reading: ${now}`)
    yield* tick
  }
  // (nothing more comes: a call of the tally answered, one round trip through the runner, and what was read is the same)
  const before = chunks.reduce((a, c) => a + c.length, 0)
  const total = yield* (Effect.provide(Actor.client(Tally)().total(), ctx) as Effect.Effect<number>)
  assert.equal(chunks.reduce((a, c) => a + c.length, 0), before, "the client heard more once every element had come")
  assert.deepEqual(elements().map((e) => `${e[0]}${e.length}`), [...Array.from({ length: FIRST }, () => `x${SIZE}`), "y1"], "the client heard each element once, in order")
  assert.equal(total, FIRST + 1, `the tally's total is ${total}, not ${FIRST + 1}`)
  return `${elements().length} elements, the tally ${total}`
}))))
if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
else console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`)
rmSync(dir, { recursive: true, force: true })
return Exit.isSuccess(exit) ? 0 : 1
}
