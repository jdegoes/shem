/**
 * A Shem protocol boundary on Effect Cluster (decision 570): what a runner of this protocol does with what runners of
 * an earlier one left. Each over a memory store, kept across a runner's restarts, and Effect Cluster's memory message
 * storage:
 *
 * - PB1 the outer shapes frozen: each persisted payload (`Envelope`, `Later`, `TimerCancel`, each with its protocol,
 *   `p`) and each entity's messages, as `FROZEN` holds them. A change to one makes every message of the protocol
 *   before it one Effect Cluster finds malformed, and drops unseen; so they never change. A later protocol may add a
 *   message to an entity (`ADDED`, with the protocol that added it): Effect Cluster reads a persisted message by its
 *   tag, so one of an earlier protocol is read as before, and runners of two protocols never run side by side
 *   (decision 570's guard). An added message's payload is a frozen one too.
 * - PB2 the boundary: a store an earlier protocol wrote (no record of its protocol, `~protocol-records`) with working
 *   records (a call's head, a timer's record, a caller's read mark) and an actor's snapshot of the current format:
 *   each working record is dropped, named, with a line of the counts by kind; the snapshot loads (the actor's state
 *   goes on); the record of the store's protocol is moved on, and a restart drops nothing more.
 * - PB3 idempotent: a runner whose removal of the second record fails does not start, the record of the store's
 *   protocol left; the next runner removes the rest.
 * - PB4 a snapshot of another format (`v`) is not read: the actor refuses each call, `Unavailable` `ProtocolRefused`,
 *   naming both formats, and its snapshot is left, never taken as no state.
 * - PB5 a persisted message of an earlier protocol (none carried, or another): dropped by name, unread (the actor's
 *   state unchanged), its caller told; one of this protocol is applied (the control).
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Cause, Context, Effect, Exit, Layer, Logger, Schema } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Counter, counter } from "./deploys-app.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, any>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body as Effect.Effect<void, unknown>), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

/** A schema's outer shape: its fields, sorted, each with its type, `?` if optional. */
const shapeOf = (ast: any): string => {
  switch (ast._tag) {
    case "Objects": {
      const ps = [...ast.propertySignatures].sort((a: any, b: any) => String(a.name) < String(b.name) ? -1 : 1)
      return `{ ${ps.map((p: any) => `${String(p.name)}${p.type.context?.isOptional ? "?" : ""}: ${shapeOf(p.type)}`).join(", ")} }`
    }
    case "Union": return ast.types.map(shapeOf).join(" | ")
    case "Literal": return JSON.stringify(ast.literal)
    default: return ast._tag
  }
}
const shapeOfSchema = (s: any): string => shapeOf((s.fields !== undefined ? Schema.Struct(s.fields) : s).ast)
// (FROZEN: written once, from the code of protocol 3; never rewritten, decision 570)
const FROZEN: Record<string, string> = {
  "payload Envelope": "{ id: String, p?: Number, wire: String }",
  "payload Later": "{ at: Declaration, id: String, p?: Number, wire: String }",
  "payload TimerCancel": "{ fn?: String, id: String, method?: String, p?: Number, timer: String }",
  "actor": "CancelTimer Deliver DeliverLater Fire Room Wake",
  "ShemCall": "Complete Done Open Poll Renew Send Settle",
  "ShemFn": "CancelTimer Due Input Run RunAt Settle"
}
// (each message a later protocol added, by entity, with that protocol; its payload a frozen one. An entity a later
// protocol added, `ShemFnTable` at 7, is not frozen; its payloads are frozen ones, checked below)
const ADDED: Record<string, Record<string, number>> = {
  "ShemCall": { Applied: 4, AwaitApplied: 4 },
  "ShemFn": { FnRoom: 4, Attach: 7, Detach: 7, Heard: 7 }
}
const shapesNow = (): Record<string, string> => {
  const t = ShemCluster.persistedForTesting
  const out: Record<string, string> = {}
  for (const [k, s] of Object.entries(t.payloads)) out[`payload ${k}`] = shapeOfSchema(s)
  for (const [e, g] of Object.entries(t.entities)) {
    const rs = [...(g as any).requests.entries()] as Array<[string, any]>
    out[e] = rs.map(([tag]) => tag).sort().join(" ")
    for (const [tag, r] of rs) out[`${e} ${tag}`] = shapeOfSchema(r.payloadSchema)
  }
  return out
}

