/**
 * Ticket 126's actor and functions on Golem (decision 714), as code/shem/test/same-key-app.ts has them: the same
 * idempotency key is one call per (actor, method, key) within the receipt retention. scripts/same-key.mjs calls them.
 *
 * - `samekey`: `next` one more, answered; `add` `by` more (another method); `watch` open until `release`, emitting 0 as
 *   it opens; `release` ends every open watch, each answered how many there were, and answers that number (a second
 *   run of a watch counts 2); `get` the count.
 * - `keyednext`, a function: `next` of `id` with `Idempotency.withIdempotencyKey(key)` (a key given by Effect code in
 *   a worker).
 * - `samekeypair`, a function: `next` twice under its own invocation's key (passed on, not given): two calls.
 * - `echo`: its text, answered (an end as large as its argument, for the table's `endBytes`).
 * - `osamekey`, `samekey` again under another name, hosted by the other component (other/src/main.ts), whose table
 *   keeps 2 calls and ends of at most 256 bytes: the window, "ran" and the watermark (scripts/same-key.mjs's GSK4,
 *   GSK9, GSK10).
 */
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, Idempotency, Method, ShemProvider } from "shem"

/** The same-key actor under `name`: its definition and its implementation. */
function sameKeyActor<N extends string>(name: N) {
  const D = Actor.define(name, {
    make: { id: Schema.String },
    methods: {
      next: { result: Schema.Number },
      add: { argument: { by: Schema.Number }, result: Schema.Number },
      watch: { emits: Schema.Number, result: Schema.Number },
      release: { result: Schema.Number },
      get: { result: Schema.Number },
      echo: { argument: { text: Schema.String }, result: Schema.String }
    }
  })
  const impl = Actor.implement(D)({
    state: Schema.Number,
    on: { start: () => ({ state: 0 }) },
    methods: {
      next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
      add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
      watch: Method.implement(D.methods.watch)({ on: { start: ({ emit }) => [emit(0)] } }),
      release: ({ serving, succeedFor, succeed }) => { const open = Object.values(serving.watch); return [...open.map((h) => succeedFor(h, open.length)), succeed(open.length)] },
      get: ({ state, succeed }) => [succeed(state)],
      echo: ({ argument, succeed }) => [succeed(argument.text)]
    }
  })
  return [D, impl] as const
}
export const [SameKey, sameKey] = sameKeyActor("samekey")
export const [OSameKey, oSameKey] = sameKeyActor("osamekey")
export const KeyedNext = Fn.define("keyednext", { argument: { id: Schema.String, key: Schema.String }, result: Schema.Number })
// (a function reaches an actor through `ShemProvider.remote`, as every function of this module's does: src/app.ts)
export const keyedNext = Fn.implement(KeyedNext)(({ id, key }) => Idempotency.withIdempotencyKey(Actor.client(SameKey)({ id }).next(), key))
  .pipe(Layer.provide(ShemProvider.remote({ actors: [SameKey] })))
export const Pair = Fn.define("samekeypair", { argument: { id: Schema.String }, result: Schema.Array(Schema.Number) })
export const pair = Fn.implement(Pair)(({ id }) => Effect.gen(function* () {
  const c = Actor.client(SameKey)({ id })
  return [yield* c.next(), yield* c.next()]
})).pipe(Layer.provide(ShemProvider.remote({ actors: [SameKey] })))
