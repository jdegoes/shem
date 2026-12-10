// Adversarial compile-time checks, pass 76: type-safety holes an adversarial read found (decision 259).
// Type-only: every check is inside a function never called. A line marked "rejects a correct program" must
// compile once the hole is closed; each `@ts-expect-error` must be used once it is.
import { Schema } from "effect"
import { Actor, Fn, Call, Method, Mode } from "../src/shem/index.js"

// 1. A `stopping` turn of a request or mode node is offered `emit`, `succeed` and `fail` (`StoppingHandler` omits only
//    `call`, `enter`, `interrupt` and `request`), but the engine drops them there silently: `remove` runs only the
//    `End`s of an invocation (its own, or one it serves) and never `structural`, so an `Emit` (a yield to the parent)
//    never reaches `yielded`, and `outputs` skips both (`else if (op.stop) continue`) with no defect. The parent is
//    often alive: it interrupted the request, called its `one` slot again, entered another mode, or the node's
//    linked child ended (then the parent hears `done` interrupted, not the node's result).
const Watch76 = Fn.define("watch76", { argument: { q: Schema.String }, result: Schema.Number, yields: Schema.String })
const Host76 = Actor.define("host76", { methods: { go: { argument: { q: Schema.String }, result: Schema.Number } } })
export const stoppingEmitDropped76 = () =>
  Actor.implement(Host76)({
    methods: {
      go: Method.implement(Host76.methods.go)({
        calls: { w: Call.one(Call.handled(Watch76, {
            emit: Schema.String,
            on: {
              stop: (ctx) => [
                // @ts-expect-error a request's stopping turn cannot yield to its parent: the element is dropped
                ctx.emit("last words")
              ]
            }
          })) },
  modes: {
            idle: Schema.Null,
            busy: Mode.make({
              result: Schema.Number,
              emit: Schema.String,
              on: {
                stop: (ctx) => [
                  // @ts-expect-error a mode's stopping turn cannot yield to its parent: the element is dropped
                  ctx.emit("bye"),
                  // (it may end itself with a result: its parent hears it in `done`, decision 259)
                  ctx.succeed(3)
                ]
              }
            })
          },
        on: { start: ({ request, argument: state }) => [request.w(state)] }
      })
    }
  })