const memory = () => Effect.runSync(Effect.scoped(Effect.map(Layer.build(ShemProvider.memoryStore), (ctx) => Context.get(ctx, ShemProvider.Store))))
type Store = ShemProvider.Store["Service"]
/** One runner over `store` (its own Sharding, no sockets), running `program`; `logs` gets its warnings. */
const hosted = <A>(store: Store, logs: Array<string>, program: Effect.Effect<A, unknown, any>): Effect.Effect<A, unknown> => {
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const logger = Logger.layer([Logger.make((o) => { if (o.logLevel === "Warn") logs.push(String(o.message)) })])
  const env = ShemProvider.host(counter("v1")).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provideMerge(runner),
    Layer.provide(Layer.mergeAll(Layer.succeed(ShemProvider.Store, store), MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config))), Layer.provide(logger))
  return Effect.scoped(Effect.flatMap(Layer.build(env as never), (ctx) => Effect.provide(program, ctx as never))) as never
}
const id = { id: "a" }
const add = (by: number) => Actor.client(Counter)(id).add({ by }) as Effect.Effect<number, unknown, any>
const save = (s: Store, k: string, v: string) => Effect.runSync(Effect.orDie(s.save(k, v)))
const snapshotKey = (s: Store) => { const k = (s.ids?.() ?? []).find((x) => x.startsWith("dpl/")); assert.ok(k !== undefined, "the actor's snapshot"); return k }
/** A store as an earlier protocol left it: an actor of state `n` (its snapshot of the current format), working records
 *  of three kinds, and no record of its protocol. */
const earlier = (n: number) => Effect.gen(function* () {
  const store = memory()
  assert.equal(yield* hosted(store, [], add(n)), n)
  Effect.runSync(Effect.orDie(store.remove!("~protocol-records")))
  save(store, "~call/h1", JSON.stringify({ count: 3 }))
  save(store, "~timer/t1", JSON.stringify({ at: 1 }))
  save(store, "~read/h1", JSON.stringify({ read: 2 }))
  return store
})
const SEEDED = ["~call/h1", "~timer/t1", "~read/h1"]
const working = (s: Store) => (s.ids?.() ?? []).filter((k) => ShemCluster.workingKindOf(k) !== undefined && ["~call/h1", "~timer/t1", "~read/h1"].includes(k))

