// Server-side actor interception (decision 349): `Actor.intercept(D, { m: { before, after } })(implementation)` runs m
// between two functions, installed with the implementation, so every caller goes through them, a turn's request
// included. Checked on memory and on SQLite (restarted while a call is held).
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Effect, Exit, Fiber, Layer, Schema, Scope, Option } from "effect"
import { Actor, Fn, Invocation, ShemProvider, Call, Method } from "../src/shem/index.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("intercept-server")

const ok = (name: string) => console.log(`ok - ${name}`)
const log: Array<string> = []

const Desk = Actor.define("desk-x", {
  methods: {
    quote: { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") },
    served: { result: Schema.Number },
    hold: { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") },
    release: { argument: { price: Schema.Number }, result: Schema.Number },
    held: { result: Schema.Number },
    slow: { result: Schema.String }
  }
})
const desk = Actor.implement(Desk)({
  state: Schema.Struct({ served: Schema.Number }), methods: {
    quote: ({ state, argument, succeed, fail }) => argument.item === "tea"
      ? { state: { served: state.served + 1 }, do: [succeed(3)] }
      : { state: { served: state.served + 1 }, do: [fail("unknown item")] },
    served: ({ state, succeed }) => [succeed(state.served)],
    hold: ({ park }) => [park()],
    release: ({ argument, serving, succeedFor, succeed }) => [...Object.values(serving.hold).map((h) => succeedFor(h, argument.price)), succeed(Object.keys(serving.hold).length)],
    held: ({ serving, succeed }) => [succeed(Object.keys(serving.hold).length)],
    slow: ({ succeed }) => [succeed("ran")]
  },
  on: { start: () => ({ state: { served: 0 } }) }
})

// A caller, whose turn requests Desk.quote: a message sent from inside a turn.
const Caller = Actor.define("desk-caller-x", { methods: { ask: { argument: { item: Schema.String }, result: Schema.String } } })
const caller = Actor.implement(Caller)({
  calls: { q: Call.one(Desk.methods.quote) },
  methods: {
    ask: Method.implement(Caller.methods.ask)({
      calls: { q: Call.one(Desk.methods.quote) },
      on: {
        start: ({ argument: state, request }) => [request.q(state, Actor.idFor(Desk)())],
        response: { q: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? `price ${response.value}` : `refused ${String(Option.getOrThrow(Exit.findErrorOption(response)))}`)] }
      }
    })
  }
})

// before: trims the item; refuses "secret". after: tenfold a price; a refusal answered as 0.
const Check = Actor.before(Desk, "quote", "desk-x.quote.check")
const Show = Actor.after(Desk, "quote", "desk-x.quote.show")
const check = Fn.implement(Check)(({ item }) => Effect.andThen(Effect.sync(() => { log.push(`before ${item}`) }), item.trim() === "secret" ? Effect.fail("unknown item" as const) : Effect.succeed({ item: item.trim() })))
const show = Fn.implement(Show)((o) => Effect.andThen(Effect.sync(() => { log.push(`after ${o.ok ? o.result : o.error}`) }), o.ok ? Effect.succeed(o.result * 10) : Effect.succeed(0)))
// identity functions, for the law
const Id1 = Actor.before(Desk, "quote", "desk-x.quote.id-before")
const Id2 = Actor.after(Desk, "quote", "desk-x.quote.id-after")
const id1 = Fn.implement(Id1)((a) => Effect.succeed(a))
const id2 = Fn.implement(Id2)((o) => o.ok ? Effect.succeed(o.result) : Effect.fail(o.error))
// an outer pair, logging, for composition
const Outer1 = Actor.before(Desk, "quote", "desk-x.quote.outer-before")
const Outer2 = Actor.after(Desk, "quote", "desk-x.quote.outer-after")
const outer1 = Fn.implement(Outer1)((a) => Effect.as(Effect.sync(() => { log.push("outer before") }), a))
const outer2 = Fn.implement(Outer2)((o) => Effect.andThen(Effect.sync(() => { log.push("outer after") }), o.ok ? Effect.succeed(o.result + 1) : Effect.fail(o.error)))
// after on a parked method; a slow before, to interrupt
const HoldShow = Actor.after(Desk, "hold", "desk-x.hold.show")
const holdShow = Fn.implement(HoldShow)((o) => o.ok ? Effect.succeed(o.result * 2) : Effect.fail(o.error))
const Slow = Actor.before(Desk, "slow", "desk-x.slow.wait")
const slow = Fn.implement(Slow)(() => Effect.as(Effect.andThen(Effect.sync(() => { log.push("slow before") }), Effect.sleep("2 seconds")), undefined))

// the sum form: every message's before (logging its method; a "swap" item is sent to another method), and after
const All1 = Actor.beforeAll(Desk, "desk-x.all.before")
const All2 = Actor.afterAll(Desk, "desk-x.all.after")
const all1 = Fn.implement(All1)((m) => Effect.as(Effect.sync(() => { log.push(`all ${m._tag}`) }),
  m._tag === "quote" && m.argument.item === "swap" ? { _tag: "served" as const, argument: undefined } : m))
