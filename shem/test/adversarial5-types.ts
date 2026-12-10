// Adversarial compile-time checks, pass 5: type-safety holes an adversarial
// read found (decision 187). Each expected error below names a wrong
// program that once compiled; each line marked "rejects a correct program"
// once failed to compile. Type-only: every check is inside a function never
// called.
import { Effect, Layer, Schema, Exit } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, ShemProvider, Call, Method, Mode } from "../src/shem/index.js"
import type { Many, One } from "../src/shem/internal/node.js"

const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number })

// 1. A state Schema whose values include undefined (but not null) needs an
//    `init`, and `init` may return undefined; but every provider stores
//    `init?.(argument) ?? null`, so the state starts as null, which the
//    Schema does not admit: the handler sees null, and the turn crashes when
//    the state is encoded ("Expected number | undefined").
const Root1 = Actor.define("root5a", { methods: { go: { result: Schema.Number } } })
export const initUndefined = () => Actor.implement(Root1)({
  state: Schema.UndefinedOr(Schema.Number),
  // (fixed at runtime, decision 187: init's value is kept as it is, undefined included) init's undefined is stored as null (`init?.(…) ?? null`), which the state Schema does not admit
  methods: { go: ({ state, succeed }) => [succeed(state ?? 0)] },
  on: { start: () => ({ state: undefined }) }
})

// 2. A `Mode.make` without `result` may `succeed()` (Optional<never> is []),
//    and its parent's `done` hears `ok: true`, but typed `result: never`, so
//    the result can be used as anything (here the state, a number). At
//    runtime the outcome has no result: the state becomes undefined and the
//    turn crashes ("Expected number").
const Root2 = Actor.define("root5b", { methods: { go: { result: Schema.Number }, poke: {} } })
export const modeEndsWithoutResult = () => Actor.implement(Root2)({
  state: Schema.Number, modes: { x: Mode.make({ on: { start: ({ succeed }) => [succeed()] } }) },
  on: { start: () => ({ state: 0 }),
    response: {
      // @ts-expect-error a mode without a result ends with none: its outcome's result is not a number
      x: ({ response }) => (Exit.isSuccess(response) ? { state: response.value } : undefined)
    }
  },
  methods: { go: ({ state, succeed }) => [succeed(state)], poke: ({ enter }) => [enter("x")] }
})

// 3. A message client given a message written as a literal (no phantom
//    signature: `Actor.messages(D)` is not the only way to build a value of
//    `Message<Sg>`) infers the bare `Signature`, so every call is typed
//    `Channel<unknown, …>`: an Effect-answering method is run as a Channel
//    (it dies, as in pass 3's union case), and its Effect is refused.
const Ticker3 = Actor.define("ticker5", { methods: { next: { result: Schema.Number }, add: { argument: { by: Schema.Number }, result: Schema.Number } } })
export const literalMessage = (client: Actor.MessageClient<Actor.MessageOf<typeof Ticker3>>) => {
  // @ts-expect-error next answers an Effect, not a Channel
  const wrong = Ch.runCollect(client({ _tag: "next", argument: undefined }))
  // rejects a correct program: add answers Effect<number>
  const right: Effect.Effect<number> = client({ _tag: "add", argument: { by: 1 } })
  return [wrong, right]
}

// 4. Handles are structural (`{ id }` plus optional phantoms), so any object
//    with an id is a handle of every signature: `succeedFor` / `emitFor` /
//    `failFor` infer `Q = Signature` and take anything. Keeping a waiting
//    caller in state (the only Schema one can write for it is `{ id }`)
//    silently turns every later `…For` on it unchecked: here a string ends a
//    Boolean method, a method that yields nothing yields, and one that
//    cannot fail fails.
const Approver4 = Actor.define("approver5", { methods: {
  approve: { argument: { what: Schema.String }, result: Schema.Boolean },
  decide: { argument: { yes: Schema.Boolean } } } })
export const plainHandle = () => Actor.implement(Approver4)({
  state: Schema.NullOr(Schema.Struct({ id: Schema.String })),
  methods: {
    approve: Method.implement(Approver4.methods.approve)({}),
    decide: ({ state, succeedFor, emitFor, failFor }) => state === null ? [] : [
      // @ts-expect-error approve's result is a boolean (an { id } is no typed handle)
      succeedFor(state, "not a boolean"),
      // @ts-expect-error ... it yields nothing
      emitFor(state, 42),
      // @ts-expect-error ... and it cannot fail
      failFor(state, "boom")
    ]
  }
})

