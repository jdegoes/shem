// Adversarial compile-time checks, pass 19 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 201). Each
// `@ts-expect-error` names a wrong program that once compiled.
import { Schema } from "effect"
import { Actor, Child } from "shem"
import { host } from "./shem-cloudflare.js"

const A = Actor.define("a19cf", { methods: { go: { result: Schema.Number } } })
const B = Actor.define("b19cf", { methods: { go: { result: Schema.Number } } })
const a = Actor.implement(A)({ methods: { go: ({ succeed }) => [succeed(1)] } })
const b = Actor.implement(B)({ children: { c: Child.many(Actor.create(A)) }, methods: { go: ({ call, succeed }) => [call("c"), succeed(1)] } })

// CF-19a. `ActorsRequired` (and `ActorTypesCalled`) take the hosted definitions from
//         every element the actors list may hold (`DefinitionsOf` over a union of
//         tuples, or an array's element type), so an actor type that may be
//         missing counts as hosted.
export const maybeServed = (withA: boolean) => {
  // @ts-expect-error b creates a19cf, which may not be hosted
  return host({ actors: withA ? [a, b] : [b] })
}
export const spreadServed = (rest: ReadonlyArray<typeof a>) => {
  // @ts-expect-error b creates a19cf, which the (possibly empty) rest may not host
  return host({ actors: [b, ...rest] })
}
// (control, not a hole: b alone is refused)
export const notServed = () => {
  // @ts-expect-error b creates a19cf, which is not hosted
  return host({ actors: [b] })
}
