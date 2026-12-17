// An application module for the `shem` command (test/cli.ts runs it): actors with a constructor and a singleton,
// methods that answer, fail, return nothing, stream and receive, and functions that answer, fail and stream.
// `$SHEM_CLI_SECRET`: requests over `--url` are signed with it (`Cli.app`'s `headers`, read at each request).
import { Cause, Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Http, Idempotency, ShemProvider, Method } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

export const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number }, result: Schema.Number },
    fail: { error: Schema.Literal("nope") },
    reset: {},
    feed: { receives: Schema.Number, result: Schema.Number }
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    fail: ({ fail }) => [fail("nope")],
    reset: ({ succeed }) => ({ state: 0, do: [succeed()] }),
    feed: Method.implement(Counter.methods.feed)({
      state: Schema.Number, on: { start: () => ({ state: 0 }), received: ({ state, element, succeed }) => element === 0 ? [succeed(state)] : { state: state + element } }
    })
  },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
export const Ticker = Actor.define("ticker", {
  methods: {
    // (an example for `shem describe`, which would otherwise generate {"to":0}: no elements)
    count: { argument: Schema.Struct({ to: Schema.Number }).annotate({ examples: [{ to: 2 }] }), emits: Schema.Number, result: Schema.String },
    stopAt: { argument: { to: Schema.Number }, emits: Schema.Number, error: Schema.Literal("stopped") }
  }
})
const ticker = Actor.implement(Ticker)({
  methods: {
    count: Method.implement(Ticker.methods.count)({
      on: { start: ({ argument: state, emit, succeed }) => [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), succeed("done")] }
    }),
    stopAt: Method.implement(Ticker.methods.stopAt)({
      on: { start: ({ argument: state, emit, fail }) => [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), fail("stopped")] }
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

export const Double = Fn.define("double", { argument: Schema.Number, result: Schema.Number })
const double = Fn.implement(Double)((x) => Effect.succeed(x * 2))
/** Its own idempotency key: the caller's, or a fresh one. */
export const Whose = Fn.define("whose", { result: Schema.String })
const whose = Fn.implement(Whose)(() => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => k ?? "none"))

// (its implementations without a provider, which test/cli-app-without-provider.ts runs on the one a command chooses)
export const implementations = Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(ticker), greet, boom, countdown, double, whose)
export const env = implementations.pipe(Layer.provideMerge(ShemProvider.memory))
// (signed with `$SHEM_CLI_SECRET` when it is set, read at each request)
export default Cli.app([Counter, Ticker, Greet, Boom, Countdown, Double, Whose], env, {
  headers: (body) => {
    const secret = process.env.SHEM_CLI_SECRET
    return secret === undefined ? Promise.resolve({}) : Http.signHmacSha256({ header: "x-signature", secret, prefix: "sha256=" })(body)
  }
})

// @ts-expect-error a listed actor type the Layer does not host: Cli.app requires it, as Http.handler does
export const missing = Cli.app([Counter, Ticker], ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory)))
// @ts-expect-error a listed function the Layer does not implement: Cli.app requires it, as Http.handler does
export const missingFn = Cli.app([Counter, Greet], ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory)))
// correct: an application of functions only
export const functionsOnly = Cli.app([Greet, Boom], Layer.mergeAll(greet, boom).pipe(Layer.provideMerge(ShemProvider.memory)))
// (type-only: Cli.app refuses it at run time too, test/cli.ts)
export const unknownOption = () =>
  // @ts-expect-error an option Cli.app does not read
  Cli.app([Greet], greet.pipe(Layer.provideMerge(ShemProvider.memory)), { header: {} })
