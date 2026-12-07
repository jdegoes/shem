// Adversarial compile-time checks, pass 7: type-safety holes an adversarial
// read found (decision 189). Each expected error below names a wrong program
// that once compiled; each line marked "rejects a correct program" once
// failed to compile. Type-only: every check is inside a function never
// called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn, Harness, Invocation, ShemProvider } from "../src/shem/index.js"
import type { Out } from "../src/shem/index.js"

// 1. Decision 188 refuses a handle widened to `Signature` (`Known<>` looks at
//    its name only), but a handle still holds its signature covariantly: a
//    list of waiting callers of several methods (the case decision 188 names)
//    typed `Fn.Incoming<Approve | Label>` has a union name, which passes, and
//    `succeedFor` then takes boolean | string for an approve caller. A handle
//    whose name stays literal but whose parts are widened passes too.
const Approver = Actor.define("approver7", { methods: {
  approve: { argument: { what: Schema.String }, result: Schema.Boolean },
  label: { argument: { what: Schema.String }, result: Schema.String },
  decide: { argument: { yes: Schema.Boolean } } } })
type Approve = Fn.SignatureOf<typeof Approver.methods.approve>
type Label = Fn.SignatureOf<typeof Approver.methods.label>
type LooseApprove = { readonly name: "approve"; readonly owner: "approver7"; readonly argument: unknown; readonly result: unknown; readonly error: unknown; readonly yields: unknown; readonly receives: unknown }
export const widenedHandles = () => Actor.implement(Approver)({
  methods: {
    approve: Child.invocation(Approver.methods.approve, {}),
    label: Child.invocation(Approver.methods.label, {}),
    decide: ({ serving, succeedFor, failFor }) => {
      // (decision 189: a handle holds its signature invariantly, so neither widening compiles, and a
      // handle typed by several methods at once is refused by the operations)
      // @ts-expect-error handles of approve and of label are not handles of "approve or label"
      const waiting: ReadonlyArray<Fn.Incoming<Approve | Label>> = [...Object.values(serving.approve), ...Object.values(serving.label)]
      // @ts-expect-error approve's handle is not one with its parts widened
      const loose: ReadonlyArray<Fn.Incoming<LooseApprove>> = Object.values(serving.approve)
      return [
        // @ts-expect-error a handle of approve or label: an approve caller (Boolean) may be ended with a string
        ...waiting.map((h) => succeedFor(h, "not a boolean")),
        ...loose.map((h) => succeedFor(h, "not a boolean")),
        ...loose.map((h) => failFor(h, "boom"))]
    }
  }
})

// 2. Decision 188 makes `Fn.toolkit`'s handlers require the method tools'
//    actor types, but as `ActorEvidence<owner, any>`: evidence for any
//    definition of that name meets it, so hosting another "clock7" (whose
//    wait takes { n } and answers a number) satisfies a toolkit built from
//    Clock's wait. The handlers do not check the definition at runtime
//    either (`Actor.attach` does, through `sameDefinition`).
const Clock = Actor.define("clock7", { methods: { wait: { result: Schema.String } } })
const Clock2 = Actor.define("clock7", { methods: { wait: { argument: { n: Schema.Number }, result: Schema.Number } } })
const clock2 = Actor.implement(Clock2)({ methods: { wait: ({ succeed, argument }) => [succeed(argument.n)] } })
export const toolkitOtherDefinition = (clock: Actor.Id<"clock7", typeof Clock>) => {
  const handlers = Fn.toolkit(Actor.tool(Clock.methods.wait, { to: clock })).handlers
  // @ts-expect-error the clock7 hosted is Clock2's, not the Clock the tool calls
  const layer: Layer.Layer<never, never, ShemProvider.ShemProvider> = handlers.pipe(Layer.provide(ShemProvider.host(clock2)))
  return layer
}

