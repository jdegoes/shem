// Adversarial compile-time checks, pass 20 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 202). A plain line marked
// "rejected" is a correct program the types once refused.
import { Schema } from "effect"
import { Actor, Child } from "shem"
import { serve } from "./shem-cloudflare.js"

const A = Actor.define("a20cf", { methods: { go: { result: Schema.Number } } })
const B = Actor.define("b20cf", { methods: { go: { result: Schema.Number } } })
const X = Actor.define("x20cf", { methods: { go: { result: Schema.Number } } })
const a = Actor.implement(A)({ methods: { go: ({ succeed }) => [succeed(1)] } })
const b = Actor.implement(B)({ children: { c: Child.many(Actor.create(A)) }, methods: { go: ({ call, succeed }) => [call("c"), succeed(1)] } })
const x = Actor.implement(X)({ methods: { go: ({ succeed }) => [succeed(1)] } })

// CF-20. `Sure` reads a tuple's fixed elements from its head only, so the fixed
//        elements after a spread (`[...xs, a, b]`) do not count as served: b
//        creates a20cf, which the list surely serves.
export const tailServed = (xs: ReadonlyArray<typeof x>) => {
  // rejected: a20cf is served (a fixed element of the tuple)
  return serve({ actors: [...xs, a, b] })
}
// (control: the same list with the spread last is accepted)
export const headServed = (xs: ReadonlyArray<typeof x>) => serve({ actors: [a, b, ...xs] })
