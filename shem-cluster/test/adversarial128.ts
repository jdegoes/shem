/**
 * Adversarial checks, pass 128, on Effect Cluster (run time, under decision 297): decision 320's twin definitions
 * (two definitions of one name that agree on JSON, each side reading values through its own Schemas) where an actor
 * is the caller: an actor's child calling a function whose definition differs from the published one (its argument,
 * yields and received elements), and an actor's child upserting, creating and calling an actor through a twin; and
 * Effect code creating through a twin (`Provider.start` with the caller's definition). Each value must reach the
 * callee as a value of its own Schema, and come back as one of the caller's.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Cause, Effect, Exit, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { TestRunner } from "effect/cluster"
import { Actor, Child, Fn, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = <R>(name: string, body: Effect.Effect<void, unknown, R>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "20 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(Cause.squash(exit.cause)).split("\n").slice(0, 8).join("\n  ")}`) }
})
const expect = (what: string, got: unknown, want: unknown) => got === want ? Effect.void : Effect.fail(new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`))

// the published function's definition: a string argument, string elements both ways
const Heard = Fn.define("adv128cheard", { argument: Schema.String, receives: Schema.String, yields: Schema.String, result: Schema.String })
// the caller's: the same JSON, read as numbers
const Sent = Fn.define("adv128cheard", { argument: Schema.NumberFromString, receives: Schema.NumberFromString, yields: Schema.NumberFromString, result: Schema.String })
const heard = Fn.implement(Heard)((a) => Ch.concatWith(Ch.fromIterable([a]), () =>
  Fn.fold(`${typeof a} ${JSON.stringify(a)};`, (seen: string, s: string) => s === "0" ? Cause.Done(seen) : `${seen}${typeof s} ${JSON.stringify(s)};`)) as never)

const Caller = Actor.define("adv128ccaller", { methods: { go: { result: Schema.String } } })
const caller = Actor.implement(Caller)({
  methods: {
    go: Child.invocation(Caller.methods.go, {
      state: Schema.String, init: () => "",
      children: {
        h: Child.one(Child.request(Sent, {
          emit: Schema.String,
          on: {
            start: ({ callee, send }) => [send(callee, 1), send(callee, 0)],
            received: ({ input, emit }) => [emit(`${typeof input.value} ${JSON.stringify(input.value)}`)]
          }
        }))
      },
      on: {
        start: ({ client }) => [client(Sent)(9)],
        yielded: { h: ({ state, input }) => ({ state: `${state}y:${input.value};` }) },
        done: { h: ({ state, input, succeed }) => [succeed(input.ok ? `${state}r:${input.result}` : `${state}failed`)] }
      }
    })
  }
})

// the hosted actor's definition: made from a string, its method takes and answers strings
const Made = Actor.define("adv128cmade", { make: Schema.String, methods: { what: { argument: Schema.String, result: Schema.String } } })
// the caller's: the same JSON, read as numbers
const Asked = Actor.define("adv128cmade", { make: Schema.NumberFromString, methods: { what: { argument: Schema.NumberFromString, result: Schema.NumberFromString } } })
// (answers 12 when it saw two strings, plus its state times 100, plus its argument)
const made = Actor.implement(Made)({ state: Schema.String, init: (s) => s,
  methods: { what: ({ state, argument, succeed }) => [succeed(String(`${typeof state}${typeof argument}`.length + Number(state) * 100 + Number(argument)))] } })
const Maker = Actor.define("adv128cmaker", { methods: { up: { result: Schema.String }, cr: { result: Schema.String } } })
const maker = Actor.implement(Maker)({
  methods: {
    up: Child.invocation(Maker.methods.up, {
      children: { w: Child.one(Asked.methods.what) },
      on: { start: ({ call }) => [call("w", 3, Actor.upsert(Asked)(4))], done: { w: ({ input, succeed }) => [succeed(input.ok ? `${typeof input.result} ${input.result}` : "failed")] } }
    }),
    cr: Child.invocation(Maker.methods.cr, {
      children: { c: Child.one(Actor.create(Asked)), w: Child.one(Asked.methods.what) },
      on: {
        start: ({ call }) => [call("c", 5)],
        done: {
          c: ({ input, call, succeed }) => input.ok ? [call("w", 3, input.result)] : [succeed("create failed")],
          w: ({ input, succeed }) => [succeed(input.ok ? `${typeof input.result} ${input.result}` : "failed")]
        }
      }
    })
  }
})

const env = Layer.mergeAll(
  ShemProvider.host(caller).pipe(Layer.provide(ShemProvider.remote({ functions: [Sent] })), Layer.provide(ShemProvider.publish(Heard)), Layer.provide(heard)),
  ShemProvider.host(maker).pipe(Layer.provide(ShemProvider.remote({ actors: [Asked] })), Layer.provideMerge(ShemProvider.host(made))),
  ShemProvider.remote({ actors: [Asked] }).pipe(Layer.provideMerge(ShemProvider.host(made)))
).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore), Layer.provide(Logger.layer([])))

const program = Effect.gen(function* () {
  yield* check("ADV128C-1 an actor's child calling a function through a twin definition: the callee hears its argument and each element as its own strings, the caller its yields as its numbers",
    Effect.flatMap(Effect.flatMap(Actor.client(Caller)(), (c) => c.go()), (s) => expect("go", s, `y:number 9;r:string "9";string "1";`)))
  yield* check("ADV128C-2 an actor's child upserting and calling an actor through a twin definition",
    Effect.flatMap(Effect.flatMap(Actor.client(Maker)(), (c) => c.up()), (s) => expect("up", s, "number 415")))
  yield* check("ADV128C-3 an actor's child creating and calling an actor through a twin definition",
    Effect.flatMap(Effect.flatMap(Actor.client(Maker)(), (c) => c.cr()), (s) => expect("cr", s, "number 515")))
  yield* check("ADV128C-4 Effect code creating and calling an actor through a twin definition",
    Effect.flatMap(Effect.flatMap(Actor.create(Asked)(6), (c) => c.what(2)), (n) => expect("what", n, 614)))
})

Effect.runPromise(program.pipe(Effect.provide(env))).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
