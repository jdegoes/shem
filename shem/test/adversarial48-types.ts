// Adversarial compile-time checks, pass 48: type-safety holes an adversarial read found (decision 230).
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Timer } from "../src/shem/index.js"

// 1. (Over-tight.) `Fn.toolkit`'s handlers always require `ShemProvider` (tools.ts, `toolkit`'s result type), but
//    only a method tool reads it (`yield* ShemProvider` is in the method-tool branch); a function tool calls its
//    client, which needs only `Fn.Available` (as `Fn.client` and `Mcp.serve` type it). Plain Shem functions as
//    Effect AI tools, run with their implementations and no provider, are refused.
const Price48 = Fn.define("price48", { argument: { item: Schema.String }, result: Schema.Number })
const price48 = Fn.implement(Price48)(({ item }) => Effect.succeed(item.length))
export const functionToolkitRequiresNoProvider = () => {
  const { toolkit, handlers } = Fn.toolkit(Price48)
  // rejects a correct program: function tools need their implementations only, not a provider
  const tools: Effect.Effect<unknown> = Effect.provide(toolkit, Layer.provide(handlers, price48))
  return tools
}

// 2. `Fn.define` refuses Shem's own names (`shem.…`, `create:…`, decision 183), but `Fn.implement` takes Shem's
//    own definitions: `Timer.Sleep` (kind "core") and `Actor.create(D)` (kind "create", a `Fn` whose runtime
//    `kind` is "function", so `implement`'s runtime check passes). Every host answers those requests itself
//    (host.ts `core`: `shem.sleep` and `create:…`; launch.ts's executor tries `coreFunctions` first), so the
//    implementation never runs for an actor's request: a test "speeding up" its timers, or faking creation,
//    compiles and is silently ignored.
const Counter48 = Actor.define("counter48", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
export const implementShemsOwn = () => [
  // @ts-expect-error Timer.Sleep is Shem's own: every host answers it, so this implementation never runs
  Fn.implement(Timer.Sleep)(() => Effect.void),
  // @ts-expect-error a creation is Shem's own: every host answers it, so this implementation never runs
  Fn.implement(Actor.create(Counter48))(() => Effect.succeed(Actor.idFor(Counter48)({ start: 0 })))
]

// 3. `ShemProvider.host(a, b)` refuses two implementations of one actor type (decision 191: a requirement no
//    Layer provides), but two `host` Layers merged, each with one implementation of the same definition, compile,
//    and the provider keeps the first it builds and silently drops the other (launch.ts, memory's `host`: "hosted
//    once (a Layer built twice)" returns when the definition matches; Cluster likewise). Which one runs depends on
//    build order. (Not decidable statically: a Layer's output is a union, which keeps one copy of the evidence.
//    A runtime refusal of a second, different implementation object would replace this check; this line then
//    stays as a plain, compiling line.)
const Twice48 = Actor.define("twice48", { methods: { go: { result: Schema.Number } } })
const twiceA48 = Actor.implement(Twice48)({ methods: { go: ({ succeed }) => [succeed(1)] } })
const twiceB48 = Actor.implement(Twice48)({ methods: { go: ({ succeed }) => [succeed(2)] } })
export const twoHostsOneType = () => {
  // (decision 230: refused when the Layer is built, a runtime refusal; this line compiles)
  const env: Layer.Layer<Actor.Available<"twice48", typeof Twice48>, never, ShemProvider.ShemProvider> = Layer.mergeAll(ShemProvider.host(twiceA48), ShemProvider.host(twiceB48))
  return env
}
