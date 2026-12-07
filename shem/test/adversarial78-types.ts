// Adversarial compile-time checks, pass 78: type-safety holes an adversarial read found (decision 261).
// Type-only: every check is inside a function never called. Each `@ts-expect-error` names a wrong program that
// compiles today; it must be used once the hole is closed.
import { Schema } from "effect"
import { Actor, Child } from "../src/shem/index.js"

// 1. Decision 260 took `stopping` and `received` out of an actor's own `on` table by omitting them, so only a fresh
//    object literal is refused (excess-property checking). A table held in a variable, or typed as the exported
//    `Handlers`, keeps them: they compile, are never run, and nothing refuses them when the actor is built (unlike
//    `on.served` for a one-turn method, which `Actor.implement` refuses).
const Svc78 = Actor.define("svc78", { methods: { ping: { result: Schema.Number } } })
export const rootStoppingHeld78 = (log: Array<string>) => {
  const on = { start: () => { log.push("started"); return [] }, stopping: () => { log.push("stopped"); return [] } }
  return Actor.implement(Svc78)({
    methods: { ping: ({ succeed }) => [succeed(1)] },
    // @ts-expect-error the actor itself is never removed: its stopping handler never runs
    on
  })
}
export const rootReceivedHeld78 = (log: Array<string>) => {
  const on = { start: () => [], received: () => { log.push("received"); return [] } }
  return Actor.implement(Svc78)({
    methods: { ping: ({ succeed }) => [succeed(1)] },
    // @ts-expect-error the actor itself has no invocation of its own: nothing is ever received there
    on
  })
}

// 2. A mode has no invocation of its own (it is entered, with no handle), so no element ever arrives on it: its
//    `Received` signal carries `never` (`ElementOf`), and `messageSchema` reads it as `Schema.Never`. Yet
//    `Child.mode` offers `on.received`, a handler that never runs, as the actor's did before decision 260.
export const modeReceived78 = (log: Array<string>) =>
  Child.mode({
    result: Schema.Number,
    on: {
      start: () => [],
      // @ts-expect-error a mode is never sent an element: its received handler never runs
      received: () => { log.push("received"); return [] }
    }
  })