const all2 = Fn.implement(All2)((o) => o.ok ? Effect.succeed(o.message._tag === "quote" ? (o.result as number) * 10 : o.result) : o.message._tag === "quote" ? Effect.succeed(0) : Effect.fail(o.error))
const fns = Layer.mergeAll(check, show, id1, id2, outer1, outer2, holdShow, slow, all1, all2)
const guarded = Actor.intercept(Desk, { quote: { before: Check, after: Show }, hold: { after: HoldShow }, slow: { before: Slow } })(desk)
const identity = Actor.intercept(Desk, { quote: { before: Id1, after: Id2 } })(desk)
const twice = Actor.intercept(Desk, { quote: { before: Outer1, after: Outer2 } })(guarded)

const outcome = <A, E>(e: Effect.Effect<A, E, any>) => Effect.map(Effect.exit(e), (x) => Exit.isSuccess(x) ? { ok: x.value } : { err: String(Cause.squash(x.cause)) })
const until = <A>(probe: Effect.Effect<A, unknown, any>, done: (a: A) => boolean) => Effect.gen(function* () {
  for (let i = 0; i < 300; i++) { const a = yield* probe; if (done(a)) return a; yield* Effect.sleep("10 millis") }
  return yield* probe
})

const scoped = (impl: unknown, platform: () => Layer.Layer<ShemProvider.ShemProvider>) => Effect.gen(function* () {
  let scope = yield* Scope.make()
  // (one platform for the scope: a restart reopens the same store)
  const plat = platform()
  const build = () => Layer.buildWithScope((ShemProvider.host as any)(impl, caller).pipe(Layer.provideMerge(fns), Layer.provideMerge(plat)) as Layer.Layer<never>, scope)
  let ctx = yield* build()
  const run = <A, E>(e: Effect.Effect<A, E, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<A, E>
  const restart = Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() })
  return { run, restart, close: Effect.suspend(() => Scope.close(scope, Exit.void)) }
})
const d = () => Actor.client(Desk)() as never as Actor.Client<typeof Desk>

