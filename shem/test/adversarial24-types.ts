// Adversarial compile-time checks, pass 24: type-safety holes an adversarial
// read found (decision 206). Each `@ts-expect-error` names a wrong program
// that once compiled (or, in 6, the documented limit).
// Type-only: every check is inside a function never called.
import { Effect, Schema } from "effect"
import { Actor, Call } from "../src/shem/index.js"

// 1. A definition typed as a union (`c ? D1 : D2`) is one of them at runtime,
//    but its client and its message constructors offer a method only one
//    member has: the keys come from `MessageOf<D>`, every member's tags.
const D1 = Actor.define("d1u24", { make: { a: Schema.Number }, methods: {
  go: { argument: { n: Schema.Number }, result: Schema.Number },
  only1: { result: Schema.Number } } })
const D2 = Actor.define("d2u24", { make: { b: Schema.String }, methods: {
  go: { argument: { n: Schema.Number }, result: Schema.Number } } })
export const methodOfOneMember = (c: boolean, both: { a: number } & { b: string }) => Effect.gen(function* () {
  const cl = Actor.client(c ? D1 : D2)(both)
  // @ts-expect-error the actor may be d2u24, which has no only1
  yield* cl.only1()
})
export const messageOfOneMember = (c: boolean) =>
  // @ts-expect-error the definition may be d2u24, which has no only1
  Actor.messages(c ? D1 : D2).only1()

// 2. `MethodClient` (what `Actor.methodClient` gives) still merges a method
//    two members share into one call taking either argument: pass 23 made
//    `RecordOf` and `Client` distribute per message, not `MethodClient`.
const G1 = Actor.define("g1u24", { methods: { go: { argument: { n: Schema.Number }, result: Schema.Number } } })
const G2 = Actor.define("g2u24", { methods: { go: { argument: { s: Schema.String }, result: Schema.Number } } })
export const methodClientOfUnion = (c: boolean, mc: Actor.MessageClient<Actor.MessageOf<typeof G1 | typeof G2>>) => Effect.gen(function* () {
  // (decision 207: a union definition gives no method client at all)
  // @ts-expect-error the actor may be g2u24, whose go takes { s }
  const meth = Actor.methodClient(c ? G1 : G2)(mc)
  yield* meth.go({ n: 1 })
})

// 3. A constructor argument fitting every member is their intersection; with
//    a singleton member it is `void & { a: number }`, which `ArgsOf` reads as
//    void, so the argument may be omitted though d1u24 requires one.
const V1 = Actor.define("v1u24", { methods: { go: { result: Schema.Number } } })
export const omittedConstructorArgument = (c: boolean) => Effect.gen(function* () {
  // @ts-expect-error the definition may be d1u24, whose constructor takes { a }
  Actor.idFor(c ? V1 : D1)()
  // @ts-expect-error the definition may be d1u24, whose constructor takes { a }
  Actor.client(c ? V1 : D1)()
  // @ts-expect-error the definition may be d1u24, whose constructor takes { a }
  yield* Actor.create(c ? V1 : D1)()
})

// 4. `Actor.create` of a union definition, as a child, is one creation
//    signature whose argument is the union of the constructors (`Create<D>`
//    uses `ConstructorOf<D>`, which distributes), so `call` takes either.
const P = Actor.define("p24", { methods: { run: { argument: { c: Schema.Boolean } } } })
export const createChildOfUnion = (c: boolean) => Actor.implement(P)({
  calls: { mk: Call.one(Actor.create(c ? D1 : D2)) },
  methods: { run: ({ request }) => [
    // @ts-expect-error the creation may be d2u24's, whose constructor takes { b }
    request.mk({ a: 1 })] }
})

// 5. In a handler, `request(id)` with an id typed by a union definition (as
//    `Actor.idSchema(c ? G1 : G2)` decodes) merged a method both share into
//    one request taking either argument (`RefFromDef` infers one union
//    signature). Since decision 380 a trigger names its call, not the id: a
//    call whose definition may be either actor's go is no one call, so there
//    is no `trigger.go` to take either argument.
declare const idU: Schema.Schema.Type<ReturnType<typeof Actor.idSchema<typeof G1 | typeof G2>>>
export const clientOfUnionId = (c: boolean) => Actor.implement(P)({
  calls: { go: Call.one(c ? G1.methods.go : G2.methods.go) },
  methods: { run: ({ request, succeed, trigger }) => [
    // @ts-expect-error the call may be g2u24's go, whose go takes { s }: no one call to trigger
    trigger.go({ n: 1 }, idU),
    succeed()] }
})

// 6. Rejected since pass 23: a helper generic over a whole definition passing
//    its constructor argument (`ConstructorArg<D>` reads `D` through a
//    conditional, which does not reduce in the helper; `ConstructorOf<D>`
//    as passed here did, before).
//    (Decision 206: a known limit, documented. A helper generic over a whole
//    definition names its parts, `<N, C, M>(d: Actor.Definition<N, C, M>,
//    argument: C)`, which builds; one reading `C` through a conditional of
//    its own is refused, the price of union definitions' arguments fitting
//    every member. The line stays, expected to fail.)
type CtorOf<D> = D extends Actor.Definition<any, infer C, any> ? C : never
export const genericOverDefinition = <D extends Actor.Definition<any, any, any>>(d: D, argument: CtorOf<D>) =>
  // @ts-expect-error (the limit) the argument is read through the helper's own conditional
  Actor.client(d)(argument)
export const genericOverParts = <N extends string, C, M>(d: Actor.Definition<N, C, M>, argument: C) =>
  Actor.client(d)(argument) // (the form that builds)
