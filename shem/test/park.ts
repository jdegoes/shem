// A one-turn method's `park()` (decision 348): its invocation stays open, exactly as if the method were
// implemented by `Method.implement(method)({})`. Each check runs on TestRuntime's provider peers: memory,
// SQLite (restarted while parked), and Http.provider in front of Http.handler.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Fiber, Layer, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, Invocation, ShemProvider } from "../src/shem/index.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("park")

const ok = (name: string) => console.log(`ok - ${name}`)

// A gate: `wait` parks; `open` answers every parked wait; `heard` lists the ends `on.ended` heard; `feed` parks
// a stream that `push` writes to.
const Gate = Actor.define("park-gate", {
  methods: {
    wait: { argument: { who: Schema.String }, result: Schema.String },
    open: { argument: { word: Schema.String }, result: Schema.Number },
    heard: { result: Schema.Array(Schema.String) },
    feed: { emits: Schema.Number, result: Schema.String },
    push: { argument: { n: Schema.Number, last: Schema.Boolean }, result: Schema.Number },
    both: { result: Schema.String },
    waiting: { result: Schema.Number }
  }
})
const gate = Actor.implement(Gate)({
  state: Schema.Struct({ who: Schema.Record(Schema.String, Schema.String), heard: Schema.Array(Schema.String) }),
  methods: {
    wait: ({ state, argument, caller, park }) => ({ state: { ...state, who: { ...state.who, [caller.id]: argument.who } }, do: [park()] }),
    open: ({ state, argument, serving, succeedFor, succeed }) => [
      ...Object.values(serving.wait).map((h) => succeedFor(h, `${state.who[h.id]}: ${argument.word}`)),
      succeed(Object.keys(serving.wait).length)
    ],
    heard: ({ state, succeed }) => [succeed(state.heard)],
    feed: ({ park }) => [park()],
    push: ({ argument, serving, emitFor, succeedFor, succeed }) => [
      ...Object.values(serving.feed).flatMap((h) => argument.last ? [emitFor(h, argument.n), succeedFor(h, "done")] : [emitFor(h, argument.n)]),
      succeed(Object.keys(serving.feed).length)
    ],
    both: ({ park, succeed }) => [park(), succeed("ended")],
    waiting: ({ serving, succeed }) => [succeed(Object.keys(serving.wait).length)]
  },
  on: { start: () => ({ state: { who: {}, heard: [] } }),
    ended: {
      wait: ({ state, outcome }) => ({ state: { ...state, heard: [...state.heard, Exit.isSuccess(outcome) ? `ok ${String(outcome.value)}` : Exit.hasInterrupts(outcome) ? "interrupted" : "failed"] } })
    }
  }
})

const until = <A>(probe: Effect.Effect<A, unknown, any>, done: (a: A) => boolean) => Effect.gen(function* () {
  for (let i = 0; i < 300; i++) { const a = yield* probe; if (done(a)) return a; yield* Effect.sleep("10 millis") }
  return yield* probe
})

