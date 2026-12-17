// An application module without its provider (ticket 57), for `shem --provider cloudflare-local`
// (test/cli-local.mjs): an actor with a constructor and a singleton that streams, functions that answer, fail and
// stream, and a job whose method waits on a slow function (to evict mid-call: `shem restart <actor> <key>`, ticket
// 72); the same calls run on memory for comparison. Node loads it (type-stripped); the launcher bundles it as a
// Worker.
import { Cause, Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Method, ShemProvider } from "shem"
import * as Cli from "shem/cli"

export const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number }, result: Schema.Number },
    fail: { error: Schema.Literal("nope") }
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    fail: ({ fail }) => [fail("nope")]
  },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
export const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
const ticker = Actor.implement(Ticker)({
  methods: {
    count: Method.implement(Ticker.methods.count)({
      on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] }
    })
  }
})
export const Greet = Fn.define("greet", { argument: { name: Schema.String }, result: Schema.String })
const greet = Fn.implement(Greet)(({ name }) => Effect.succeed(`Hello, ${name}!`))
export const Boom = Fn.define("boom", { error: Schema.Literal("boom"), result: Schema.String })
const boom = Fn.implement(Boom)(() => Effect.fail("boom" as const))
export const Countdown = Fn.define("countdown", { argument: { from: Schema.Number }, emits: Schema.Number, result: Schema.String })
const countdown = Fn.implement(Countdown)(({ from }) => Ch.fromTransform(() => Effect.sync(() => {
  let n = from + 1
  return Effect.suspend(() => --n > 0 ? Effect.succeed(n) : Cause.done("liftoff"))
})) as never)

export const Slow = Fn.define("slow", { argument: { millis: Schema.Number }, result: Schema.String })
const slow = Fn.implement(Slow)(({ millis }) => Effect.as(Effect.sleep(millis), "worked"))
export const Job = Actor.define("job", { make: { n: Schema.String }, methods: { run: { argument: { millis: Schema.Number }, result: Schema.String } } })
const job = Actor.implement(Job)({
  methods: {
    run: Method.implement(Job.methods.run)({ calls: { f: Call.one(Slow) }, on: {
      start: ({ argument, request }) => [request.f(argument)],
      response: { f: ({ response, succeed }) => [succeed(response._tag === "Success" ? response.value : "failed")] } } })
  }
})

export const implementations = Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(ticker), ShemProvider.host(job).pipe(Layer.provideMerge(slow)), greet, boom, countdown)
export default Cli.app([Counter, Ticker, Job, Greet, Boom, Countdown, Slow], implementations)

// (shem deploy cloudflare, test/cli-deploy.mjs: the same application with one more actor type; a redeploy adds it, and
// the config's one migration does not change)
export const Tally = Actor.define("tally", { methods: { bump: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({ state: Schema.Number, methods: { bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }, on: { start: () => ({ state: 0 }) } })
export const more = Cli.app([Counter, Ticker, Job, Greet, Boom, Countdown, Slow, Tally], Layer.merge(implementations, ShemProvider.host(tally)))