const onProvider = (where: string, platform: () => Layer.Layer<ShemProvider.ShemProvider>, durable: boolean) => Effect.gen(function* () {
  const p = yield* scoped(guarded, platform)
  // X1. before rewrites the argument; its failure answers the call, and the method's turn does not run.
  log.length = 0
  assert.equal(yield* p.run(d().quote({ item: " tea " })), 30)
  assert.deepEqual(yield* p.run(outcome(d().quote({ item: "secret" }))), { err: "unknown item" })
  assert.equal(yield* p.run(d().served()), 1)
  assert.deepEqual(log, ["before  tea ", "after 3", "before secret"])
  ok(`X1 ${where}: before rewrites the argument, and its failure answers the call without running the method`)

  // X2. after answers in the method's place, given its outcome, a failure included.
  assert.equal(yield* p.run(d().quote({ item: "milk" })), 0)
  ok(`X2 ${where}: after answers in the method's place, given its outcome (a failure too)`)

  // X3. A message sent from inside another actor's turn is intercepted too.
  assert.equal(yield* p.run((Actor.client(Caller)() as never as Actor.Client<typeof Caller>).ask({ item: " tea" })), "price 30")
  assert.equal(yield* p.run((Actor.client(Caller)() as never as Actor.Client<typeof Caller>).ask({ item: "secret" })), "refused unknown item")
  ok(`X3 ${where}: a message sent from inside another actor's turn is intercepted`)

  // X4. A parked method: after runs on the answer a later turn gives.
  if (durable) {
    // (a receipt names the invocation, so it outlives the process that made the call)
    const receipt = yield* p.run(d().hold.submit({ item: "x" }))
    yield* until(p.run(d().held()), (n) => n === 1)
    yield* p.restart
    assert.equal(yield* p.run(d().held()), 1)
    assert.equal(yield* p.run(d().release({ price: 4 })), 1)
    const call = yield* p.run(Invocation.attach(Desk)(receipt))
    assert.equal(yield* p.run(call as Effect.Effect<number, unknown, never>), 8)
  } else {
    const f = yield* Effect.forkChild(p.run(d().hold({ item: "x" })))
    yield* until(p.run(d().held()), (n) => n === 1)
    assert.equal(yield* p.run(d().release({ price: 4 })), 1)
    assert.equal(yield* Fiber.join(f), 8)
  }
  ok(`X4 ${where}: after runs on the answer a parked invocation is given in a later turn${durable ? ", across a restart" : ""}`)

  // X5. Its caller interrupting a call while before runs: before is interrupted, the method never runs.
  log.length = 0
  const g = yield* Effect.forkChild(p.run(d().slow()))
  yield* until(Effect.sync(() => log.length), (n) => n === 1)
  yield* Fiber.interrupt(g)
  assert.deepEqual(log, ["slow before"])
  assert.equal(yield* p.run(d().held()), 0)
  ok(`X5 ${where}: a call interrupted while before runs ends there; the method never runs`)
  yield* p.close

  // X6. Laws: the identity functions change nothing; two interceptions run the outer before first, outer after last.
  const plain = yield* scoped(desk, platform), same = yield* scoped(identity, platform)
  for (const item of ["tea", "milk"]) assert.deepEqual(yield* same.run(outcome(d().quote({ item }))), yield* plain.run(outcome(d().quote({ item }))))
  yield* plain.close; yield* same.close
  const t = yield* scoped(twice, platform)
  log.length = 0
  assert.equal(yield* t.run(d().quote({ item: "tea" })), 31)
  assert.deepEqual(log, ["outer before", "before tea", "after 3", "outer after"])
  yield* t.close
  ok(`X6 ${where}: the identity functions change nothing; an outer interception wraps an inner one`)

  // X7. { before, after } on a client (client-side) agrees with the same on the implementation (server-side).
  const v = yield* scoped(desk, platform)
  const clientSide = Actor.intercept(Desk, { quote: { before: Check, after: Show } })(d())
  for (const item of [" tea", "milk", "secret"]) {
    const serverSide = yield* scoped(guarded, platform)
    assert.deepEqual(yield* v.run(outcome(clientSide.quote({ item }))), yield* serverSide.run(outcome(d().quote({ item }))))
    yield* serverSide.close
  }
  yield* v.close
  ok(`X7 ${where}: { before, after } on a client agrees with the same on the implementation`)

  // X8. The sum form: every message through one before and one after; a before that answers another method's
  // message interrupts the call; it agrees with the record form whose functions do the same per method.
  const s = yield* scoped(Actor.interceptAll(Desk, { before: All1, after: All2 })(desk), platform)
  log.length = 0
  assert.equal(yield* s.run(d().quote({ item: "tea" })), 30)
  assert.equal(yield* s.run(d().quote({ item: "milk" })), 0)
  assert.equal(yield* s.run(d().served()), 2)
  assert.deepEqual(log, ["all quote", "all quote", "all served"])
  assert.deepEqual(yield* s.run(outcome(d().quote({ item: "swap" }))), { err: "Error: All fibers interrupted without error" })
  const viaClient = Actor.interceptAll(Desk, { before: All1, after: All2 })(d())
  yield* s.close
  for (const item of ["tea", "milk"]) {
    const serverSide = yield* scoped(Actor.interceptAll(Desk, { before: All1, after: All2 })(desk), platform), v2 = yield* scoped(desk, platform)
    assert.deepEqual(yield* v2.run(outcome(viaClient.quote({ item }))), yield* serverSide.run(outcome(d().quote({ item }))))
    yield* serverSide.close; yield* v2.close
  }
  ok(`X8 ${where}: interceptAll's before and after see every message; another method's message interrupts; client-side agrees`)
})

const dir = tempDir(join(tmpdir(), "shem-xserver-"))
let n = 0
Effect.runPromise(Effect.gen(function* () {
  yield* onProvider("memory", () => ShemProvider.memory, false)
  yield* onProvider("SQLite", () => ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir, `x${++n}.db`)))), true)
  // X9. What cannot be intercepted server-side is refused, naming why.
  const Inv = Actor.define("desk-inv-x", { methods: { m: { result: Schema.Number } } })
  const inv = Actor.implement(Inv)({ methods: { m: Method.implement(Inv.methods.m)({ on: { start: ({ succeed }) => [succeed(1)] } }) } })
  const Before = Actor.before(Inv, "m", "desk-inv-x.m.before")
  assert.throws(() => Actor.intercept(Inv, { m: { before: Before } })(inv), /handled by an invocation child; server-side interception wraps a method's turn/)
  assert.throws(() => (Actor.intercept as any)(Desk, { quote: { before: 1 } }), /quote.before is not a function's definition/)
  ok("X9 a method handled by an invocation child, and a before that is no function, are refused")
}) as Effect.Effect<void>).then(
  () => { rmSync(dir, { recursive: true, force: true }); process.exit(0) },
  (e) => { console.error(e); rmSync(dir, { recursive: true, force: true }); process.exit(1) })

// X10 (type-only)
export const typeOnly = () => {
  // an implementation intercepted needs its functions where it is hosted
  const requirements: Layer.Layer<never, never, Fn.AvailableOf<Fn.SignatureOf<typeof Check>>> = Layer.empty as never
  void requirements
  // @ts-expect-error before answers the method's argument
  Fn.implement(Check)(() => Effect.succeed(1))
  // @ts-expect-error an around intercepts a client only
  Actor.intercept(Desk, { quote: (_a, next) => next })(desk)
  // @ts-expect-error after sees one answer: a streaming method has none
  Actor.after(Actor.define("s-x", { methods: { s: { emits: Schema.Number } } }), "s", "s-x.after").name
}
