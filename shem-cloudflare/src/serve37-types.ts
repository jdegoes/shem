// Adversarial compile-time checks, pass 37 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 219). Each `@ts-expect-error` names a
// wrong program that compiles.
import { Schema } from "effect"
import { Actor, Child } from "shem"
import { serve } from "./shem-cloudflare.js"

const Other37 = Actor.define("other37cf", { methods: { ask: { argument: Schema.Number, result: Schema.String } } })
const Front37 = Actor.define("front37cf", { methods: { wait: { argument: Schema.Number, result: Schema.String } } })
/** `wait` handled by an invocation child that calls other37cf's `ask`. */
const waitByAsk = Child.invocation(Front37.methods.wait, { children: { a: Child.many(Other37.methods.ask) }, on: {
  start: ({ state, call }) => [call("a", state, Actor.upsert(Other37)())],
  done: { a: ({ input, succeed }) => input.ok ? [succeed(input.result)] : [] } } })

// CF-37. `Actor.Implementation<D, ST, S>` leaves `MI` at `unknown`, erasing the methods' invocation
//        children from the requests `serve` reads (`ActorTypesCalled`): front37cf calls other37cf, which
//        this Worker does not serve, yet `serve` accepts it.
export const annotatedCalls = () => {
  // (decision 219: the annotation itself is refused, as it would erase what wait's invocation child calls)
  // @ts-expect-error the annotation leaves out what the methods' invocation children call (other37cf)
  const front: Actor.Implementation<typeof Front37, undefined, {}> = Actor.implement(Front37)({ methods: { wait: waitByAsk } })
  return serve({ actors: [front] })
}
// (already refused, for contrast: unannotated)
export const unannotatedCalls = () => {
  const front = Actor.implement(Front37)({ methods: { wait: waitByAsk } })
  // @ts-expect-error (already refused) front37cf calls other37cf, which is not served here
  return serve({ actors: [front] })
}
