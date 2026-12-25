/**
 * Ticket 126's actor (decision 714): the same idempotency key is one call per (actor, method, key) within the receipt
 * retention. `samekey`'s methods make a second run of a call visible in what it answers:
 *
 * - `next`: one more, answered (a second run answers one more again);
 * - `add`: `by` more, answered (another method, so the same key there is another call);
 * - `watch`: open until `release`; it emits 0 as it opens (so a caller that has heard it knows its call reached the
 *   actor: run, or attached to a run and told what it emitted so far);
 * - `release`: ends every open watch, each answered how many there were, and answers that number (a second run of a
 *   watch counts 2, a retry attached to the first counts nothing);
 * - `get`: the count.
 *
 * `pair`, a function, calls `next` twice under its own invocation's key (passed on, not given): two calls, each run.
 */
import { Effect, Schema } from "effect"
import { Actor, Fn, Method } from "../src/shem/index.js"

export const SameKey = Actor.define("samekey", {
  make: { id: Schema.String },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number }, result: Schema.Number },
    watch: { emits: Schema.Number, result: Schema.Number },
    release: { result: Schema.Number },
    get: { result: Schema.Number }
  }
})
export const sameKey = Actor.implement(SameKey)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    watch: Method.implement(SameKey.methods.watch)({ on: { start: ({ emit }) => [emit(0)] } }),
    release: ({ serving, succeedFor, succeed }) => { const open = Object.values(serving.watch); return [...open.map((h) => succeedFor(h, open.length)), succeed(open.length)] },
    get: ({ state, succeed }) => [succeed(state)]
  }
})
export const Pair = Fn.define("samekeypair", { argument: { id: Schema.String }, result: Schema.Array(Schema.Number) })
export const pair = Fn.implement(Pair)(({ id }) => Effect.gen(function* () {
  const c = Actor.client(SameKey)({ id })
  return [yield* c.next(), yield* c.next()]
}))
