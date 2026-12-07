// Adversarial compile-time checks, pass 112 (a type-safety review, under decision 297): pass 111's `Reach`,
// `CoveredEnter` and `CoveredHandles` (internal/node.ts), and the places the type generators did not reach. Type-only:
// every check is inside a function never called. A plain line that errors is a correct program the types reject; a
// `@ts-expect-error` line, a wrong program they accept, or a correct one they reject at a documented limit.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider } from "../src/shem/index.js"

const F112 = Fn.define("f112", { argument: Schema.Number, result: Schema.Number })
const K112 = Fn.define("k112", { argument: Schema.String, result: Schema.String })
const R112 = Fn.define("r112", { receives: Schema.Number, result: Schema.Number })
const S112 = Fn.define("s112", { receives: Schema.String, result: Schema.String })
const P112 = Actor.define("p112", { methods: { go: { argument: Schema.Boolean, result: Schema.Boolean } } })
const pat112 = <S,>(s: S): Record<`c${string}`, S> => ({ c1: s })
const lit112 = <A, B>(a: A, b: B) => Object.assign({ c0: a }, pat112(b))
const viaPattern112 = (k: `c${string}`): `c${string}` => k
const viaUnion112 = (k: "c0" | "c1"): "c0" | "c1" => k
// (children typed as a union of records, one of them the pattern alone: a declared return type keeps the union, as
// children chosen by a flag and passed through a helper are typed; no cast)
const either112 = <A, B>(first: boolean, a: A, b: B): A | B => first ? a : b

