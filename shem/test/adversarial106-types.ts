// Adversarial compile-time checks, pass 106: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject.
import { Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

const Price106 = Fn.define("price106", { argument: Schema.String, result: Schema.Number })
const Name106 = Fn.define("name106", { argument: Schema.String, result: Schema.String })
const Self106 = Actor.define("self106", { methods: { go: { result: Schema.Number } } })
type OneOf106<F extends Parameters<typeof Call.one>[0]> = ReturnType<typeof Call.one<F>>
type ManyOf106<F extends Parameters<typeof Call.many>[0]> = ReturnType<typeof Call.many<F>>

// (1: children typed as a union of records (decision 201: read member by member) request nothing: `Actor.implement`
// returns its children as `NoInfer<S>` (internal/implement.ts), TypeScript keeps `NoInfer` around an object type, and
// `ChildDefs` (internal/requirements.ts), `S extends unknown ? { [K in keyof S]: … }[keyof S] : never`, does not distribute
// over `NoInfer<A | B>`: it reads `keyof (A | B)`, the keys every member shares, here none. So `host` needs no
// `Fn.implement` for Price or Name, which either member's child calls, and the program fails when the child is
// called. A single record `{ a: Call.one(Price106) }` is refused as it should be.)
export const unionChildrenRequirements106 = (kids: { a: OneOf106<typeof Price106> } | { b: OneOf106<typeof Name106> }) => {
  const self = Actor.implement(Self106)({ calls: kids, methods: { go: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error a child calls Price106 or Name106, and no Layer implements them
  const l: Layer.Layer<Actor.AvailableOf<typeof Self106>, never, ShemProvider.ShemProvider> = ShemProvider.host(self)
  return l
}

// (2: an invocation child's children given as a conditional choice of records (`c ? { a } : { b }`, inferred as
// `Record<string, Slot>`) request nothing. The guide (Patterns) says such children leave their names unknown, "a
// requirement no Layer provides", but only an actor's own children get that requirement (`AllRequests`'s
// `UnknownChildrenOf`, internal/requirements.ts); `RequestsOf` reads a deeper node's children through `ChildDefs`, which
// gives never for a string index. So the program hosts with neither function implemented.)
// Since decision 313 such children are refused where they are given: they are keyed by `string`.
export const conditionalInvocationChildren106 = (c: boolean) =>
  Actor.implement(Self106)({
    // @ts-expect-error children: the key `string` is not a string literal
    methods: { go: Method.implement(Self106.methods.go)({ calls: c ? { a: Call.one(Price106) } : { b: Call.one(Name106) } }) }
  })

// (3: children in two families keyed by pattern (`search.${string}` and `review.${string}`, in one record or an
// intersection): child "search.1" ends with a Search result, a number, but its `done` handler's `result` is
// `number | boolean`. `DoneBy` (internal/node.ts) reads each slot as `KS[K & keyof KS]`, and for a pattern `K` the
// intersection keeps `search.${string} & review.${string}`, which TypeScript does not reduce to never, so the
// indexed access takes the review family's slot too. `yielded`, which indexes `S[K]`, is exact.)
const Search106 = Fn.define("search106", { argument: Schema.String, yields: Schema.String, result: Schema.Number })
const Review106 = Fn.define("review106", { argument: Schema.String, result: Schema.Boolean })
// Since decision 313 pattern-keyed children are refused where they are given.
export const twoFamilies106 = (kids: { [k: `search.${string}`]: ManyOf106<typeof Search106>; [k: `review.${string}`]: ManyOf106<typeof Review106> }) =>
  Actor.implement(Self106)({
    // @ts-expect-error children: the key `search.${string}` is not a string literal
    methods: { go: Method.implement(Self106.methods.go)({ calls: kids }) }
  })
export const twoFamiliesIntersection106 = (kids: Record<`search.${string}`, ManyOf106<typeof Search106>> & Record<`review.${string}`, ManyOf106<typeof Review106>>) =>
  Actor.implement(Self106)({
    // @ts-expect-error children: the key `search.${string}` is not a string literal
    methods: { go: Method.implement(Self106.methods.go)({ calls: kids }) }
  })

// (4: children typed as a union of records keyed by a pattern and a narrower one (`job.${string}` | `job.review.
// ${string}`): child "job.1" can only be the broad member's (a Search), but its handler is refused. At the `done`
// table's index signature `job.${string}`, `ByChild` (internal/implement.ts) takes every member keyed by a pattern
// either way (`Either`), the narrower `job.review.${string}` (a Review) too, while the handler is contextually typed
// for "job.1" alone, so its parameter is narrower than the signature's: decision 288's case with a pattern in the
// literal's place. ("job.review.1" may be either, and is checked at the narrower signature, which keeps both.))
// (Since decision 313 refused where given, as above.)
export const nestedPatterns106 = (kids: Record<`job.${string}`, ManyOf106<typeof Search106>> | Record<`job.review.${string}`, ManyOf106<typeof Review106>>) =>
  Actor.implement(Self106)({
    // @ts-expect-error children: the key `job.${string}` is not a string literal
    methods: { go: Method.implement(Self106.methods.go)({ calls: kids }) }
  })
