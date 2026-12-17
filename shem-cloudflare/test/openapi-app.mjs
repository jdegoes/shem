// Ticket 61's application (test/ticket61-openapi.mjs): an actor with methods that answer and fail, a streaming
// singleton, and functions that answer, fail and stream; hosted by the Worker that test builds, and on memory in the
// test's own process, so the two answers to each request of the OpenAPI document can be compared.
import { Cause, Effect, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Method } from "shem"

export const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: { next: { result: Schema.Number }, add: { argument: { by: Schema.Number }, result: Schema.Number }, fail: { error: Schema.Literal("nope") } }
})
export const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    fail: ({ fail }) => [fail("nope")]
  },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
export const Ticker = Actor.define("ticker", {
  methods: { count: { argument: Schema.Struct({ to: Schema.Number }).annotate({ examples: [{ to: 2 }] }), emits: Schema.Number, result: Schema.String } }
})
export const ticker = Actor.implement(Ticker)({
  methods: {
    count: Method.implement(Ticker.methods.count)({
      on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] }
    })
  }
})
export const Greet = Fn.define("greet", { argument: { name: Schema.String }, result: Schema.String })
export const greet = Fn.implement(Greet)(({ name }) => Effect.succeed(`Hello, ${name}!`))
export const Boom = Fn.define("boom", { error: Schema.Literal("boom"), result: Schema.String })
export const boom = Fn.implement(Boom)(() => Effect.fail("boom"))
export const Countdown = Fn.define("countdown", { argument: Schema.Struct({ from: Schema.Number }).annotate({ examples: [{ from: 2 }] }), emits: Schema.Number, result: Schema.String })
export const countdown = Fn.implement(Countdown)(({ from }) => Ch.fromTransform(() => Effect.sync(() => {
  let n = from + 1
  return Effect.suspend(() => --n > 0 ? Effect.succeed(n) : Cause.done("liftoff"))
})))
export const definitions = [Counter, Ticker, Greet, Boom, Countdown]
