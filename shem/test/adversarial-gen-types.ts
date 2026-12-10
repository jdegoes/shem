// Generated-program compile-time checks: type-safety holes the type-grammar property suite
// (test/properties/types-grammar.ts) found, each minimised by hand. Type-only: every check is inside a
// function never called. A plain line that errors is a correct program the types reject; an unused
// `@ts-expect-error` marks a wrong program that compiles.
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

const Host = Actor.define("genHost", { methods: { z: {} } })
const Price = Fn.define("genPrice", { argument: Schema.Number, result: Schema.Number })

// (1-3, A2: a helper generic over a whole signature passed its argument as `a: Sg["argument"]` to `call`, `enter` of a
// request mode, `request(F)` and a linked child's `startWith`, and each refused it: whether the signature is a union
// or a method is undecided inside the helper (`CallArgs`, `StartOf`, `ClientIn` in internal/node.ts), and no form
// of the argument can be taken there without taking a wrong one for a union or a method. Fixed by naming those
// forms: such a helper takes `...args: Fn.CallArgs<Sg>` and `start: Fn.StartOf<Sg>`, checked where it is used (the
// guide, "Checked at compile time"); `request(F)` with a generic signature is routed by slots TypeScript cannot
// decide, as `request(id)` is, and `call` is the way.)
export const genericCall = <Sg extends Fn.Signature>(f: Fn.Fn<Sg>, ...args: Fn.CallArgs<Sg>) => [
  Actor.implement(Host)({ calls: { s: Call.one(f) }, on: { start: (cx) => [cx.request.s(...args)] }, methods: { z: () => [] } }),
  Actor.implement(Host)({ modes: { x: f }, on: { start: (cx) => [cx.enter("x", ...args)] }, methods: { z: () => [] } })
]
export const genericStartWith = <Sg extends Fn.Signature>(f: Fn.Fn<Sg>, start: Fn.StartOf<Sg>) =>
  Actor.implement(Host)({ calls: { s: Call.linked(f) }, startWith: { s: () => start }, methods: { z: () => [] } })
const Tick = Fn.define("genTick", { result: Schema.Number })
export const genericUsed = () => [
  genericCall(Price, 1), genericCall(Tick), genericStartWith(Price, 2),
  // @ts-expect-error a string where Price takes a number
  genericCall(Price, "one"),
  // @ts-expect-error Price's argument left out
  genericCall(Price),
  // @ts-expect-error a linked Price started with nothing
  genericStartWith(Price, undefined)
]

const A = Actor.define("genA", { methods: { o: { argument: Schema.Number, result: Schema.Number } } })
const B = Actor.define("genB", { methods: { o: { argument: Schema.Number, result: Schema.String } } })
const a = Actor.implement(A)({ methods: { o: (cx) => [cx.succeed(cx.argument)] } })
const requiresA = Actor.client(A)().o(1)

// (4, A3: `ShemProvider.host` took an implementation relabelled with another definition and provided evidence for the
// definition its brand names (A); the Layer then failed when built. `host` now requires, of an implementation whose
// brand is not its `definition`, what no Layer provides (`Relabelled`, internal/launch.ts); a spread relabelling is
// refused already as a copy, 5.)
export const hostRelabelled = () => [
  // @ts-expect-error a relabelled implementation is no implementation of either definition
  Effect.runPromise(Effect.scoped(Effect.provide(requiresA, ShemProvider.host(Object.assign({}, a, { definition: B })).pipe(Layer.provideMerge(ShemProvider.memory))))),
  // @ts-expect-error nor is a spread one
  Effect.runPromise(Effect.scoped(Effect.provide(requiresA, ShemProvider.host({ ...a, definition: B }).pipe(Layer.provideMerge(ShemProvider.memory)))))
]

// (5, A3: `ShemProvider.host` took a spread copy of an implementation: its type kept the declared brand, while the copy
// loses the non-enumerable symbol `host` checks when built. Implementations now also carry `Implemented`, a declared
// class's private member, which TypeScript drops from a spread's type. The limit, in the guide: `Object.assign({}, a)`
// is typed as an intersection, which keeps it; refused only when built.)
export const hostCopied = () =>
  // @ts-expect-error a spread copy is not what Actor.implement made
  Effect.runPromise(Effect.scoped(Effect.provide(requiresA, ShemProvider.host({ ...a }).pipe(Layer.provideMerge(ShemProvider.memory)))))

// (6, A3: a handler's `request(id)` typed the request by the id's phantom definition and never compared it with the
// id's `actor` (now `IdOfItsDefinition`, internal/node.ts): `{ ...Actor.idFor(A)(), actor: B.name }` is called as A's, though the request goes to B (whose `o`
// answers a string). On TestRuntime the routed request below is lost: no B starts, `response.r` never runs, and the
// invocation stays open. `Actor.fromId(A)` and `TestRuntime.invoke` refuse the same id (`actor` "genB" is not "genA").)
const Caller = Actor.define("genCaller", { methods: { go: { result: Schema.Number } } })
export const forgedId = () => Actor.implement(Caller)({
  methods: {
    go: Method.implement(Caller.methods.go)({
      calls: { r: Call.one(A.methods.o) },
      on: {
        // @ts-expect-error the id names genB's actor, not genA's
        start: (cx) => [cx.request.r(1, { ...Actor.idFor(A)(), actor: B.name })],
        response: { r: (cx) => Exit.isSuccess(cx.response) ? [cx.succeed(cx.response.value + 1)] : [] }
      }
    })
  }
})