await Effect.runPromise(Effect.gen(function* () {
  yield* check("PB1-outer-shapes-frozen", Effect.sync(() => {
    const now = shapesNow()
    for (const [k, v] of Object.entries(FROZEN)) {
      const added = ADDED[k] ?? {}
      for (const [tag, at] of Object.entries(added)) assert.ok(at > 3 && at <= ShemCluster.PROTOCOL, `${k} ${tag} added at protocol ${at}, after the frozen 3 and not after ${ShemCluster.PROTOCOL}`)
      const kept = now[k]?.split(" ").filter((tag) => !(tag in added)).join(" ")
      assert.equal(kept, v, `${k} is ${now[k]}, frozen as ${v} (and added ${Object.keys(added).join(", ") || "none"}): a persisted message's outer shape never changes (decision 570)`)
    }
    for (const [k, v] of Object.entries(now)) if (k.startsWith("actor ") || k.startsWith("ShemCall ") || k.startsWith("ShemFn ") || k.startsWith("ShemFnTable ")) {
      // (a persisted message's payload is one of the frozen payloads)
      if (v.includes("p?: Number")) assert.ok(Object.values(FROZEN).includes(v), `${k}'s payload ${v} is not a frozen one`)
    }
  }))
  yield* check("PB2-boundary-dropped-by-name-state-kept", Effect.gen(function* () {
    const store = yield* earlier(5)
    const logs: Array<string> = []
    assert.equal(yield* hosted(store, logs, add(1)), 6, "the snapshot of the current format loads: the actor's state goes on")
    assert.deepEqual(working(store), [], "each working record of the earlier protocol is dropped")
    for (const k of ["~call/h1", "~timer/t1", "~read/h1"])
      assert.ok(logs.some((l) => l.includes(`dropped ${k} (`) && l.includes("a protocol before 3") && l.includes(`runs protocol ${ShemCluster.PROTOCOL}`)), `${k} dropped by name, both protocols: ${logs.join(" | ").slice(0, 600)}`)
    // (the earlier runner's own call's head among them)
    assert.ok(logs.some((l) => /protocol boundary: dropped \d+ working records of .*by kind: ~call\/ \d+, ~read\/ 1, ~timer\/ 1/.test(l)), `the counts by kind: ${logs.filter((l) => l.includes("boundary")).join(" | ").slice(0, 600)}`)
    assert.equal(store.load("~protocol-records"), String(ShemCluster.PROTOCOL), "the store's protocol moved on")
    const again: Array<string> = []
    assert.equal(yield* hosted(store, again, add(1)), 7)
    assert.ok(!again.some((l) => l.includes("protocol boundary")), `a restart drops nothing more: ${again.join(" | ").slice(0, 300)}`)
  }))
  yield* check("PB3-boundary-idempotent", Effect.gen(function* () {
    const inner = yield* earlier(2)
    let removed = 0
    const failing: Store = { ...inner, swap: (k, e, n) => n === undefined && SEEDED.includes(k) && ++removed === 2 ? Effect.fail(new Error("the disk is full")) : inner.swap!(k, e, n) }
    const exit = yield* Effect.exit(hosted(failing, [], add(1)))
    assert.ok(Exit.isFailure(exit), "the runner whose removal failed does not start")
    assert.equal(inner.load("~protocol-records"), undefined, "the store's protocol is not moved on")
    assert.equal(working(inner).length, 2, `one record removed, two left: ${working(inner)}`)
    const logs: Array<string> = []
    assert.equal(yield* hosted(inner, logs, add(1)), 3, "the next runner starts, the state kept")
    assert.deepEqual(working(inner), [], "the rest removed")
    assert.ok(logs.some((l) => /protocol boundary: dropped \d+ working records/.test(l)), logs.join(" | ").slice(0, 400))
  }))
  yield* check("PB4-snapshot-other-format-refused", Effect.gen(function* () {
    const store = memory()
    assert.equal(yield* hosted(store, [], add(4)), 4)
    const k = snapshotKey(store), raw = store.load(k)!
    save(store, k, JSON.stringify({ ...JSON.parse(raw), v: 1 }))
    const said = yield* hosted(store, [], Effect.gen(function* () {
      const out: Array<string> = []
      for (let i = 0; i < 2; i++) {
        const x = yield* Effect.exit(add(1))
        out.push(Exit.isFailure(x) ? Cause.pretty(x.cause) : `answered ${x.value}`)
      }
      return out
    }))
    for (const s of said) {
      assert.match(s, /Unavailable/, `a snapshot of another format refused as Unavailable: ${s.slice(0, 300)}`)
      assert.match(s, /snapshot is of format 1, and this Shem's Cluster provider reads format 2/, `the refusal names both formats: ${s.slice(0, 400)}`)
    }
    assert.equal(store.load(k), JSON.stringify({ ...JSON.parse(raw), v: 1 }), "the snapshot left as it is")
  }))
  yield* check("PB5-message-of-earlier-protocol-dropped", Effect.gen(function* () {
    const store = memory()
    const logs: Array<string> = []
    const after = yield* hosted(store, logs, Effect.gen(function* () {
      assert.equal(yield* add(10), 10)
      const key = snapshotKey(store).slice("dpl/".length)
      const wire = (h: string) => ({ t: "invoke", handle: h, method: "add", argument: { by: 100 }, key: h, replyTo: { kind: "actor", actor: "dpl", key: "caller" } })
      yield* ShemCluster.persistedForTesting.deliver("dpl", key, "old-none", wire("old-none"), undefined)
      yield* ShemCluster.persistedForTesting.deliver("dpl", key, "old-2", wire("old-2"), 2)
      for (let i = 0; i < 50 && logs.filter((l) => l.includes("message was sent at")).length < 2; i++) yield* Effect.sleep("100 millis")
      return yield* add(1)
    }))
    assert.equal(after, 11, "neither message applied: the state unchanged")
    assert.ok(logs.some((l) => /its Deliver message was sent at a protocol before 3 \(it carries none\).*its caller told, ProtocolRefused/.test(l)), logs.join(" | ").slice(0, 600))
    assert.ok(logs.some((l) => new RegExp(`runs Shem's Cluster protocol ${ShemCluster.PROTOCOL}, and its Deliver message was sent at protocol 2`).test(l)), logs.join(" | ").slice(0, 600))
  }))
}))
process.exit(failed ? 1 : 0)
