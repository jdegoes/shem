// Adversarial compile-time checks, pass 46: type-safety holes an adversarial read found (decision 228).
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const CliA46 = Actor.define("clia46", { methods: { go: { result: Schema.Number } } })
const CliB46 = Actor.define("clib46", { methods: { go: { result: Schema.Number } } })
const Price46 = Fn.define("price46", { argument: { item: Schema.String }, result: Schema.Number })
declare const envA46: Layer.Layer<ShemProvider.ShemProvider | Actor.Available<"clia46", typeof CliA46>>
declare const envB46: Layer.Layer<ShemProvider.ShemProvider | Actor.Available<"clib46", typeof CliB46>>
declare const envAB46: Layer.Layer<ShemProvider.ShemProvider | Actor.Available<"clia46", typeof CliA46> | Actor.Available<"clib46", typeof CliB46>>

// 1. Decision 227 made an application's entry a `Cli.Made`, whose `layer` is public and typed
//    `Layer<unknown, unknown, never>`. A Layer providing `unknown` provides every service (Cli.ts's own
//    comment: "`Layer<unknown>` would provide every service"; before decision 227 it was typed
//    `Layer<ShemProvider | ActorAvailableOf<Ds[number]>>`). So the application's Layer discharges a
//    function nobody implements, and the program dies with "Service not found: shem/fn/price46".
export const appLayerProvidesEverything = () => {
  const app = Cli.app([CliA46], envA46)
  // @ts-expect-error the application's Layer hosts clia46, and implements no price46
  const price: Effect.Effect<number, unknown> = Effect.provide(Effect.flatMap(Fn.client(Price46), (p) => p({ item: "tea" })), app[Cli.appKey].layer)
  // @ts-expect-error the application's Layer is no implementation of price46
  const layer: Layer.Layer<Fn.AvailableOf<Fn.SignatureOf<typeof Price46>>, unknown> = app[Cli.appKey].layer
  return [price, layer]
}

// 2. `Cli.Made` is said to be "invariant in its actors", but its brand is a method, whose parameter is
//    bivariant, so it is covariant only; and the bare `Cli.App` holds `Made<any>`, which is assignable to
//    every `Made<Ds>`. An application hosting only clia46 is then typed as one of clia46 and clib46
//    (which `Cli.app([...] as ReadonlyArray<A | B>, envA46)` refuses), and any application widened to
//    the bare type narrows back to an application of any actors, with no cast.
export const typedAppNotChecked = () => {
  const a = Cli.app([CliA46], envA46)
  // @ts-expect-error a's Layer hosts no clib46
  const wider: Cli.App<ReadonlyArray<typeof CliA46 | typeof CliB46>> = a
  const bare: Cli.App = Cli.app([CliB46], envB46)
  // @ts-expect-error a bare application is not known to host clia46 (this one hosts clib46)
  const narrowed: Cli.App<readonly [typeof CliA46]> = bare
  return [wider, narrowed]
}

// 3. (Over-tight.) `Cli.run` infers its actors from `App<Ds>`, a conditional type; given a union of
//    applications (the module picks one: `prod ? a : ab`) it infers one member's and refuses the
//    other, though every application runs (the bare `Cli.App` takes the union).
export const runUnionOfApps = (prod: boolean) => {
  const a = Cli.app([CliA46], envA46)
  const ab = Cli.app([CliA46, CliB46], envAB46)
  const app = prod ? a : ab
  // rejects a correct program: running one of two applications
  return Cli.run(app, "clia46", "upsert:", "go", undefined, console.log)
}
