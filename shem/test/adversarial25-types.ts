// Adversarial compile-time checks, pass 25: type-safety holes an adversarial
// read found (decision 207). Each `@ts-expect-error` names a wrong program that compiles;
// each plain line marked "rejected" is a correct program the types refuse.
// Type-only: every check is inside a function never called.
import { Effect, Schema } from "effect"
import { Actor, Invocation } from "../src/shem/index.js"

const D1 = Actor.define("d1u25", { methods: {
  go: { argument: { n: Schema.Number }, result: Schema.Number },
  only1: { result: Schema.Number } } })
const D2 = Actor.define("d2u25", { methods: {
  go: { argument: { n: Schema.Number }, result: Schema.Number } } })
const G1 = Actor.define("g1u25", { methods: { go: { argument: { n: Schema.Number }, result: Schema.Number } } })
const G2 = Actor.define("g2u25", { methods: { go: { argument: { s: Schema.String }, result: Schema.Number } } })

// 1. `Actor.methodClient` of a union definition offers a method only one
//    member has: `MethodClient` keys come from every member's messages
//    (decision 206 restricted `Client` and `Messages` to shared methods,
//    and fixed `EachCall`, but not `MethodClient`'s keys).
export const methodClientUnsharedMethod = (c: boolean, mc: Actor.MessageClient<Actor.MessageOf<typeof D1 | typeof D2>>) => Effect.gen(function* () {
  // (decision 207: a union definition gives no method client at all)
  // @ts-expect-error the actor may be d2u25, which has no only1
  const meth = Actor.methodClient(c ? D1 : D2)(mc)
  yield* meth.only1()
})

// 2. `Actor.messageClient` of a union definition: the message form takes any
//    member's message (`<M extends U>`), so a message whose tag or argument
//    fits only one member is accepted; and the union's own client (which
//    offers only shared methods) is refused as its input, since
//    `MethodClient<MessageOf<D>>` demands every member's methods.
//    (`TestRuntime.messageClient` gives none for a union, decision 205.)
export const messageClientOneMembersMessage = (c: boolean, cl: Actor.Client<typeof G1 | typeof G2>,
  mcl: Actor.MethodClient<Actor.MessageOf<typeof D1 | typeof D2>>) => Effect.gen(function* () {
  // (decision 207: a union definition gives no message client at all)
  // @ts-expect-error the actor may be g2u25, whose go takes { s }
  const msg = Actor.messageClient(c ? G1 : G2)(cl)
  yield* msg({ _tag: "go", argument: { n: 1 } })
  // @ts-expect-error the actor may be d2u25, which has no only1
  const msg2 = Actor.messageClient(c ? D1 : D2)(mcl)
  yield* msg2({ _tag: "only1", argument: undefined })
})
// (decision 207: a union definition gives no message client, its own client's included: refused, as
// `TestRuntime.messageClient` refuses it)
export const messageClientOfUnionClient = (c: boolean, cl: Actor.Client<typeof D1 | typeof D2>) =>
  // @ts-expect-error a union definition gives no message client
  Actor.messageClient(c ? D1 : D2)(cl)

// 3. A helper generic over a definition's parts (the form README names for
//    generic helpers) cannot take a client's message form: `Client<D>` and
//    `MethodClient<MessageOf<D>>` are distinct mapped types with `as`
//    clauses, which TypeScript does not relate while `N, C, M` are open.
//    (With a concrete definition the same line builds.)
export const genericMessageClient = <N extends string, C, M>(d: Actor.Definition<N, C, M>, cl: Actor.Client<Actor.Definition<N, C, M>>) =>
  Actor.messageClient(d)(cl) // rejected: "Client<Definition<N, C, M>>" is not assignable to "MethodClient<...>"

// 4. Functions taking an id (or a receipt) of a definition typed as a union
//    take one naming any member (`ActorId<D["name"]>`, with D's name a union),
//    though at runtime the definition may be the other member: the client,
//    the attached call or the tools then use that member's Schemas against
//    an actor of the first (and its evidence).
declare const id1: Actor.Id<"d1u25", typeof D1>
declare const receipt1: Invocation.Receipt<Actor.MessageOf<typeof D1> extends infer Mg ? Mg extends Actor.Message<infer Sg> ? (Sg extends { readonly name: "go" } ? Sg : never) : never : never>
export const idOfOneMember = (c: boolean) => Effect.gen(function* () {
  // @ts-expect-error the definition may be d2u25; the id names d1u25
  yield* Actor.attach(c ? D1 : D2)(id1)
  // @ts-expect-error the definition may be d2u25; the receipt names d1u25
  yield* Invocation.attach(c ? D1 : D2)(receipt1)
  // @ts-expect-error the definition may be d2u25; the id names d1u25
  return Actor.tools(c ? D1 : D2)(id1)
})
