// Adversarial compile-time checks, pass 111 (a type-safety review, under decision 297): pass 110's `NotCalled` /
// `NotEntered` and `ValuesAt` (internal/node.ts), and the places the type generators did not reach. Type-only: every
// check is inside a function never called. A plain line that errors is a correct program the types reject; a
// `@ts-expect-error` line, a wrong program they accept, or a correct one they reject at a documented limit.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider } from "../src/shem/index.js"

const F111 = Fn.define("f111", { argument: Schema.Number, result: Schema.Number })
const K111 = Fn.define("k111", { argument: Schema.String, result: Schema.String })
const R111 = Fn.define("r111", { receives: Schema.Number, result: Schema.Number })
const S111 = Fn.define("s111", { receives: Schema.String, result: Schema.String })
const P111 = Actor.define("p111", { methods: { go: { argument: Schema.Boolean, result: Schema.Boolean } } })
const pat111 = <S,>(s: S): Record<`c${string}`, S> => ({ c1: s })
// (children as the guide says to give a literal beside a pattern: an intersection, `Object.assign`; no cast)
const lit111 = <A, B>(a: A, b: B) => Object.assign({ c0: a }, pat111(b))
// (a key typed by the pattern, holding "c0": a parameter's type, no cast)
const viaPattern111 = (k: `c${string}`): `c${string}` => k
const viaUnion111 = (k: "c0" | "c1"): "c0" | "c1" => k

