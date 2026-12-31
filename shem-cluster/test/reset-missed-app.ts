/**
 * Ticket 456's application, shared by its child runner (`reset-missed-child.ts`) and its test (`reset-missed.ts`): a
 * function that, on the child (`RM_CHILD=1`), logs the call it took (`rm456 took <k>`) and never ends, so the call's
 * `Run` stays read there and unprocessed, and anywhere else answers `parent <k>`; and an actor whose method calls it
 * and answers what it answered.
 */
import { Effect, Exit, Schema } from "effect"
import { Actor, Call, Fn, Method } from "shem"

export const Hold = Fn.define("rm456hold", { argument: { k: Schema.String }, result: Schema.String })
export const hold = Fn.implement(Hold)(({ k }) => process.env.RM_CHILD === "1"
  ? Effect.andThen(Effect.sync(() => { console.log(`rm456 took ${k}`) }), Effect.never)
  : Effect.succeed(`parent ${k}`))
/** `go({ k })`: `rm456hold({ k })`; answers its result. */
export const Caller = Actor.define("rm456caller", { make: { k: Schema.String }, methods: { go: { argument: { k: Schema.String }, result: Schema.String } } })
export const caller = Actor.implement(Caller)({
  methods: {
    go: Method.implement(Caller.methods.go)({
      calls: { f: Call.one(Hold) },
      on: {
        start: ({ argument, request }) => [request.f({ k: argument.k })],
        response: { f: ({ response, succeed, interrupt, caller }) => [Exit.isSuccess(response) ? succeed(response.value) : interrupt(caller)] }
      }
    })
  }
})
