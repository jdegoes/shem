// Adversarial compile-time checks, pass 79: type-safety holes an adversarial read found (decision 262: refused when
// built, the types' part a documented limit, so the lines are kept as examples; adversarial79.ts checks the refusal).
// Type-only: every check is inside a function never called. Each `@ts-expect-error` names a wrong program that
// compiles today; it must be used once the hole is closed.
import { Schema } from "effect"
import { Actor, Fn, Call, Method } from "../src/shem/index.js"

// 1. Decision 261 refused a mode's `on.received` because no element reaches a mode: its `Received` carries `never`
//    (`ElementOf`) and `messageSchema` reads it as `Schema.Never`. The same holds, by signature, for an invocation
//    of a method with no `receives` (nothing can be sent to it: `send` takes `never`, and the host decodes through
//    `Schema.Never`) and for a request whose callee yields nothing; and a `yielded` handler for a child that emits
//    nothing (no `emit` Schema, a function that yields nothing) never runs either. Each is offered, with an input
//    typed `never`, and nothing refuses it when built.
const Svc79 = Actor.define("svc79", { methods: { ping: { result: Schema.Number }, quiet: { result: Schema.Number } } })
const Price79 = Fn.define("price79", { argument: { item: Schema.String }, result: Schema.Number })
export const invocationReceivedNever79 = (log: Array<string>) =>
  Method.implement(Svc79.methods.quiet)({
    on: {
      // (refused when built, decision 262) `quiet` receives nothing: no element ever reaches its invocation, so this never runs
      received: () => { log.push("received"); return [] }
    }
  })
export const requestReceivedNever79 = (log: Array<string>) =>
  Call.handled(Price79, {
    on: {
      // (refused when built, decision 262) `price79` yields nothing: no element ever reaches the request, so this never runs
      received: () => { log.push("received"); return [] }
    }
  })
export const yieldedNever79 = (log: Array<string>) =>
  Actor.implement(Svc79)({
    calls: { p: Call.one(Price79), r: Call.one(Call.handled(Price79, {})) },
    methods: { ping: ({ succeed }) => [succeed(1)], quiet: ({ succeed }) => [succeed(1)] },
    on: {
      emitted: {
        // (refused when built, decision 262) `price79` yields nothing, so its inline request never emits: this never runs
        p: () => { log.push("p"); return [] },
        // (refused when built, decision 262) a request node without an `emit` Schema never emits: this never runs
        r: () => { log.push("r"); return [] }
      }
    }
  })
