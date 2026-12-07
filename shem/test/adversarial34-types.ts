// Adversarial compile-time checks, pass 34: type-safety holes an adversarial
// read found (decision 216). Each `@ts-expect-error` names a wrong program that compiles.
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Child, Timer } from "../src/shem/index.js"

// 1. `on.served` is a mapped type over the actor's methods
//    (`keyof C["serving"]`, implement.ts `ActorHandlers`). An actor with no
//    methods (a ticker that only waits on timers) has an empty key set, so
//    the table is `{}`, which TypeScript does not check for excess keys: a
//    `served` handler for a method that does not exist compiles (and is
//    refused only when the implementation is built). With one method, the
//    same key is refused. This is pass 33's `done`/`yielded` hole in the
//    third handler table.
const Quiet34 = Actor.define("quiet34", { methods: {} })
export const servedNoMethods = () => Actor.implement(Quiet34)({
  children: { t: Child.one(Timer.Sleep) },
  on: { served: {
    // @ts-expect-error `tick` is no method: the handler would never run
    tick: () => [] } },
  methods: {}
})
// (already refused, for contrast: one method makes the key set non-empty)
const One34 = Actor.define("one34", { methods: { go: {} } })
export const servedWithMethod = () => Actor.implement(One34)({
  on: { served: {
    // @ts-expect-error (already refused) `tick` is no method
    tick: () => [] } },
  methods: { go: () => [] }
})
