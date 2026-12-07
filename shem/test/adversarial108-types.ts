// Adversarial compile-time checks, pass 108: type-safety holes the handler property
// (test/properties/types-handlers.ts) found. Type-only: every check is inside a function never called. A plain
// line that errors is a correct program the types reject; a `@ts-expect-error` line, a wrong program they accept.
import { Effect, Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

// (1: a method whose argument is never cannot be implemented by an invocation child. Without a `state`, the
// invocation holds its argument, so its node's state is never; `Def.startWith` (internal/node.ts) holds functions of
// that state as properties, `(state: never) => unknown`, which are not assignable to `AnyDef`'s
// `(state: any) => unknown` (`any` is not assignable to never), so the node is no `MethodImpl`. A method typed never,
// beside others, is correct: no call reaches it.)
const NeverArg108 = Actor.define("neverArg108", { methods: { x: { argument: Schema.Never, result: Schema.Number }, y: {} } })
export const neverArgumentInvocation108 = () =>
  Actor.implement(NeverArg108)({ methods: { x: Child.invocation(NeverArg108.methods.x, {}), y: () => [] } })

// (2: a choice of definitions read across its members (`Child.request(c ? Q.methods.m : Q.methods.m2, {})`, decision
// 291), whose argument is a union, takes no argument at all. `AcrossInput` (internal/node.ts) intersects the
// members' inputs with `Intersect<A | B>`, which distributes over each member's own union: `number | undefined` is
// split and intersected, `number & undefined`, never. Both members take a number, and the run time calls either.)
const U108 = Schema.Union([Schema.Number, Schema.Undefined])
const Q108 = Actor.define("q108", { methods: { m: { argument: U108, result: Schema.Number }, m2: { argument: U108, result: Schema.String } } })
const Self108 = Actor.define("self108", { methods: { go: { result: Schema.Number } } })
export const unionArgumentChoiceCall108 = (c: boolean) => Actor.implement(Self108)({
  children: { r: Child.one(Child.request(c ? Q108.methods.m : Q108.methods.m2, {})) },
  methods: { go: ({ call, succeed }) => [call("r", 1, Actor.upsert(Q108)()), succeed(1)] }
})
const F108 = Fn.define("f108", { argument: U108, result: Schema.Number })
const G108 = Fn.define("g108", { argument: U108, result: Schema.String })
export const unionArgumentChoiceStart108 = (c: boolean) => Actor.implement(Self108)({
  children: { l: Child.linked(Child.request(c ? F108 : G108, {})) },
  startWith: { l: () => 1 },
  methods: { go: ({ succeed }) => [succeed(1)] }
})

// (3: the same `Intersect`, where every member takes never: `Intersect<never>` infers nothing, `unknown`, so a call
// takes any argument, and the run time's Schema refuses it: a defect. No call can be made.)
const N108 = Actor.define("n108", { methods: { m: { argument: Schema.Never, result: Schema.Number }, m2: { argument: Schema.Never, result: Schema.String } } })
export const neverArgumentChoiceCall108 = (c: boolean) => Actor.implement(Self108)({
  children: { r: Child.one(Child.request(c ? N108.methods.m : N108.methods.m2, {})) },
  methods: { go: ({ call, succeed }) => [
    // @ts-expect-error every member takes never: no call can be made
    call("r", { impossible: 1 }, Actor.upsert(N108)()),
    succeed(1)] }
})

// (4: an invocation child whose children are a `Record<string, …>`, or keyed by a pattern, is refused as a method's
// implementation beside a one-turn method. `InvocationDef` (internal/implement.ts) is `AnyDef & { … }`: an
// intersection, compared member by member, so the node's `effects` is compared with `AnyDef`'s, whose context's
// `call` (`Ops<any, any>`) and the node's (`Ops<…, Record<string, …>>`) match in neither direction; with literal keys
// the comparison is decided by the type arguments. Children named at run time are correct.)
const slot108 = () => Child.one(Q108.methods.m)
const kids108 = (): Record<string, ReturnType<typeof slot108>> => ({ a: slot108() })
const kidsPattern108 = (): Record<`c${number}`, ReturnType<typeof slot108>> => ({ c1: slot108() })
const Two108 = Actor.define("two108", { methods: { go: { result: Schema.Number }, poke: {} } })
// (Since decision 313 such children are refused where they are given.)
export const recordChildrenInvocation108 = () =>
  // @ts-expect-error children: the key `string` is not a string literal
  Actor.implement(Two108)({ methods: { go: Child.invocation(Two108.methods.go, { children: kids108() }), poke: (cx) => [] } })
export const patternChildrenInvocation108 = () =>
  // @ts-expect-error children: the key `c${number}` is not a string literal
  Actor.implement(Two108)({ methods: { go: Child.invocation(Two108.methods.go, { children: kidsPattern108() }), poke: (cx) => [] } })

// (5: `Fn.client` of a choice of definitions, `c ? F : G`, is refused: `<Sg>(f: Fn<Sg>)` infers `Sg` from the first
// member alone (a definition is invariant in its signature), and the second is not a `Fn` of it. `FnClient` reads a
// union signature per member, and the run time calls whichever it is given; decision 291 fixed the same in
// `Child.request`.)
const E108 = Fn.define("e108", { argument: Schema.String, result: Schema.Number, error: Schema.Literal("e") })
const H108 = Fn.define("h108", { argument: Schema.String, result: Schema.Boolean })
export const choiceFnClient108 = (c: boolean) => Effect.gen(function* () {
  const f = yield* Fn.client(c ? E108 : H108)
  const r: number | boolean = yield* f("x")
  return r
})