// (1: T1. Children typed as a union of records, one holding a literal c0 beside the pattern and one the pattern
// alone: `Reach` read the literals a key covers with `SureKeys` of the whole union, the literal keys every member has,
// which is none, so a key typed by the pattern reached the pattern's slot only. Pass 111's fix (the guide, Running: "A
// key typed by the pattern (or `string`, or a union of keys) may hold that literal, so `call`, `enter` and
// `children[k]` given such a key take only what fits every slot it may name") did not hold there: a call typed for the
// pattern's child reached c0's ("a handler crashed: SchemaError: Expected number"), a modes c0 was called ("TypeError:
// Cannot read properties of undefined (reading 'target')"), and an entry gave c0's mode a string ("SchemaError:
// Expected number"). Children typed as a union of records are read member by member (decision 290, types-requirements'
// "a union of records"). `Reach` and `CoveredEnter` then read each member apart. types-slots' `keys` property, with a
// "children's type" dimension, found 38 such programs. Decision 301 since refuses such children, a member holding a
// literal beside a pattern that covers it included, and that machinery is gone: every program in sections 1 and 2 is
// refused where its children are given.)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const unionCall112 = (first: boolean) => Actor.implement(P112)({
  children: either112(first, lit112(Child.one(F112), Child.one(K112)), pat112(Child.one(K112))),
  methods: { go: ({ call, succeed }) => [call(viaPattern112("c0"), "x"), succeed(true)] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const unionCallModes112 = (first: boolean) => Actor.implement(P112)({
  children: either112(first, lit112(Child.modes({ a: Schema.Number }), Child.one(F112)), pat112(Child.one(F112))),
  methods: { go: ({ call, succeed }) => [call(viaPattern112("c0"), 1), succeed(true)] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const unionEnter112 = (first: boolean) => Actor.implement(P112)({
  children: either112(first, lit112(Child.modes({ a: Schema.Number }), Child.modes({ a: Schema.String })), pat112(Child.modes({ a: Schema.String }))),
  methods: { go: ({ enter, succeed }) => [enter(viaPattern112("c0"), "a", "x"), succeed(true)] }
})
// (what fits every slot the key may name is still taken, and the literal and union keys as before)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const unionSameChild112 = (first: boolean) => Actor.implement(P112)({
  children: either112(first, lit112(Child.one(F112), Child.one(F112)), pat112(Child.one(F112))),
  methods: { go: ({ call, succeed }) => [call(viaPattern112("c0"), 1), call("c1", 2), succeed(true)] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const unionSameModes112 = (first: boolean) => Actor.implement(P112)({
  children: either112(first, lit112(Child.modes({ a: Schema.Number }), Child.modes({ a: Schema.Number })), pat112(Child.modes({ a: Schema.Number }))),
  methods: { go: ({ enter, succeed }) => [enter(viaPattern112("c0"), "a", 1), succeed(true)] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const unionPatternKey112 = (first: boolean) => Actor.implement(P112)({
  children: either112(first, lit112(Child.one(F112), Child.one(K112)), pat112(Child.one(K112))),
  methods: { go: ({ call, succeed }) => [call("c1", "x"), succeed(true)] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const unionKeyCall112 = (first: boolean) => Actor.implement(P112)({
  children: either112(first, lit112(Child.one(F112), Child.one(K112)), pat112(Child.one(K112))),
  // @ts-expect-error the union of keys holds c0, whose child takes a number
  methods: { go: ({ argument, call, succeed }) => [call(viaUnion112(argument ? "c0" : "c1"), "x"), succeed(true)] }
})
// (a guard: a string enum's member as the key, which an intersection with the record's keys would make never)
enum Op112 { Price = "price" }
export const enumKey112 = () => Actor.implement(P112)({
  children: { [Op112.Price]: Child.one(F112), m: Child.modes({ a: Schema.Number }) },
  methods: { go: ({ call, enter, succeed }) => [call(Op112.Price, 1), enter("m", "a", 1), succeed(true)] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const unionHandle112 = (first: boolean) => Actor.implement(P112)({
  children: either112(first, lit112(Child.one(R112), Child.one(S112)), pat112(Child.one(S112))),
  methods: { go: ({ children, send, succeed }) => {
    const h = children[viaPattern112("c0")]
    return h ? [send(h, "x"), succeed(true)] : [succeed(false)]
  } }
})

// (2: T1. At an actor's root a linked child that ended is gone, its handle absent (decision 258; `StoppingChildren`),
// and a node's `stopping` turn sees a linked child whose end stops it as gone too. A key typed by the pattern may name a
// linked literal c0 the pattern covers, but `StoppingChildren` asked only whether the pattern's own slot was linked:
// beside a `Child.many` pattern, whose record of handles is never absent, `children[k]` was typed present, and a handler
// using it crashed ("a handler crashed: TypeError: Cannot convert undefined or null to object", and at an invocation's
// stopping turn "a stopping handler crashed ... Cannot convert undefined or null to object"). It now asks of each
// linked literal the key covers too (`CoveredLinked`, removed with decision 301).)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const rootLinkedHandle112 = () => Actor.implement(P112)({
  children: Object.assign({ c0: Child.linked(F112) }, pat112(Child.many(F112))), startWith: { c0: () => 5 },
  methods: { go: ({ children, succeed }) => {
    const h = children[viaPattern112("c0")]
    return [succeed(Object.keys(h).length > 0)]
  } }
})
export const stoppingLinkedHandle112 = () => Actor.implement(P112)({
  // @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
  methods: { go: Child.invocation(P112.methods.go, {
    children: Object.assign({ c0: Child.linked(F112) }, pat112(Child.many(F112))), startWith: { c0: () => 5 },
    on: { stopping: ({ children, succeed }) => {
      const h = children[viaPattern112("c0")]
      return [succeed(Object.keys(h).length > 0)]
    } }
  }) }
})
// (checked, the handle is used; and the pattern's own record, read by c1, a literal no linked child holds, is present)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const rootLinkedChecked112 = () => Actor.implement(P112)({
  children: Object.assign({ c0: Child.linked(F112) }, pat112(Child.many(F112))), startWith: { c0: () => 5 },
  methods: { go: ({ children, succeed }) => {
    const h = children[viaPattern112("c0")]
    return [succeed(h !== undefined && Object.keys(h).length > 0)]
  } }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const manyOnlyHandle112 = () => Actor.implement(P112)({
  children: Object.assign({ c0: Child.many(F112) }, pat112(Child.many(F112))),
  methods: { go: ({ children, succeed }) => [succeed(Object.keys(children[viaPattern112("c0")]).length > 0)] }
})

// (Noted, not bugs under decision 297, made documented limits in the guide (Running, Handlers). Both compile and fail
// at run time, but the types say nothing Shem decides: TypeScript's own index-signature reads and width subtyping.)
// (a) A `Child.many` slot's handles, and `serving`, are records keyed by invocation id: one read by a key that is not
// there is undefined, though typed present (TypeScript types an index signature's read as present, without
// `noUncheckedIndexedAccess`): `send(children.m[k], 1)` with an unknown k crashed the handler ("Cannot read properties
// of undefined (reading 'id')"). Typing the read as possibly absent would make `Object.values(serving.m)` hold
// undefined too. The guide asks for a check before using a handle read by a key.
const manyKeyed112 = () => Actor.implement(Actor.define("q112", { methods: { go: { argument: Schema.String, result: Schema.Boolean } } }))({
  children: { m: Child.many(R112) },
  methods: { go: ({ argument, children, send, succeed }) => { const h = children.m[argument]; return h ? [send(h, 1), succeed(true)] : [succeed(false)] } }
})
// (b) Children are read from their type: a record typed with fewer slots than it holds (a variable annotated with fewer,
// or a choice of two helpers' records, which TypeScript reduces to the smaller one, `{ f, k } | { k }` to `{ k }`) runs
// with every slot, but the types do not see the others: a linked one's `startWith` is not asked for ("a handler crashed:
// TypeError: Cannot read properties of undefined (reading 'f')"), nor its function's Layer. The guide asks for children
// as one record whose type names every slot.
const withF112 = () => ({ f: Child.linked(F112), k: Child.one(K112) })
const withoutF112 = () => ({ k: Child.one(K112) })
const reduced112 = (first: boolean) => Actor.implement(P112)({
  children: first ? withF112() : withoutF112(),
  methods: { go: ({ succeed }) => [succeed(true)] }
})

// (a run of the first hole's corrected program, as the guide's own composition: for the record, never called)
const fL112 = Fn.implement(F112)((n) => Effect.succeed(n))
export const runUnionSameChild112 = () =>
  Effect.runPromise(Effect.scoped(Effect.provide(Effect.flatMap(Actor.client(P112)(), (p) => p.go(true)), ShemProvider.host(unionSameChild112(true)).pipe(Layer.provide(fL112), Layer.provideMerge(ShemProvider.memory)))))
void [manyKeyed112, reduced112]
