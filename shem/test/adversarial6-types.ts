// Adversarial compile-time checks, pass 6: type-safety holes an adversarial
// read found (decision 188). Each expected error below names a wrong program
// that once compiled; each line marked "rejects a correct program" once
// failed to compile. Type-only: every check is inside a function never
// called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider } from "../src/shem/index.js"
import type { Out } from "../src/shem/index.js"

// 1. A signature holds its whole spec invariantly (decision 187), so two
//    definitions of one function that differ only in what the runtime
//    ignores (a description, `meta`, fields written as a Struct, a void
//    result written out) are unrelated: evidence for one does not serve the
//    other, though `fingerprint` (what `remote` and `Actor.Available`'s
//    runtime check compare) calls them the same, and `Fn.implement` provides
//    by name. Before decision 187 these compiled.
const Price1 = Fn.define("price6", { argument: { item: Schema.String }, result: Schema.Number })
const PriceDoc = Fn.define("price6", { description: "The price of an item", argument: { item: Schema.String }, result: Schema.Number })
const PriceStruct = Fn.define("price6", { argument: Schema.Struct({ item: Schema.String }), result: Schema.Number })
const Ping = Fn.define("ping6", {})
const PingVoid = Fn.define("ping6", { result: Schema.Void })
const Acct = Actor.define("acct6", { methods: { get: { result: Schema.Number } } })
const AcctDoc = Actor.define("acct6", { methods: { get: { description: "The balance", result: Schema.Number } } })
const acctDoc = Actor.implement(AcctDoc)({ methods: { get: ({ succeed }) => [succeed(1)] } })
export const sameSignatureOtherSpelling = () => {
  const price = Effect.flatMap(Fn.client(Price1), (c) => c({ item: "x" }))
  // rejects a correct program: a description is documentation, not signature
  const a: Effect.Effect<number> = Effect.provide(price, Fn.implement(PriceDoc)(({ item }) => Effect.succeed(item.length)))
  // rejects a correct program: named fields are shorthand for a Struct
  const b: Effect.Effect<number> = Effect.provide(price, Fn.implement(PriceStruct)(({ item }) => Effect.succeed(item.length)))
  // rejects a correct program: an omitted result is void
  const c: Effect.Effect<void> = Effect.provide(Effect.flatMap(Fn.client(Ping), (p) => p()), Fn.implement(PingVoid)(() => Effect.void))
  // rejects a correct program: AcctDoc's get is Acct's, documented
  const d: Effect.Effect<unknown> = Effect.provide(Actor.client(Acct)(), ShemProvider.host(acctDoc).pipe(Layer.provideMerge(ShemProvider.memory)))
  return [a, b, c, d]
}

// 2. `Fn.define` checks its name with `N & NotReserved<N>`, which stays
//    unresolved for a generic N, so no generic helper can define a function,
//    even one whose names cannot be reserved (`Actor.define` has no such
//    problem; `Harness.named` is such a helper).
// rejects a correct program: "price.…" is never "shem.…" or "create:…"
export const defineNamed = <const N extends `price.${string}`>(name: N) => Fn.define(name, { result: Schema.Number })

// 3. `Actor.tool(m, { to, name })` with `name: N | undefined` types the
//    tool's name as N, but `methodTool` uses `options.name ?? method.name`:
//    with `name` undefined the tool is named "wait", while its type (and
//    `Fn.toolkit`'s `toolkit.tools`, keyed by it) says "x".
const Clock = Actor.define("clock6", { methods: { wait: { result: Schema.String } } })
export const maybeNamedTool = (clock: Actor.Id<"clock6", typeof Clock>, name: "x" | undefined) => {
  // @ts-expect-error the name is "x" or, when none is given, the method's ("wait")
  const n: "x" = Actor.tool(Clock.methods.wait, { to: clock, name }).name
  return n
}

// 4. Decision 187 checks a name known only at runtime when the list is
//    built, but only a bare `string` is skipped: a name that is a template
//    literal or a union of literals is still compared, and is called a
//    duplicate of a later name it merely might equal.
const ToolPrice = Fn.define("tool_price6", { argument: { item: Schema.String }, result: Schema.Number })
export const partlyKnownToolNames = (clock: Actor.Id<"clock6", typeof Clock>, suffix: string, ab: "a" | "b") => [
  // rejects a correct program: `tool_${suffix}` is "tool_price6" only if suffix is "price6"
  Fn.toolkit(Actor.tool(Clock.methods.wait, { to: clock, name: `tool_${suffix}` }), ToolPrice),
  // rejects a correct program: names differ when ab is "b" (and the runtime checks)
  Fn.toolkit(Actor.tool(Clock.methods.wait, { to: clock, name: ab }), Actor.tool(Clock.methods.wait, { to: clock, name: "a" }))
]