/** The checks, through a client whose calls run in `run`'s context; `restart`, if given, restarts the provider. */
const checks = (where: string, run: <A, E>(e: Effect.Effect<A, E, any>) => Effect.Effect<A, E>, restart?: Effect.Effect<void>) => Effect.gen(function* () {
  const g = (k: string) => Actor.client(Gate)() as never as Actor.Client<typeof Gate>
  const c = g(where)

  // P1. A parked invocation stays open past its turn, and a later turn ends it (an end the actor makes, which
  // on.ended does not hear, as for an invocation child's).
  const f1 = yield* Effect.forkChild(run(c.wait({ who: "ann" })))
  yield* until(run(c.waiting()), (n) => n === 1)
  assert.equal(yield* run(c.open({ word: "go" })), 1)
  assert.equal(yield* Fiber.join(f1), "ann: go")
  assert.deepEqual(yield* run(c.heard()), [])
  ok(`P1 ${where}: a parked invocation stays open, and a later turn ends it`)

  // P2. Its caller interrupting it ends it, heard by on.ended as interrupted.
  const f2 = yield* Effect.forkChild(run(c.wait({ who: "bob" })))
  yield* until(run(c.waiting()), (n) => n === 1)
  yield* Fiber.interrupt(f2)
  yield* until(run(c.heard()), (h) => h.length === 1)
  assert.deepEqual(yield* run(c.heard()), ["interrupted"])
  assert.equal(yield* run(c.waiting()), 0)
  ok(`P2 ${where}: its caller interrupting it ends it, heard by on.ended as interrupted`)

  // P3. A parked stream: later turns write to it and end it.
  const got: Array<number> = []
  const f3 = yield* Effect.forkChild(run(Ch.runForEach(c.feed(), (n: number) => Effect.sync(() => { got.push(n) })) as never as Effect.Effect<string>))
  yield* until(run(c.push({ n: 1, last: false })), (n) => n === 1)
  assert.equal(yield* run(c.push({ n: 2, last: true })), 1)
  yield* Fiber.join(f3)
  assert.deepEqual(got.slice(-2), [1, 2])
  ok(`P3 ${where}: a parked stream is written to and ended by later turns`)

  // P4. Parking and ending one invocation in one turn is a defect; the end stands.
  assert.equal(yield* run(c.both()), "ended")
  ok(`P4 ${where}: parking an invocation it also ends is a defect, and the end stands`)

  // P5. A parked invocation is durable: it is still open after a restart, and ends then.
  if (restart) {
    const receipt = yield* run(c.wait.submit({ who: "cy" }))
    yield* until(run(c.waiting()), (n) => n === 1)
    yield* restart
    assert.equal(yield* run(c.waiting()), 1)
    assert.equal(yield* run(c.open({ word: "later" })), 1)
    const call = yield* run(Invocation.attach(Gate)(receipt))
    assert.equal(yield* run(call as Effect.Effect<string, unknown, never>), "cy: later")
    ok(`P5 ${where}: a parked invocation survives a restart and ends after it`)
  }
})

const layered = (where: string, platform: () => Layer.Layer<ShemProvider.ShemProvider>, restarts: boolean) => Effect.gen(function* () {
  let scope = yield* Scope.make()
  const build = () => Layer.buildWithScope(ShemProvider.host(gate).pipe(Layer.provideMerge(platform())) as unknown as Layer.Layer<never>, scope)
  let ctx = yield* build()
  const run = <A, E>(e: Effect.Effect<A, E, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<A, E>
  const restart = Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() })
  yield* checks(where, run, restarts ? restart : undefined)
  yield* Scope.close(scope, Exit.void)
})

const dir = tempDir(join(tmpdir(), "shem-park-"))
const http = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const server = yield* Layer.buildWithScope(ShemProvider.host(gate).pipe(Layer.provideMerge(ShemProvider.memory)) as unknown as Layer.Layer<never>, scope)
  const handle = yield* Effect.provide(Http.handler(Gate) as Effect.Effect<Http.Handler, never, any>, server)
  const client = yield* Layer.buildWithScope(ShemProvider.remote({ actors: [Gate] }).pipe(
    Layer.provideMerge(Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never }))) as unknown as Layer.Layer<never>, scope)
  yield* checks("Http.provider", <A, E>(e: Effect.Effect<A, E, any>) => Effect.provide(e, client) as Effect.Effect<A, E>)
  yield* Scope.close(scope, Exit.void)
})

const quiet = { error: console.error }
console.error = () => {}   // (P4's defect is logged)
Effect.runPromise(Effect.gen(function* () {
  yield* layered("memory", () => ShemProvider.memory, false)
  yield* layered("SQLite", () => ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir, "shem.db")))), true)
  yield* http
}) as Effect.Effect<void>).then(
  () => { rmSync(dir, { recursive: true, force: true }); process.exit(0) },
  (e) => { console.error = quiet.error; console.error(e); rmSync(dir, { recursive: true, force: true }); process.exit(1) })

// P6 (type-only): `park` is a one-turn method's; serving and on.ended cover every method.
export const typeOnly = () => Actor.implement(Gate)({
  methods: {
    wait: ({ park }) => [park()], open: ({ succeed }) => [succeed(0)], heard: ({ succeed }) => [succeed([])],
    feed: ({ park }) => [park()], push: ({ succeed }) => [succeed(0)], both: ({ succeed }) => [succeed("")],
    // @ts-expect-error park takes no argument
    waiting: ({ park, succeed }) => [park(1), succeed(0)]
  },
  on: {
    start: (ctx) => {
      // @ts-expect-error park is a one-turn method's only
      ctx.park
      return []
    }
  }
})
