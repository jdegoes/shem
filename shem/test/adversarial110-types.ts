// Adversarial compile-time checks, pass 110 (a type-safety review): pass 109's `SlotFor` / `Route` (internal/node.ts)
// and the places the type generators do not reach. Type-only: every check is inside a function never called. A plain
// line that errors is a correct program the types reject; a `@ts-expect-error` line, a wrong program they accept, or a
// correct one they reject at a documented limit.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider, Timer } from "../src/shem/index.js"

const F110 = Fn.define("f110", { argument: Schema.Number, result: Schema.Number, yields: Schema.Number })
const K110 = Fn.define("k110", { argument: Schema.String, result: Schema.String, yields: Schema.String })
const G110 = Fn.define("g110", { argument: Schema.Number, result: Schema.Number })
const P110 = Actor.define("p110", { methods: { go: { argument: Schema.Number } } })
const Q110 = Actor.define("q110", { methods: { m: { argument: Schema.Number, result: Schema.Number } } })
const pat110 = <S,>(s: S): Record<`c${string}`, S> => ({ c1: s })

// (1: a function declared only in a linked slot, a modes case or one member of a slot typed as a union could not be
// forgotten: pass 109's `Declares` read slots through `SlotSig`, which leaves out linked children, modes and union
// members, so `Route` gave `NotInChildren`, which has no `forget`. Each is a need (`RequestsOf` reads every member and
// case, and `host` asks for its Layer), and the run time sends the forgotten request.)
export const linkedDeclaredForget110 = () => Actor.implement(P110)({
  children: { f: Child.linked(F110) }, startWith: { f: () => 1 },
  on: { start: (cx) => [cx.client(F110)(1).forget()] }, methods: { go: () => [] }
})
export const modesDeclaredForget110 = () => Actor.implement(P110)({
  children: { m: Child.modes({ x: F110 }) },
  on: { start: (cx) => [cx.client(F110)(1).forget()] }, methods: { go: () => [] }
})
export const memberDeclaredForget110 = (c: boolean) => Actor.implement(P110)({
  children: { f: Child.one(c ? F110 : G110) },
  on: { start: (cx) => [cx.client(F110)(1).forget()] }, methods: { go: () => [] }
})
// (awaiting it is still refused there: no child surely awaits it)
export const memberDeclaredAwaited110 = (c: boolean) => Actor.implement(P110)({
  children: { f: Child.one(c ? F110 : G110) },
  // @ts-expect-error the slot may hold g110's request: no child surely awaits f110 (forget it, or call("f", ...))
  on: { start: (cx) => [cx.client(F110)(1)] }, methods: { go: () => [] }
})
// (and a function declared nowhere is still refused, forgotten or not)
export const undeclaredForget110 = () => Actor.implement(P110)({
  children: { f: Child.linked(F110) }, startWith: { f: () => 1 },
  // @ts-expect-error g110 is in no child: declare it so it is a need
  on: { start: (cx) => [cx.client(G110)(1).forget()] }, methods: { go: () => [] }
})
// (the same for an id typed without its definition: `RefFromSlots` offered only the methods a slot surely awaits, so a
// method only an optional or linked slot declares was no property of `client(id)`, not even to forget)
declare const bare110: Actor.Id<"q110">
export const bareOptionalForget110 = (c: boolean) => Actor.implement(P110)({
  children: { ...(c ? { m: Child.one(Q110.methods.m) } : {}), g: Child.one(G110) },
  on: { start: (cx) => [cx.client(bare110).m(1).forget()] }, methods: { go: () => [] }
})
export const bareLinkedForget110 = () => Actor.implement(P110)({
  children: { m: Child.linked(Q110.methods.m) }, startWith: { m: () => ({ to: Actor.upsert(Q110)(), argument: 1 }) },
  on: { start: (cx) => [cx.client(bare110).m(1).forget()] }, methods: { go: () => [] }
})
export const bareOptionalAwaited110 = (c: boolean) => Actor.implement(P110)({
  children: { ...(c ? { m: Child.one(Q110.methods.m) } : {}), g: Child.one(G110) },
  // @ts-expect-error the optional slot may be absent: only forget
  on: { start: (cx) => [cx.client(bare110).m(1)] }, methods: { go: () => [] }
})

