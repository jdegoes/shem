// Adversarial compile-time checks, pass 23: type-safety holes an adversarial
// read found (decision 205). Each `@ts-expect-error` names a wrong program that
// once compiled (or, in 3, the documented limit);
// each plain line marked "rejected" is a correct program the types refuse.
// Type-only: every check is inside a function never called.
import { Effect, Schema } from "effect"
import { Actor, Fn, TestRuntime, Call, Method } from "../src/shem/index.js"

const C = Actor.define("c23", { methods: { go: { result: Schema.Number } } })

// 1. An actor definition typed as a union (`c ? D1 : D2`) is one of them at
//    runtime, but the client forms read it member by member and merge them:
//    `ConstructorOf<D>` and `MessageOf<D>` distribute, and the key remapping
//    (`[M in MessageOf<D> as M["_tag"]]`) merges same-named methods into one
//    call typed by the union of their signatures. So either member's
//    constructor argument, and either member's method argument, is accepted.
const D1 = Actor.define("d1u23", { make: { a: Schema.Number }, methods: {
  go: { argument: { n: Schema.Number }, result: Schema.Number } } })
const D2 = Actor.define("d2u23", { make: { b: Schema.String }, methods: {
  go: { argument: { s: Schema.String }, result: Schema.String } } })
export const clientOfUnionDefinition = (c: boolean, both: { a: number } & { b: string }) => Effect.gen(function* () {
  // @ts-expect-error the definition may be d2u23, whose constructor takes { b }
  Actor.client(c ? D1 : D2)({ a: 1 })
  // @ts-expect-error the definition may be d2u23, whose constructor takes { b }
  yield* Actor.create(c ? D1 : D2)({ a: 1 })
  const cl = Actor.client(c ? D1 : D2)(both)
  // @ts-expect-error the actor may be d2u23, whose go takes { s }
  yield* cl.go({ n: 1 })
})
export const idForOfUnionDefinition = (c: boolean) =>
  // @ts-expect-error the definition may be d2u23, whose constructor takes { b }
  Actor.idFor(c ? D1 : D2)({ a: 1 })
export const messagesOfUnionDefinition = (c: boolean) =>
  // @ts-expect-error the definition may be d2u23, whose go takes { s }
  Actor.messages(c ? D1 : D2).go({ n: 1 })
declare const runtime: TestRuntime
export const testMessageClientOfUnionDefinition = (c: boolean, id: Actor.Id<"d1u23" | "d2u23">) =>
  // @ts-expect-error the definition may be d2u23, whose go takes { s }
  runtime.messageClient(c ? D1 : D2, id)({ _tag: "go", argument: { n: 1 } })

// 2. A function typed by a union signature (`Fn<A | B>`, an upcast; at runtime
//    it is one of them, README "Running") takes either member's argument:
//    `Fn.client`'s `ArgsOf<Sg["argument"]>`, and inside an actor `call` and
//    `request(F)`, since `Norm` makes one `RelayDef<A | B>`, which `OneChild`
//    reads as one child (decision 203 refuses `Call.one(c ? G : H)`, the same
//    choice spelled as a union of definitions).
const UA = Fn.define("ua23", { argument: { n: Schema.Number }, result: Schema.Number })
const UB = Fn.define("ub23", { argument: { s: Schema.String }, result: Schema.Number })
type SA = Fn.SignatureOf<typeof UA>
type SB = Fn.SignatureOf<typeof UB>
const UF: Fn.Fn<SA | SB> = UA
export const fnClientOfUnionSignature = Effect.gen(function* () {
  const f = Fn.client(UF)
  // @ts-expect-error the function may be ua23, which takes { n }
  yield* f({ s: "x" })
})
export const callOfUnionSignature = () => Actor.implement(C)({
  calls: { g: Call.one(UF) },
  methods: { go: ({ request, succeed }) => [
    // @ts-expect-error the function may be ua23, which takes { n }
    request.g({ s: "x" }),
    succeed(1)] }
})
export const clientOfUnionSignature = () => Actor.implement(C)({
  calls: { g: Call.one(UF) },
  // (decision 205 refused the request routed by signature, as no child surely awaited it; decision 373 requests by
  // call, so only the argument is left to refuse)
  methods: { go: ({ request, succeed }) => [
    // (decision 235: its argument is read across the members too, and refused)
    // @ts-expect-error the function may be ua23, which takes { n }
    request.g({ s: "x" }),
    succeed(1)] }
})

// 3. A modes child with a request case whose function (or method) is named by
//    a helper's generic name is refused by the `provides` check: `ProvidesKey`
//    does not reduce for it, though nothing is used (`Call.one` of the same
//    function reduces, and a mode holding a generic value type does too).
//    (Decision 205: a known limit, documented; decision 264 lifts it, the key
//    set read through an alias parameter, which reduces: each line compiles.)
export const modesGenericFunctionName = <N extends `m23.${string}`>(name: N) => {
  const F = Fn.define(name, { argument: { n: Schema.Number }, result: Schema.Number })
  // (nothing is used, so nothing need be provided)
  return Actor.implement(C)({ modes: { a: F }, methods: { go: ({ enter, succeed }) => [enter("a", { n: 1 }), succeed(1)] } })
}
export const modesGenericMethodOwner = <N extends `m23a.${string}`>(name: N) => {
  const D = Actor.define(name, { methods: { go: { argument: { n: Schema.Number }, result: Schema.Number } } })
  // (nothing is used, so nothing need be provided)
  return (id: Actor.Id<N, typeof D>) => Actor.implement(C)({ modes: { a: D.methods.go }, methods: { go: ({ enter, succeed }) => [enter("a", { n: 1 }, id), succeed(1)] } })
}
export const modesGenericFunctionNameInvocation = <N extends `m23b.${string}`>(name: N) => {
  const F = Fn.define(name, { argument: { n: Schema.Number }, result: Schema.Number })
  // (nothing is used, so nothing need be provided)
  return Method.implement(C.methods.go)({ modes: { a: F }, on: { start: ({ succeed }) => [succeed(1)] } })
}
