/**
 * Adversarial checks, pass 128 (run time, under decision 297): decision 320's twin definitions (two definitions of
 * one name that agree on JSON, each side reading values through its own Schemas) where the caller is an actor or a
 * receipt, which `properties/twin-definitions.ts` (Effect code calling through `remote`) does not reach: an actor's
 * child calling a function through a twin (its argument, emitted and received elements), an actor's child getting-or-creating,
 * creating and calling an actor through a twin, and a streaming method submitted through a twin and attached by its
 * receipt. Each value must reach the callee as a value of its own Schema and come back as one of the caller's, on
 * memory and on a persistent provider. All passed when written (pass 128 found nothing here); kept as regressions.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Cause, Effect, Layer, Logger, Schema, Exit } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Invocation, ShemProvider, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })
const platforms: ReadonlyArray<readonly [string, Layer.Layer<ShemProvider.ShemProvider>]> = [
  ["memory", ShemProvider.memory], ["persistent", ShemProvider.persistent.pipe(Layer.provide(ShemProvider.memoryStore))]]
const expect = (where: string, got: unknown, want: unknown) => { if (got !== want) throw new Error(`${where}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }

// the registered function's definition: a string argument, string elements both ways
const Heard = Fn.define("adv128heard", { argument: Schema.String, receives: Schema.String, emits: Schema.String, result: Schema.String })
// the caller's: the same JSON, read as numbers
const Sent = Fn.define("adv128heard", { argument: Schema.NumberFromString, receives: Schema.NumberFromString, emits: Schema.NumberFromString, result: Schema.String })
const heard = Fn.implement(Heard)((a) => Ch.concatWith(Ch.fromIterable([a]), () =>
  Fn.fold(`${typeof a} ${JSON.stringify(a)};`, (seen: string, s: string) => s === "0" ? Cause.Done(seen) : `${seen}${typeof s} ${JSON.stringify(s)};`)) as never)
const Caller = Actor.define("adv128caller", { methods: { go: { result: Schema.String } } })
const caller = Actor.implement(Caller)({
  methods: {
    go: Method.implement(Caller.methods.go)({
      state: Schema.String, calls: {
        h: Call.one(Call.handled(Sent, {
          emit: Schema.String,
          on: {
            start: ({ callee, send }) => [send(callee, 1), send(callee, 0)],
            received: ({ element, emit }) => [emit(`${typeof element} ${JSON.stringify(element)}`)]
          }
        }))
      },
      on: {
        start: ({ request }) => ({ state: "", do: [request.h(9)] }),
        emitted: { h: ({ state, element }) => ({ state: `${state}y:${element};` }) },
        response: { h: ({ state, response, succeed }) => [succeed(Exit.isSuccess(response) ? `${state}r:${response.value}` : `${state}failed`)] }
      }
    })
  }
})

await check("ADV128-1 an actor's child calling a function through a twin definition: the callee hears its argument and each element as its own strings, the caller its emitted elements as its numbers", async () => {
  for (const [where, platform] of platforms) expect(where, await Effect.runPromise(Actor.client(Caller)().go().pipe(
    Effect.timeout("5 seconds"), Effect.provide(ShemProvider.host(caller).pipe(Layer.provide(ShemProvider.remote({ functions: [Sent] })),
      Layer.provide(ShemProvider.register(Heard)), Layer.provide(heard), Layer.provideMerge(platform), Layer.provide(Logger.layer([])))))),
  `y:number 9;r:string "9";string "1";`)
})

// the hosted actor's definition: made from a string, its method takes and answers strings
const Made = Actor.define("adv128made", { make: Schema.String, methods: { what: { argument: Schema.String, result: Schema.String } } })
// the caller's: the same JSON, read as numbers
const Asked = Actor.define("adv128made", { make: Schema.NumberFromString, methods: { what: { argument: Schema.NumberFromString, result: Schema.NumberFromString } } })
// (answers 12 when it saw two strings, plus its state times 100, plus its argument)
const made = Actor.implement(Made)({ state: Schema.String, methods: { what: ({ state, argument, succeed }) => [succeed(String(`${typeof state}${typeof argument}`.length + Number(state) * 100 + Number(argument)))] },
  on: { start: ({ argument: s }) => ({ state: s }) } })
const Maker = Actor.define("adv128maker", { methods: { up: { result: Schema.String }, cr: { result: Schema.String } } })
const maker = Actor.implement(Maker)({
  methods: {
    up: Method.implement(Maker.methods.up)({
      calls: { w: Call.one(Asked.methods.what) },
      on: { start: ({ request }) => [request.w(3, Actor.idFor(Asked)(4))], response: { w: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? `${typeof response.value} ${response.value}` : "failed")] } }
    }),
    cr: Method.implement(Maker.methods.cr)({
      calls: { c: Call.one(Actor.create(Asked)), w: Call.one(Asked.methods.what) },
      on: {
        start: ({ request }) => [request.c(5)],
        response: {
          c: ({ response, request, succeed }) => Exit.isSuccess(response) ? [request.w(3, response.value)] : [succeed("create failed")],
          w: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? `${typeof response.value} ${response.value}` : "failed")]
        }
      }
    })
  }
})
const runMaker = (platform: Layer.Layer<ShemProvider.ShemProvider>, m: "up" | "cr") => Effect.runPromise(Effect.suspend(() => { const c = Actor.client(Maker)(); return m === "up" ? c.up() : c.cr() }).pipe(
  Effect.timeout("5 seconds"), Effect.provide(ShemProvider.host(maker).pipe(Layer.provide(ShemProvider.remote({ actors: [Asked] })),
    Layer.provideMerge(ShemProvider.host(made)), Layer.provideMerge(platform), Layer.provide(Logger.layer([]))))))

await check("ADV128-2 an actor's child getting-or-creating and calling an actor through a twin definition", async () => {
  for (const [where, platform] of platforms) expect(where, await runMaker(platform, "up"), "number 415")
})
await check("ADV128-3 an actor's child creating and calling an actor through a twin definition", async () => {
  for (const [where, platform] of platforms) expect(where, await runMaker(platform, "cr"), "number 515")
})

// a streaming method through twins, submitted and attached by its receipt
const Tw = Actor.define("adv128tw", { methods: { go: { argument: Schema.String, emits: Schema.String, result: Schema.String } } })
const TwK = Actor.define("adv128tw", { methods: { go: { argument: Schema.NumberFromString, emits: Schema.NumberFromString, result: Schema.NumberFromString } } })
const tw = Actor.implement(Tw)({
  methods: { go: Method.implement(Tw.methods.go)({ on: { start: ({ argument: state, emit, succeed }) => [emit(`${typeof state === "string" ? 1 : 0}${state}`), succeed(`${state}9`)] } }) }
})
await check("ADV128-4 a streaming method submitted through a twin definition and attached by its receipt: the callee reads the caller's argument as its string, the caller its emitted elements and result as its numbers", async () => {
  for (const [where, platform] of platforms) expect(where, await Effect.runPromise(Effect.gen(function* () {
    const receipt = yield* Actor.client(TwK)().go.submit(4)
    const els: Array<unknown> = []
    const r = yield* Ch.runForEach(yield* Invocation.attach(TwK)(receipt), (e) => Effect.sync(() => { els.push(e) }))
    return JSON.stringify([els, r])
  }).pipe(Effect.timeout("5 seconds"), Effect.provide(ShemProvider.remote({ actors: [TwK] }).pipe(
    Layer.provideMerge(ShemProvider.host(tw)), Layer.provideMerge(platform), Layer.provide(Logger.layer([])))))), "[[14],49]")
})

if (failed) process.exitCode = 1
