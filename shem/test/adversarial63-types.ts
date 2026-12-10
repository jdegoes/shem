// Adversarial compile-time checks, pass 63: type-safety holes an adversarial read found (decision 245; hole 3 a documented limit, its lines kept as examples).
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema, Exit } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Call, Method } from "../src/shem/index.js"

declare const runtime: TestRuntime

// 1. Decision 244's gap: constructors. `ConstructorArgs<D>` (actor.ts) still reads `Voidish<ConstructorOf<D>>`, the
//    raw union of every member's constructor, where a `Schema.Never` member vanishes (`never | void` is void). So a
//    definition typed as a union, one member of which is made from never and another from nothing, is created or
//    named with no argument (`[argument?: never]`). At runtime, with the never member, its `Schema.Never` refuses
//    `undefined` (`Actor.idFor`'s `toJson`, the creation's decode): a defect.
const CN63 = Actor.define("cn63", { make: Schema.Never, methods: { go: { result: Schema.Number } } })
const CV63 = Actor.define("cv63", { methods: { go: { result: Schema.Number } } })
export const neverConstructorMemberOfUnion63 = (c: boolean) => Effect.gen(function* () {
  // @ts-expect-error the actor may be cn63, whose constructor takes never: none can be named
  const a = Actor.client(c ? CN63 : CV63)()
  // @ts-expect-error the actor may be cn63, whose constructor takes never: none can be created
  const b = yield* Actor.create(c ? CN63 : CV63)()
  // @ts-expect-error the actor may be cn63, whose constructor takes never: none can be named
  const id = Actor.idFor(c ? CN63 : CV63)()
  // @ts-expect-error the actor may be cn63, whose constructor takes never: none can be created
  const rid = runtime.create(c ? CN63 : CV63)()
  return [a, b, id, rid]
})

// 2. Over-tight: a definition typed as a union, one member made from nothing and another from `{ a }`, takes no
//    constructor argument at all. `ConstructorArg<D>` is the members' intersection, `void & { readonly a: number }`,
//    which no object fits, and the argument may not be left out (the `{ a }` member needs it). Decision 233 fixed
//    the same `void & { s }` for `startWith`, and the method forms read a void member as taking any (`ArgsAll`);
//    the constructor forms do not. At runtime a void constructor's `Schema.Void` takes any value.
const DA63 = Actor.define("da63", { make: { a: Schema.Number }, methods: { go: { result: Schema.Number } } })
export const voidConstructorMemberOfUnion63 = (c: boolean) => Effect.gen(function* () {
  const a = Actor.client(c ? CV63 : DA63)({ a: 1 }) // rejected: fits both members' constructors
  const b = yield* Actor.create(c ? CV63 : DA63)({ a: 1 }) // rejected: fits both members' constructors
  const id = Actor.idFor(c ? CV63 : DA63)({ a: 1 }) // rejected: fits both members' constructors
  const rid = runtime.create(c ? CV63 : DA63)({ a: 1 }) // rejected: fits both members' constructors
  return [a, b, id, rid]
})

// 3. Decision 244's documented limit names only arguments ("two definitions of one name whose arguments differ,
//    one narrower"), but the cause (a definition holds its signature covariantly, so a union of two of one name
//    reduces to the wider) holds for every part: a narrower result, an error of never beside one, a narrower
//    constructor. These compile and are refused at run time, beyond the limit as the guide words it.
const R1x63 = Fn.define("r63", { argument: Schema.String, result: Schema.Literal(1) })
const R2x63 = Fn.define("r63", { argument: Schema.String, result: Schema.Number })
const r2x63 = Fn.implement(R2x63)((s) => Effect.succeed(s.length))
export const narrowerResultDefinition63 = (c: boolean) => {
  const program = Effect.gen(function* () {
    const f = Fn.client(c ? R1x63 : R2x63)
    return yield* f("x")
  })
  // (the limit, decision 245: one name, one definition a subtype of the other) the function may be R1x63's, which no Layer here implements
  const runnable: Effect.Effect<number> = program.pipe(Effect.provide(Layer.mergeAll(r2x63).pipe(Layer.provideMerge(ShemProvider.memory))))
  return runnable
}
const E1x63 = Fn.define("e63", { argument: Schema.String, result: Schema.Number })
const E2x63 = Fn.define("e63", { argument: Schema.String, result: Schema.Number, error: Schema.String })
const e2x63 = Fn.implement(E2x63)((s) => Effect.succeed(s.length))
export const narrowerErrorDefinition63 = (c: boolean) => {
  const program = Effect.gen(function* () {
    const f = Fn.client(c ? E1x63 : E2x63)
    return yield* f("x")
  })
  // (the limit, decision 245: one name, one definition a subtype of the other) the function may be E1x63's, which no Layer here implements
  const runnable: Effect.Effect<number, string> = program.pipe(Effect.provide(Layer.mergeAll(e2x63).pipe(Layer.provideMerge(ShemProvider.memory))))
  return runnable
}
const K1x63 = Actor.define("k63", { make: { a: Schema.Literal("x") }, methods: { go: { result: Schema.Number } } })
const K2x63 = Actor.define("k63", { make: { a: Schema.String }, methods: { go: { result: Schema.Number } } })
export const narrowerConstructorActor63 = () => {
  // (the limit, decision 245: one name, one definition a subtype of the other) k63 of K1x63 is made only from "x": it is no K2x63
  const d: typeof K2x63 = K1x63
  return d
}

// 4. (Found while fixing pass 63's Golem self-call bug) An invocation's `self` is its actor's id (the guide: "`self`
//    (my actor's id)"), but it was typed `ActorId<string>`, so calling one of the actor's own methods on it was
//    refused: a correct program rejected. It is now named by the method's owner.
const Selfy63 = Actor.define("selfy63", { methods: { go: { result: Schema.Number }, inner: { result: Schema.Number } } })
export const invocationSelfCall63 = (): void => { Actor.implement(Selfy63)({
  methods: {
    inner: ({ succeed }) => [succeed(7)],
    go: Method.implement(Selfy63.methods.go)({
      calls: { in: Call.one(Selfy63.methods.inner) },
      on: { start: ({ request, self }) => [request.in(undefined, self)], response: { in: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
}) }
