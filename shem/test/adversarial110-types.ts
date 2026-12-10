// Adversarial compile-time checks, pass 110 (a type-safety review): pass 109's `SlotFor` / `Route` (internal/node.ts)
// and the places the type generators do not reach. Type-only: every check is inside a function never called. A plain
// line that errors is a correct program the types reject; a `@ts-expect-error` line, a wrong program they accept, or a
// correct one they reject at a documented limit.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Timer, Call, Method, Mode } from "../src/shem/index.js"

const F110 = Fn.define("f110", { argument: Schema.Number, result: Schema.Number, emits: Schema.Number })
const K110 = Fn.define("k110", { argument: Schema.String, result: Schema.String, emits: Schema.String })
const G110 = Fn.define("g110", { argument: Schema.Number, result: Schema.Number })
const P110 = Actor.define("p110", { methods: { go: { argument: Schema.Number } } })
const Q110 = Actor.define("q110", { methods: { m: { argument: Schema.Number, result: Schema.Number } } })
const pat110 = <S,>(s: S): Record<`c${string}`, S> => ({ c1: s })

// (1: a function declared only in a linked slot, a modes case or one member of a slot typed as a union could not be
// triggered: pass 109's `Declares` read slots through `SlotSig`, which leaves out linked children, modes and union
// members, so `Route` gave `NotInChildren`, which has no `trigger`. Each is a requirement (`RequestsOf` reads every member and
// case, and `host` asks for its Layer), and the run time sends the triggered request.)
// (Since decision 380 a trigger names its call, as a request does, and takes the calls a request takes: one call of
// one definition, surely there, not linked. A linked call starts with its machine and a mode is entered, so neither is
// triggered; and a member of a call typed as a union is the very hole decision 380 closes: the slot holds one member
// at run time, the host registers only that one, and a trigger of the other went to a function never registered.)
export const linkedDeclaredTrigger110 = () => Actor.implement(P110)({
  calls: { f: Call.linked(F110) }, startWith: { f: () => 1 },
  // @ts-expect-error f is a linked call: it starts with its machine, it is not triggered (decision 380)
  on: { start: (cx) => [cx.trigger.f(1)] }, methods: { go: () => [] }
})
export const modesDeclaredTrigger110 = () => Actor.implement(P110)({
  modes: { x: F110 },
  // @ts-expect-error x is a mode, entered, not a call: declare F110 under calls (Call.one(F110)) to trigger it
  on: { start: (cx) => [cx.trigger.x(1)] }, methods: { go: () => [] }
})
export const memberDeclaredTrigger110 = (c: boolean) => Actor.implement(P110)({
  calls: { f: Call.one(c ? F110 : G110) },
  // @ts-expect-error the slot may hold g110's request or f110's: no one call to trigger (decision 380)
  on: { start: (cx) => [cx.trigger.f(1)] }, methods: { go: () => [] }
})
// (awaiting it is refused there too: a call whose slot is typed as a union of functions is not requested)
export const memberDeclaredAwaited110 = (c: boolean) => Actor.implement(P110)({
  calls: { f: Call.one(c ? F110 : G110) },
  // @ts-expect-error the slot may hold g110's request or f110's: request.f is not offered
  on: { start: (cx) => [cx.request.f(1)] }, methods: { go: () => [] }
})
// (and a function declared nowhere is still refused: no call names it)
export const undeclaredTrigger110 = () => Actor.implement(P110)({
  calls: { f: Call.linked(F110) }, startWith: { f: () => 1 },
  // @ts-expect-error no call g: declare G110 so it is a requirement, and trigger.g names it
  on: { start: (cx) => [cx.trigger.g(1)] }, methods: { go: () => [] }
})
// (the same for an id typed without its definition: `RefFromSlots` offered only the methods a slot surely awaits, so a
// method only an optional or linked slot declares was no property of `request(id)`, not even to trigger. Since
// decision 380 the call names the method, and the id, typed or bare, only its actor: an optional or linked call is
// refused as above, one surely there takes the bare id.)
declare const bare110: Actor.Id<"q110">
export const bareOptionalTrigger110 = (c: boolean) => Actor.implement(P110)({
  calls: { ...(c ? { m: Call.one(Q110.methods.m) } : {}), g: Call.one(G110) },
  // @ts-expect-error the optional call m may be absent: no trigger.m (decision 380)
  on: { start: (cx) => [cx.trigger.m(1, bare110)] }, methods: { go: () => [] }
})
export const bareLinkedTrigger110 = () => Actor.implement(P110)({
  calls: { m: Call.linked(Q110.methods.m) }, startWith: { m: () => ({ to: Actor.idFor(Q110)(), argument: 1 }) },
  // @ts-expect-error m is a linked call: it starts with its machine, it is not triggered (decision 380)
  on: { start: (cx) => [cx.trigger.m(1, bare110)] }, methods: { go: () => [] }
})
export const bareSureTrigger110 = () => Actor.implement(P110)({
  calls: { m: Call.one(Q110.methods.m) },
  on: { start: (cx) => [cx.trigger.m(1, bare110)] }, methods: { go: () => [] }
})
export const bareOptionalAwaited110 = (c: boolean) => Actor.implement(P110)({
  calls: { ...(c ? { m: Call.one(Q110.methods.m) } : {}), g: Call.one(G110) },
  // @ts-expect-error the optional slot may be absent: only trigger
  on: { start: (cx) => [cx.request.m(1, bare110)] }, methods: { go: () => [] }
})