// 5. A tool whose name is not a literal (`name: string`, computed) makes
//    every later tool in the list a "duplicate" (`DuplicateName`: "price"
//    extends string), and a `name` that may be undefined matches no
//    `Actor.tool` overload, though `methodTool` reads `options.name ?? method.name`
//    (rejects correct programs; the runtime checks names anyway).
const Clock5 = Actor.define("clock5", { methods: { wait: { result: Schema.String } } })
export const computedToolName = (clock: Actor.Id<"clock5", typeof Clock5>, name: string, maybe: string | undefined) => [
  // rejects a correct program: names differ at runtime ("price" and whatever `name` is)
  Fn.toolkit(Actor.tool(Clock5.methods.wait, { to: clock, name }), Price),
  // rejects a correct program: no name means the method's
  Actor.tool(Clock5.methods.wait, { to: clock, name: maybe })
]

// 6. `call` starts any `one` / `many` child (`CallableChildren` does not ask
//    its role), so a child that is an invocation node or a mode (or a
//    Schema, which `Call.one` / `Call.many` also accept) is "called":
//    the engine opens a request to its target. For the invocation node the
//    request's callee then answers itself (its `succeed(5)` reaches `done`;
//    the real method's 99 is lost); a mode has no target and the turn crashes
//    ("Cannot read properties of undefined (reading 'name')").
const Other6 = Actor.define("other5", { methods: { x: { result: Schema.Number } } })
const Root6 = Actor.define("root5f", { methods: { go: { result: Schema.Number } } })
// (Since pass 77, `Call.one` and `Call.many` refuse such children themselves, in the types and when built; the
// slots below are typed by hand, so `call` is still checked against them.)
const invNode6 = Method.implement(Other6.methods.x)({ on: { start: ({ succeed }) => [succeed(5)] } })
const modeNode6 = Mode.make({})
export const notARequestSlots = () => [
  // @ts-expect-error an invocation node in a `Call.one` would never start (pass 77)
  Call.one(invNode6),
  // @ts-expect-error a mode in a `Call.one` would never start (pass 77)
  Call.one(modeNode6),
  // @ts-expect-error an inline Schema mode in a `Call.many` would never start (pass 77)
  Call.many(Schema.Number)
]
export const callNotARequest = (other: Actor.Id<"other5", typeof Other6>) => Actor.implement(Root6)({
  calls: {
    inv: { kind: "one", def: invNode6, required: false } as unknown as One<typeof invNode6, false>,
    m: { kind: "one", def: modeNode6, required: false } as unknown as One<typeof modeNode6, false>,
    n: { kind: "many", def: modeNode6 } as unknown as Many<typeof modeNode6>
  },
  on: {
    start: ({ request }) => [
      // @ts-expect-error inv is an invocation node (it handles invocations of other5.x), not a request
      request.inv(undefined, other),
      // @ts-expect-error m is a mode: there is nothing to call
      request.m(),
      // @ts-expect-error ... nor in an inline Schema mode
      request.n(5)
    ]
  },
  methods: { go: ({ succeed }) => [succeed(1)] }
})

// 8. (Found while fixing 7.) Two definitions of one name that differ only in
//    a method's error passed for each other: a signature's spec reached its
//    parts only through conditional types, which TypeScript's variance
//    shortcut called unrelated, so evidence for one served the other.
const Same1 = Actor.define("same5", { methods: { m: { result: Schema.Literal("x") } } })
const Same3 = Actor.define("same5", { methods: { m: { result: Schema.Literal("x"), error: Schema.String } } })
const same3 = Actor.implement(Same3)({ methods: { m: ({ fail }) => [fail("boom")] } })
export const sameNameOtherError = () => {
  // @ts-expect-error evidence for Same3 is not evidence for Same1 (their m fail differently)
  const run: Effect.Effect<unknown> = Effect.provide(Actor.client(Same1)().m(), ShemProvider.host(same3).pipe(Layer.provideMerge(ShemProvider.memory)))
  return run
}
