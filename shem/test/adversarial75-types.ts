// Adversarial compile-time checks, pass 75: type-safety holes an adversarial read found (decision 258).
// Type-only: every check is inside a function never called. A line marked "rejects a correct program" must
// compile once the hole is closed; each `@ts-expect-error` must be used once it is.
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

// 1. A linked child at an actor's root: when it ends (a function request answers), the engine removes it and ends
//    its parent, but `end` returns at the root (`path.length === 0`), so the actor lives on without the child.
//    Every later handler is typed as seeing the linked child's handle (`Children`: a required `one` has no
//    `undefined`), so reading it compiles and crashes the turn (the invocation ends interrupted).
const Echo75 = Fn.define("echo75", { argument: Schema.Number, result: Schema.Number })
const Root75 = Actor.define("root75", { methods: { id: { result: Schema.String } } })
export const rootLinkedGone75 = () =>
  Actor.implement(Root75)({
    children: { e: Child.linked(Echo75) },
    startWith: { e: () => 1 },
    methods: {
      id: ({ children, succeed }) => [
        // @ts-expect-error the root's linked request has answered and been removed: its handle may be gone
        succeed(children.e.id)
      ]
    }
  })

// 2. A `stopping` turn "may send but not call" (engine: any output but End, Emit or Send there is a defect,
//    "<tag> while stopping", and dropped), yet `StoppingHandler` gives the whole `Ops` and a routing `request`:
//    `call`, `enter`, `interrupt` and a request's `.trigger()` compile and are dropped with a logged defect.
const Note75 = Fn.define("note75", { argument: { s: Schema.String } })
const Holder75 = Actor.define("holder75", { methods: { hold: { result: Schema.Number } } })
export const stoppingCalls75 = () =>
  Actor.implement(Holder75)({
    methods: {
      hold: Child.callee(Holder75.methods.hold, {
        children: { n: Child.one(Note75), m: Child.modes({ idle: Schema.Null, noting: Note75 }) },
        on: {
          stopping: (ctx) => [
            // @ts-expect-error a stopping turn may not call: the request is a defect, dropped
            ctx.call("n", { s: "bye" }),
            // @ts-expect-error a stopping turn may not enter a mode: a defect, dropped
            ctx.enter("m", "noting", { s: "bye" }),
            // @ts-expect-error a stopping turn may not interrupt: a defect, dropped
            ctx.interrupt(ctx.caller),
            // @ts-expect-error a stopping turn may not make a request, triggered or not: a defect, dropped
            ctx.request(Note75)({ s: "bye" }).trigger(),
            // (it may end its invocation, and send)
            ctx.succeed(1)
          ]
        }
      })
    }
  })
