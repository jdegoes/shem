/**
 * Ticket 27's application, shared by its runner processes (`ticket27-runner.ts`) and its test (`ticket27.ts`): a
 * streaming function whose elements differ between runs (each run names its runner and a fresh id, as an LLM's stream
 * differs each time), and an actor whose method streams by forwarding that function's elements.
 */
import { randomUUID } from "node:crypto"
import { Exit, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Method } from "shem"

/** How many elements a run gives, and how far apart (ms). */
export const COUNT = 6
export const GAP = 600
/** `<runner>:<run>:<i>` for i = 1..COUNT, then `<runner>:<run>` as its result. */
export const Stream = Fn.define("t27stream", { argument: { call: Schema.String }, emits: Schema.String, result: Schema.String })
export const stream = Fn.implement(Stream)(() => Ch.suspend(() => {
  const run = `${process.env.T27_NAME ?? "r0"}:${randomUUID().slice(0, 8)}`
  return Ch.fromAsyncIterable((async function* () {
    for (let i = 1; i <= COUNT; i++) { await new Promise((r) => setTimeout(r, GAP)); yield `${run}:${i}` }
    return run
  })(), (e) => e)
}) as never)
export const Fwd = Actor.define("t27fwd", { make: { k: Schema.String }, methods: { relay: { argument: { call: Schema.String }, emits: Schema.String, result: Schema.String } } })
export const fwd = Actor.implement(Fwd)({
  methods: {
    relay: Method.implement(Fwd.methods.relay)({
      calls: { s: Call.one(Stream) },
      on: {
        start: ({ argument, request }) => [request.s(argument)],
        emitted: { s: ({ element, emit }) => [emit(element)] },
        response: { s: ({ response, succeed, interrupt, caller }) => [Exit.isSuccess(response) ? succeed(response.value) : interrupt(caller)] }
      }
    })
  }
})