// (2: a literal key that a pattern beside it covers, `c0` beside `` `c${string}` ``, holding another child than the
// pattern's: every reading of the children walked `keyof S` (or a union of keys), in which the pattern absorbs the
// literals it matches, so `c0` was read as the pattern's slot. Pass 109 fixed `client(F)` only, for the same child.
// Decision 301 refuses such children, whether or not the literal holds the pattern's child, in place of the machinery
// these holes led to: each program below, once a hole, a guard or a limit, is refused where its children are given.)
const litBeside110 = <A, B>(a: A, b: B): { c0: A } & Record<`c${string}`, B> => Object.assign({ c0: a }, pat110(b)) as never
const kL110 = Fn.implement(K110)((s) => Effect.succeed(s) as never)
// (2a) its function was no need: `host` built without f110's Layer, and the call was a defect, "no implementation of f110"
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
const needsImpl110 = Actor.implement(P110)({
  children: litBeside110(Child.one(F110), Child.one(K110)),
  on: { start: (cx) => [cx.call("c0", 1)] }, methods: { go: () => [] }
})
export const literalNeeded110 = () =>
  Effect.runPromise(Effect.scoped(Effect.provide(Effect.flatMap(Actor.client(P110)(), (p) => p.go(1)), ShemProvider.host(needsImpl110).pipe(Layer.provide(kL110), Layer.provideMerge(ShemProvider.memory)))))
// (2b) its `done` and `yielded` handlers saw the pattern's child: a string result and elements, where c0 ends with and
// yields numbers.
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const literalDone110 = () => Actor.implement(P110)({
  children: litBeside110(Child.one(F110), Child.one(K110)),
  on: {
    start: (cx) => [cx.call("c0", 1)],
    done: { c0: (cx) => {
      const r: string = cx.input.ok ? cx.input.result : ""
      return r === "" ? [] : []
    } },
    yielded: { c0: (cx) => {
      const v: string = cx.input.value
      return v === "" ? [] : []
    } }
  },
  methods: { go: () => [] }
})
// (2c) `call` took a literal modes slot (or linked child) as the callable pattern's: the handler crashed at run time
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const literalModesCalled110 = () => Actor.implement(P110)({
  children: litBeside110(Child.modes({ a: Schema.Number }), Child.one(K110)),
  on: { start: (cx) => [cx.call("c0", 1)] }, methods: { go: () => [] }
})
// (2d, a guard: `enter` on a literal `one` beside a modes pattern was already refused, its cases read from c0's own slot)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const literalOneEntered110 = () => Actor.implement(P110)({
  children: litBeside110(Child.one(F110), Child.modes({ a: Schema.Number })),
  // @ts-expect-error c0 is a one: called, not entered
  on: { start: (cx) => [cx.enter("c0", "a", 1)] }, methods: { go: () => [] }
})
// (2e) the other way, a correct call or enter was refused: the literal one beside a modes pattern was not callable, the
// literal modes slot beside a callable pattern no mode
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const literalOneCalled110 = () => Actor.implement(P110)({
  children: litBeside110(Child.one(F110), Child.modes({ a: Schema.Number })),
  // @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
  on: { start: (cx) => [cx.call("c0", 1)] }, methods: { go: () => [] }
})
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const literalModesEntered110 = () => Actor.implement(P110)({
  children: litBeside110(Child.modes({ a: Schema.Number }), Child.one(K110)),
  // @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
  on: { start: (cx) => [cx.enter("c0", "a", 1)] }, methods: { go: () => [] }
})
// (2f) what its child uses was not asked of the actor: `scope.cfg` was undefined when c0's node ran
declare const cfg110: Fn.Token<{ readonly k: number }>
const usesF110 = Child.one(Child.request(F110, { uses: { cfg: cfg110 }, on: { start: ({ scope }) => { scope.cfg.k.toFixed(); return [] } } }))
export const literalUses110 = () =>
  // @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
  Actor.implement(P110)({ children: litBeside110(usesF110, Child.one(K110)), methods: { go: () => [] } })
export const literalUsesProvided110 = () =>
  // @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
  Actor.implement(P110)({ children: litBeside110(usesF110, Child.one(K110)), provides: () => ({ cfg: { k: 1 } }), methods: { go: () => [] } })
