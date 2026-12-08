// Adversarial compile-time checks, pass 106 (type-only; never run). Each expected error names a wrong program that
// compiles while its hole is open.
// (children typed as a union of records request nothing: `Actor.implement` returns them as `NoInfer<S>`, and
// `ChildDefs` (shem's internal/requirements.ts) does not distribute over `NoInfer<A | B>`, so it reads only the keys every
// member shares. An actor whose child calls B's method, in either member, is hosted without B on this runner, though
// every runner of a cluster must host the actor types its actors call; a single record is refused.)
import { Schema } from "effect"
import { Actor, Child } from "shem"
import { host } from "./shem-cluster.js"

const B106 = Actor.define("b106cluster", { methods: { o: { result: Schema.Number }, p: { result: Schema.String } } })
const A106 = Actor.define("a106cluster", { methods: { go: { result: Schema.Number } } })
type OneOf106<F extends Parameters<typeof Child.one>[0]> = ReturnType<typeof Child.one<F>>

export const unionChildrenCalled106 = (kids: { o: OneOf106<typeof B106.methods.o> } | { p: OneOf106<typeof B106.methods.p> }) => {
  const a = Actor.implement(A106)({ children: kids, methods: { go: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error a child calls B106, which is not hosted here
  return host({ actors: [a], sqlite: "shem106.db", runner: { port: 34106 } })
}