// (2: a literal key that a pattern beside it covers, `c0` beside `` `c${string}` ``, holding another child than the
// pattern's: every reading of the children walked `keyof S` (or a union of keys), in which the pattern absorbs the
// literals it matches, so `c0` was read as the pattern's slot. Pass 109 fixed `request(F)` only, for the same child.
// Decision 301 refuses such children, whether or not the literal holds the pattern's child, in place of the machinery
// these holes led to: each program below, once a hole, a guard or a limit, is refused where its children are given.)
const litBeside110 = <A, B>(a: A, b: B): { c0: A } & Record<`c${string}`, B> => Object.assign({ c0: a }, pat110(b)) as never
const kL110 = Fn.implement(K110)((s) => Effect.succeed(s) as never)
// (2a) its function was no requirement: `host` built without f110's Layer, and the call was a defect, "no implementation of f110"
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
const requiresImpl110 = Actor.implement(P110)({
  calls: litBeside110(Call.one(F110), Call.one(K110)),
  // (no request to c0: in such a record TypeScript types `c0` as both slots at once, so its call takes `never`)
  methods: { go: () => [] }
})
export const literalRequired110 = () =>
  Effect.runPromise(Effect.scoped(Effect.provide(Actor.client(P110)().go(1), ShemProvider.host(requiresImpl110).pipe(Layer.provide(kL110), Layer.provideMerge(ShemProvider.memory)))))
// (2b) its `response` and `emitted` handlers (were `done`, `yielded`) saw the pattern's child: a string result and elements, where c0 ends with and
// emits numbers.
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const literalDone110 = () => Actor.implement(P110)({
  calls: litBeside110(Call.one(F110), Call.one(K110)),
  on: {
    response: { c0: (cx) => {
      const r: string = Exit.isSuccess(cx.response) ? cx.response.value : ""
      return r === "" ? [] : []
    } },
    emitted: { c0: (cx) => {
      const v: string = cx.element
      return v === "" ? [] : []
    } }
  },
  methods: { go: () => [] }
})
// (2c-2e, a modes slot beside a call under one children record, called or entered, are gone: since decision 373 modes
// are no call, but the machine's own `modes` table; a literal case beside a pattern there is refused below, 2i)
// (2f) what its child uses was not asked of the actor: `provided.cfg` was undefined when c0's node ran
declare const cfg110: Fn.Token<{ readonly k: number }>
const usesF110 = Call.one(Call.handled(F110, { uses: { cfg: cfg110 }, on: { start: ({ provided }) => { provided.cfg.k.toFixed(); return [] } } }))
export const literalUses110 = () =>
  // @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
  Actor.implement(P110)({ calls: litBeside110(usesF110, Call.one(K110)), methods: { go: () => [] } })
export const literalUsesProvided110 = () =>
  // @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
  Actor.implement(P110)({ calls: litBeside110(usesF110, Call.one(K110)), provides: () => ({ cfg: { k: 1 } }), methods: { go: () => [] } })