// (2g) the pattern's own keys keep the pattern's child
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const patternKeyCalled110 = () => Actor.implement(P110)({
  children: litBeside110(Child.one(F110), Child.one(K110)),
  on: { start: (cx) => [cx.call("c1", "x"), cx.call("c0", 1)] }, methods: { go: () => [] }
})
// (2h, formerly a documented limit: a `done` or `yielded` handler under a literal key its pattern covers saw either
// child's outcome)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const literalDoneLimit110 = () => Actor.implement(P110)({
  children: litBeside110(Child.one(F110), Child.one(K110)),
  on: { done: { c0: (cx) => {
    // @ts-expect-error a documented limit: c0's result is typed as f110's or k110's
    const r: number = cx.input.ok ? cx.input.result : 0
    return r === 0 ? [] : []
  } } },
  methods: { go: () => [] }
})
// (2i, decision 301: the refusal at every site children are given, and for modes' cases; a literal no pattern covers
// stays allowed beside one)
const str110 = <S,>(s: S): Record<string, S> => ({ d1: s })
const num110 = <S,>(s: S): Record<number, S> => ({ 1: s })
export const refusedString110 = () =>
  // @ts-expect-error refused (decision 313): any literal beside `string`
  Actor.implement(P110)({ children: Object.assign({ c0: Child.one(F110) }, str110(Child.one(F110))), methods: { go: () => [] } })
export const refusedNumber110 = () =>
  // @ts-expect-error refused (decision 313): the literal 0 beside a number index, read as `${number}`
  Actor.implement(P110)({ children: Object.assign({ 0: Child.one(F110) }, num110(Child.one(F110))), methods: { go: () => [] } })
export const refusedRequestNode110 = () =>
  // @ts-expect-error refused (decision 313): in a request node's children too
  Child.request(F110, { children: litBeside110(Child.one(G110), Child.one(G110)) })
export const refusedInvocation110 = () => Actor.implement(P110)({
  // @ts-expect-error refused (decision 313): in an invocation's children too
  methods: { go: Child.invocation(P110.methods.go, {
    children: litBeside110(Child.one(G110), Child.one(G110))
  }) }
})
export const refusedMode110 = () =>
  // @ts-expect-error refused (decision 313): in a mode's children too
  Child.mode({ children: litBeside110(Child.one(G110), Child.one(G110)) })
export const refusedCases110 = () =>
  // @ts-expect-error refused (decision 313): modes' cases too
  Child.modes(litBeside110(Schema.Number, Schema.String))
// (and, since decision 313, a pattern no literal is covered by too)
export const uncovered110 = () =>
  // @ts-expect-error children: the key `c${string}` is not a string literal
  Actor.implement(P110)({ children: Object.assign({ k: Child.one(G110) }, pat110(Child.one(K110))), methods: { go: () => [] } })

// (3: `ShemProvider.remote` gave evidence for Shem's own functions, which no other process implements: `Timer.Sleep`'s
// made `Fn.client(Timer.Sleep)` compile to a Layer that always failed (Unavailable, "not published"), and a creation's
// (`Actor.create(D)`) was refused when built ("not a list of function definitions"). As `Fn.implement` refuses them,
// each is now a requirement no Layer provides, naming it; the run time refuses them by name.)
export const remoteSleep110 = () =>
  // @ts-expect-error shem.sleep is Shem's own: no other process implements it
  Effect.runPromise(Effect.scoped(Effect.provide(Effect.flatMap(Fn.client(Timer.Sleep), (s) => s({ millis: 1 })), ShemProvider.remote({ functions: [Timer.Sleep] }).pipe(Layer.provideMerge(ShemProvider.memory)))))
const Made110 = Actor.define("made110", { methods: { m: { result: Schema.Number } } })
export const remoteCreation110 = () =>
  // @ts-expect-error create:made110 is a creation: list made110 in actors
  Effect.runPromise(Effect.scoped(Effect.provide(Effect.void, ShemProvider.remote({ functions: [Actor.create(Made110)] }).pipe(Layer.provideMerge(ShemProvider.memory)))))
// (a function implemented elsewhere is still resolved)
export const remoteFunction110 = () =>
  Effect.runPromise(Effect.scoped(Effect.provide(Effect.flatMap(Fn.client(G110), (g) => g(1)), ShemProvider.remote({ functions: [G110] }).pipe(Layer.provideMerge(ShemProvider.memory)))))