// 5. `client(id).m(…)` and `client(F)(…)` route a request to the child whose
//    target has the same owner and name (`SlotFor`), not the same
//    signature, but type the argument by the id's definition (or by F):
//    a request typed by one definition goes to a child built for another
//    definition of that name, which encodes the argument with its own
//    Schema (`call` on the same child is checked against the child's).
const B1 = Actor.define("b6", { methods: { m: { argument: { n: Schema.Number }, result: Schema.Number } } })
const B2 = Actor.define("b6", { methods: { m: { argument: { s: Schema.String }, result: Schema.String } } })
const PriceSku = Fn.define("price6", { argument: { sku: Schema.Number }, result: Schema.Number })
const Root5 = Actor.define("root6e", { methods: { go: { result: Schema.Number } } })
export const routedByNameOnly = () => Actor.implement(Root5)({
  methods: {
    go: Child.invocation(Root5.methods.go, {
      children: { m: Child.one(B1.methods.m), p: Child.one(Price1) },
      on: {
        start: ({ client }) => {
          // @ts-expect-error child m requests B1's m (argument { n: number }); B2's m is another method
          const toActor: Out = client(Actor.upsert(B2)()).m({ s: "not a number" })
          // @ts-expect-error child p requests Price1 (argument { item }); PriceSku is another function
          const toFunction: Out = client(PriceSku)({ sku: 1 })
          return [toActor, toFunction]
        },
        done: { m: ({ input, succeed }) => [succeed(input.ok ? input.result : 0)] }
      }
    })
  }
})

// 6. A handle holds its signature covariantly (`[SIG]: Sg`), but the
//    signature says what may be sent through it (the result, error and
//    elements `succeedFor`, `failFor`, `emitFor` and `send` accept). Widened
//    to `Fn.Incoming<Fn.Signature>` (a helper's parameter, a list of waiting
//    callers of several methods) it accepts anything: below, a string ends
//    a Boolean method, and one that cannot fail fails.
const Approver = Actor.define("approver6", { methods: {
  approve: { argument: { what: Schema.String }, result: Schema.Boolean },
  decide: { argument: { yes: Schema.Boolean } } } })
export const widenedHandle = () => Actor.implement(Approver)({
  methods: {
    approve: Child.invocation(Approver.methods.approve, {}),
    decide: ({ serving, succeedFor, failFor }) => {
      // (decision 189: a handle holds its signature invariantly, so widening it is refused too)
      // @ts-expect-error approve's handles are not handles of every signature
      const waiting: ReadonlyArray<Fn.Incoming<Fn.Signature>> = Object.values(serving.approve)
      return [
        // @ts-expect-error a handle widened to Signature says nothing of approve's result (Boolean)
        ...waiting.map((h) => succeedFor(h, "not a boolean")),
        // @ts-expect-error ... nor of its error (it cannot fail)
        ...waiting.map((h) => failFor(h, "boom"))]
    }
  }
})

// 7. `ShemProvider.host(a, b)` with two implementations of one actor type
//    provides `Actor.Available` for both definitions, but the provider
//    hosts only the first (`if (hosted.has(name)) return`), while the
//    Layer's evidence is the last (`Context.add` replaces it): so the
//    runtime check (`sameDefinition`) passes for S2, whose calls then run
//    S1's implementation (here: a number where a string is typed).
const S1 = Actor.define("same6", { methods: { m: { result: Schema.Number } } })
const S2 = Actor.define("same6", { methods: { m: { result: Schema.String } } })
const s1 = Actor.implement(S1)({ methods: { m: ({ succeed }) => [succeed(1)] } })
const s2 = Actor.implement(S2)({ methods: { m: ({ succeed }) => [succeed("one")] } })
export const twoImplementationsOneType = () => {
  // (decision 191: hosting a type twice is a requirement no Layer provides, so the error is where it runs)
  const env = ShemProvider.host(s1, s2)
  // @ts-expect-error one actor type, two implementations: only s1 is hosted, yet S2 is "available"
  const run: Effect.Effect<string, never, ShemProvider.ShemProvider> = Effect.provide(Effect.flatMap(Actor.client(S2)(), (c) => c.m()), env)
  return run
}

// 8. `Fn.toolkit`'s handlers call a method tool's actor through the
//    provider (`provider.start(to.actor, …)`), but its Layer requires only
//    `ShemProvider`, not `Actor.Available` for the actor type, as
//    `Actor.attach(Clock)(id)` does for the same call from Effect code: with
//    clock6 hosted nowhere it compiles, and the memory provider's `start`
//    throws ("no implementation of clock6 is hosted") on the first tool call.
export const toolkitWithoutActor = (clock: Actor.Id<"clock6", typeof Clock>) => {
  // @ts-expect-error the toolkit calls clock6, which must be available
  const handlers: Layer.Layer<never, never, ShemProvider.ShemProvider> = Fn.toolkit(Actor.tool(Clock.methods.wait, { to: clock })).handlers
  return handlers
}