// (2g) the pattern's own keys keep the pattern's child (c0, typed as both slots at once, takes `never`: not called)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const patternKeyCalled110 = () => Actor.implement(P110)({
  calls: litBeside110(Call.one(F110), Call.one(K110)),
  on: { start: (cx) => [cx.request.c1("x")] }, methods: { go: () => [] }
})
// (2h, formerly a documented limit: a `done` or `yielded` handler under a literal key its pattern covers saw either
// child's outcome)
// @ts-expect-error refused (decision 313): a literal key beside a pattern key that covers it
export const literalDoneLimit110 = () => Actor.implement(P110)({
  calls: litBeside110(Call.one(F110), Call.one(K110)),
  on: { response: { c0: (cx) => {
    // @ts-expect-error a documented limit: c0's result is typed as f110's or k110's
    const r: number = Exit.isSuccess(cx.response) ? cx.response.value : 0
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
  Actor.implement(P110)({ calls: Object.assign({ c0: Call.one(F110) }, str110(Call.one(F110))), methods: { go: () => [] } })
export const refusedNumber110 = () =>
  // @ts-expect-error refused (decision 313): the literal 0 beside a number index, read as `${number}`
  Actor.implement(P110)({ calls: Object.assign({ 0: Call.one(F110) }, num110(Call.one(F110))), methods: { go: () => [] } })
export const refusedRequestNode110 = () =>
  // @ts-expect-error refused (decision 313): in a request node's children too
  Call.handled(F110, { calls: litBeside110(Call.one(G110), Call.one(G110)) })
export const refusedInvocation110 = () => Actor.implement(P110)({
  // @ts-expect-error refused (decision 313): in an invocation's children too
  methods: { go: Method.implement(P110.methods.go)({
    calls: litBeside110(Call.one(G110), Call.one(G110))
  }) }
})
export const refusedMode110 = () =>
  // @ts-expect-error refused (decision 313): in a mode's children too
  Mode.make({ calls: litBeside110(Call.one(G110), Call.one(G110)) })
export const refusedCases110 = () =>
  // @ts-expect-error refused (decision 313): modes' cases too
  Actor.implement(P110)({ modes: litBeside110(Schema.Number, Schema.String), methods: { go: () => [] } })
// (and, since decision 313, a pattern no literal is covered by too)
export const uncovered110 = () =>
  // @ts-expect-error children: the key `c${string}` is not a string literal
  Actor.implement(P110)({ calls: Object.assign({ k: Call.one(G110) }, pat110(Call.one(K110))), methods: { go: () => [] } })

// (3: `ShemProvider.remote` gave evidence for Shem's own functions, which no other process implements: `Timer.Sleep`'s
// made `Fn.client(Timer.Sleep)` compile to a Layer that always failed (Unavailable, "not registered"), and a creation's
// (`Actor.create(D)`) was refused when built ("not a list of function definitions"). As `Fn.implement` refuses them,
// each is now a requirement no Layer provides, naming it; the run time refuses them by name.)
export const remoteSleep110 = () =>
  // @ts-expect-error shem.sleep is Shem's own: no other process implements it
  Effect.runPromise(Effect.scoped(Effect.provide(Fn.client(Timer.Sleep)({ millis: 1 }), ShemProvider.remote({ functions: [Timer.Sleep] }).pipe(Layer.provideMerge(ShemProvider.memory)))))
const Made110 = Actor.define("made110", { methods: { m: { result: Schema.Number } } })
export const remoteCreation110 = () =>
  // @ts-expect-error create:made110 is a creation: list made110 in actors
  Effect.runPromise(Effect.scoped(Effect.provide(Effect.void, ShemProvider.remote({ functions: [Actor.create(Made110)] }).pipe(Layer.provideMerge(ShemProvider.memory)))))
// (a function implemented elsewhere is still resolved)
export const remoteFunction110 = () =>
  Effect.runPromise(Effect.scoped(Effect.provide(Fn.client(G110)(1), ShemProvider.remote({ functions: [G110] }).pipe(Layer.provideMerge(ShemProvider.memory)))))