// (1: T1. `call` and `enter` given a key typed by the pattern (`` `c${string}` ``, or `string`), or a union of keys,
// read the pattern's slot alone (a union, `"c0" | "c1"`, is the pattern alone: the pattern absorbs the literals it
// covers). Such a key may hold "c0", the literal the pattern covers, whose slot is its own (the guide, Running: "A
// literal key that a pattern beside it covers ... is its own slot: `call`, `enter`, `client(F)` and the needs read its
// child, not the pattern's"). So a call typed for the pattern's child reached c0's child, and the handler crashed on
// the argument ("a handler crashed: SchemaError(Expected number)"), or on c0's kind: a modes slot called ("TypeError:
// Cannot read properties of undefined (reading 'target')"), a `one` entered ("no actor for ..."). types-slots' `keys`
// property found 16 such programs. The slots a key may name, `Reach`, were then its own and every literal it covers.
// Decision 301 since refuses such children outright, with `Reach` and the rest of that machinery removed: every program
// in sections 1 and 2, holes, guards and limits alike, is refused where its children are given.)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const patternKeyCall111 = () => Actor.implement(P111)({
  children: lit111(Child.one(F111), Child.one(K111)),
  methods: { go: ({ call }) => [call(viaPattern111("c0"), "x")] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const patternKeyCallModes111 = () => Actor.implement(P111)({
  children: lit111(Child.modes({ a: Schema.Number }), Child.one(F111)),
  methods: { go: ({ call }) => [call(viaPattern111("c0"), 1)] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const unionKeyEnterOne111 = () => Actor.implement(P111)({
  children: lit111(Child.one(F111), Child.modes({ a: Schema.String })),
  methods: { go: ({ argument, enter }) => [enter(viaUnion111(argument ? "c0" : "c1"), "a", "x")] }
})
// (noted, not a bug under decision 297: a linked c0 called through such a key ran without a defect, but `call("c0")`
// is refused at a linked slot, so the key that may name it is refused too)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const patternKeyCallLinked111 = () => Actor.implement(P111)({
  children: lit111(Child.linked(F111), Child.one(F111)), startWith: { c0: () => 5 },
  methods: { go: ({ call }) => [call(viaPattern111("c0"), 1)] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const unionKeyCallLinked111 = () => Actor.implement(P111)({
  children: lit111(Child.linked(F111), Child.one(F111)), startWith: { c0: () => 5 },
  methods: { go: ({ argument, call }) => [call(viaUnion111(argument ? "c0" : "c1"), 1)] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const patternKeyEnter111 = () => Actor.implement(P111)({
  children: lit111(Child.modes({ a: Schema.Number }), Child.modes({ a: Schema.String })),
  methods: { go: ({ enter }) => [enter(viaPattern111("c0"), "a", "x")] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const patternKeyEnterOne111 = () => Actor.implement(P111)({
  children: lit111(Child.one(F111), Child.modes({ a: Schema.String })),
  methods: { go: ({ enter }) => [enter(viaPattern111("c0"), "a", "x")] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const patternKeyEnterAbsent111 = () => Actor.implement(P111)({
  children: lit111(Child.modes({ b: Schema.Number }), Child.modes({ a: Schema.String })),
  methods: { go: ({ enter }) => [enter(viaPattern111("c1"), "a", "x")] }
})
// (a guard: the entry's arguments are read from the key's own slot, and the literals it covers checked on the key; read
// across both, a request node with a pattern beside literal children became assignable to the general node, so it
// passed as a child, against the guide's limit, and checks it does not reach, a `received` its callee never feeds, went
// unmade: types-grammar's A4 found them)
const Q111 = Actor.define("q111", { methods: { m: { argument: Schema.Number, result: Schema.Number } } })
export const patternNodeChild111 = () =>
  // @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
  Child.one(Child.request(Q111.methods.m, { children: lit111(Child.modes({ a: Schema.Void }), Child.one(F111)), on: { start: () => [] } }))
// (a key typed `string` beside a literal: the same)
const rec111 = <S,>(s: S): Record<string, S> => ({ d1: s })
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const stringKeyCall111 = (k: string) => Actor.implement(P111)({
  children: Object.assign({ c0: Child.one(F111) }, rec111(Child.one(K111))),
  methods: { go: ({ call }) => [call(k, "x")] }
})
// (what fits every slot the key may name is still taken: the same child, or modes of the same cases, under both)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const patternKeySameChild111 = () => Actor.implement(P111)({
  children: lit111(Child.one(F111), Child.one(F111)),
  methods: { go: ({ call }) => [call(viaPattern111("c0"), 1), call("c0", 2), call("c1", 3)] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const patternKeySameModes111 = () => Actor.implement(P111)({
  children: lit111(Child.modes({ a: Schema.Number }), Child.modes({ a: Schema.Number })),
  methods: { go: ({ enter }) => [enter(viaPattern111("c0"), "a", 1)] }
})
// (and the literal keys keep their own slots, as in pass 110)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const literalKeys111 = () => Actor.implement(P111)({
  children: lit111(Child.one(F111), Child.one(K111)),
  methods: { go: ({ call }) => [call("c0", 1), call("c1", "x")] }
})

// (2: T1. The handle `children[k]` read by a key typed by the pattern was the pattern's child's alone, though the key
// may name c0, whose handle is of its own child: `send(children[k], "x")` compiled, and the handler crashed sending a
// string to c0's number-receiving request ("a handler crashed: SchemaError: Expected number"). A pattern's index
// signature in `Children` then held the handles of the literals it covers too (`CoveredHandles`, removed with decision
// 301, which refuses such children).)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const patternKeyHandle111 = () => Actor.implement(P111)({
  children: lit111(Child.one(R111), Child.one(S111)),
  on: { start: ({ call }) => [call("c0")] },
  methods: { go: ({ children, send, succeed }) => {
    const h = children[viaPattern111("c0")]
    return h ? [send(h, "x"), succeed(true)] : [succeed(false)]
  } }
})
// (c0's own handle, read by its literal key, is still typed alone, and sends what its child receives)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const literalKeyHandle111 = () => Actor.implement(P111)({
  children: lit111(Child.one(R111), Child.one(S111)),
  methods: { go: ({ children, send, succeed }) => {
    const h = children.c0
    return h ? [send(h, 1), succeed(true)] : [succeed(false)]
  } }
})
// (a documented limit, the guide's (an over-refusal, noted under decision 297): a literal key the pattern covers but the
// children do not name, "c5", reads the pattern's index signature, which holds c0's handle too, so its sends must fit
// both; give such a child a key the pattern does not cover, as the guide says)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const otherLiteralHandle111 = () => Actor.implement(P111)({
  children: lit111(Child.one(R111), Child.one(S111)),
  methods: { go: ({ children, send, succeed }) => {
    const h = children.c5
    return h ? [send(h, "x"), succeed(true)] : [succeed(false)]
  } }
})

// (3: T1 by the letter of decision 297, made a documented limit. A `done`, `yielded` or `served` table held in a
// variable typed with an index signature (`Record<string, H>`) is not checked at each key: TypeScript does not compare a
// source's index signature with a target's optional properties (`const o: { a?: string } = r`, with `r:
// Record<string, number>`, compiles in plain TypeScript). A handler typed for one child's outcome then heard another's
// ("handler got number" where its input was typed string). Infeasible to refuse without inferring each table; the guide
// (Handlers) now says to write such tables as object literals.)
type Ended111 = { readonly input: { readonly ok: true; readonly result: string } | { readonly ok: false } }
const onString111 = (cx: Ended111) => cx.input.ok && cx.input.result === "" ? [] : []
const table111: Record<string, typeof onString111> = { c0: onString111, c1: onString111 }
// (compiles at this limit, though c0 ends with a number: no `@ts-expect-error` can mark it, as it is accepted)
export const indexedTable111 = () => Actor.implement(P111)({
  children: { c0: Child.one(F111), c1: Child.one(K111) },
  on: { start: ({ call }) => [call("c0", 1)], done: table111 },
  methods: { go: ({ succeed }) => [succeed(true)] }
})
// (the same table written as a literal is checked at c0)
export const literalTable111 = () => Actor.implement(P111)({
  children: { c0: Child.one(F111), c1: Child.one(K111) },
  // @ts-expect-error c0 ends with f111's number result, not a string
  on: { start: ({ call }) => [call("c0", 1)], done: { c0: onString111, c1: onString111 } },
  methods: { go: ({ succeed }) => [succeed(true)] }
})

// (a run of the first hole's program, as the guide's own composition: for the record, never called)
const fL111 = Fn.implement(F111)((n) => Effect.succeed(n))
const kL111 = Fn.implement(K111)((s) => Effect.succeed(s))
export const runSameChild111 = () =>
  Effect.runPromise(Effect.scoped(Effect.provide(Effect.flatMap(Actor.client(P111)(), (p) => p.go(true)), ShemProvider.host(patternKeySameChild111()).pipe(Layer.provide(Layer.merge(fL111, kL111)), Layer.provideMerge(ShemProvider.memory)))))