// 3. Decision 188 routes `client` requests by signature in the types
//    (`SlotFor`/`Same`), but the runtime (`clientFor`'s `find`) still routes
//    by owner and name, to the first such child: with children for B1's m and
//    B2's m (one name, two signatures), the types send the request below to
//    m2 (B2's), while the runtime calls m1, encoding { s } with B1's Schema
//    ({ n: number }); m2's `done` never runs. The same holds for functions.
const B1 = Actor.define("b7", { methods: { m: { argument: { n: Schema.Number }, result: Schema.Number } } })
const B2 = Actor.define("b7", { methods: { m: { argument: { s: Schema.String }, result: Schema.String } } })
const P1 = Fn.define("price7", { argument: { item: Schema.String }, result: Schema.Number })
const P2 = Fn.define("price7", { argument: { sku: Schema.Number }, result: Schema.Number })
const Root3 = Actor.define("root7c", { methods: { go: { result: Schema.String } } })
export const routedByNameAtRuntime = () => Actor.implement(Root3)({
  methods: {
    go: Child.invocation(Root3.methods.go, {
      children: { m1: Child.one(B1.methods.m), m2: Child.one(B2.methods.m), p1: Child.one(P1), p2: Child.one(P2) },
      on: {
        start: ({ client }) => {
          // (decision 193: such children are refused when the node is built, a check in the types
          // being undecidable in generic helpers; each request below then goes to its own child)
          const toActor: Out = client(Actor.upsert(B2)()).m({ s: "x" })
          const toFunction: Out = client(P2)({ sku: 1 })
          return [toActor, toFunction]
        },
        done: { m2: ({ input, succeed }) => [succeed(input.ok ? input.result : "")] }
      }
    })
  }
})

// 4. `Invocation.attach(D)` takes any receipt whose signature is assignable
//    to one of D's methods' and types the call by the receipt's, not D's: a
//    receipt of Narrow's get (decoded with `receiptSchema`) attached through
//    Wide (the "r7" available here, whose get answers any number) is typed
//    as answering only 1.
const Wide = Actor.define("r7", { methods: { get: { result: Schema.Number } } })
const Narrow = Actor.define("r7", { methods: { get: { result: Schema.Literal(1) } } })
export const receiptOfAnotherDefinition = (stored: unknown) => Effect.gen(function* () {
  const receipt = yield* Schema.decodeUnknownEffect(Invocation.receiptSchema(Narrow.methods.get))(stored)
  const call = yield* Invocation.attach(Wide)(receipt)
  // @ts-expect-error Wide's get answers any number, not only 1
  const one: Effect.Effect<1> = call
  return one
})

// 5. `host`'s `OneEach` compares names with `extends`: a name known only at
//    runtime (`string`) first, then any literal name "extends" it, so it is
//    called hosted twice; in the other order it passes. (Decision 188 skips
//    such names for tool lists; memory and Cluster check hosting at runtime.)
export const hostNamedAtRuntime = (name: string) => [
  ShemProvider.host(Harness.native(), Harness.native({ as: Harness.named(name) })),   // accepted
  // rejects a correct program: the same two harnesses, in the other order
  ShemProvider.host(Harness.native({ as: Harness.named(name) }), Harness.native())
]

// 6. An implementation of a definition whose name is a type parameter is not
//    an `ActorImpl<any, any, any, any>` (its `serving`, over
//    `MethodSigs<any>`, has no `get`), so no generic helper can host one:
//    not even `Harness.named`'s, the helper the guide shows for hosting
//    harnesses side by side.
export const hostGenericActor = <const N extends `counter.${string}`>(name: N) => {
  const D = Actor.define(name, { methods: { get: { result: Schema.Number } } })
  // rejects a correct program: hosting an implementation of D
  return ShemProvider.host(Actor.implement(D)({ methods: { get: ({ succeed }) => [succeed(1)] } }))
}
// rejects a correct program: hosting a native harness under a generic name
export const hostGenericHarness = <const N extends `reviewer.${string}`>(name: N) => ShemProvider.host(Harness.native({ as: Harness.named(name) }))

// 7. Decision 188 lets a generic helper call `Fn.define`, but its result is
//    `Reserved<N, Fn<…>>`, a conditional type deferred while N is a type
//    parameter: `remote` (and `publish`) then provide
//    `FnAvailableOfDef<Reserved<…>>`, which does not discharge the
//    `Fn.Available` the client needs.
export const remoteGenericFunction = <const N extends `price.${string}`>(name: N) => {
  const F = Fn.define(name, { result: Schema.Number })
  // rejects a correct program: F's client, provided by `remote`
  const e: Effect.Effect<number, ShemProvider.Unavailable, ShemProvider.ShemProvider> = Effect.provide(Effect.flatMap(Fn.client(F), (c) => c()), ShemProvider.remote({ functions: [F] }))
  return e
}

// 8. Nor can a generic helper implement the function it defines:
//    `Fn.Implementation<Sg, Env>` is `Call<Sg> extends Effect<infer A, infer E> ? …`,
//    and `Call` distributes over `Sg` (`Sg extends Signature ? …`), so with
//    N a type parameter it stays deferred and no implementation fits.
export const implementGenericFunction = <const N extends `price.${string}`>(name: N) => {
  const F = Fn.define(name, { result: Schema.Number })
  // rejects a correct program: a function answering 1
  return Fn.implement(F)(() => Effect.succeed(1))
}
