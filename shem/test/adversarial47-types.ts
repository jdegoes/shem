// Adversarial compile-time checks, pass 47: type-safety holes an adversarial read found (decision 229).
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import { Actor, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const CliA47 = Actor.define("clia47", { methods: { go: { result: Schema.Number } } })
const CliB47 = Actor.define("clib47", { methods: { go: { result: Schema.Number } } })
declare const envP47: Layer.Layer<ShemProvider.ShemProvider>
declare const envA47: Layer.Layer<ShemProvider.ShemProvider | Actor.Available<"clia47", typeof CliA47>>
declare const envAB47: Layer.Layer<ShemProvider.ShemProvider | Actor.Available<"clia47", typeof CliA47> | Actor.Available<"clib47", typeof CliB47>>

// 1. (Over-tight.) Decision 228 made `Cli.Made<in out Ds>` invariant in the actor list's whole type, so an
//    application is typed by its list's shape (tuple or array, order, readonly or mutable), not by which
//    actors it hosts. `Cli.app([A], env)` is a `Cli.App<readonly [A]>`, and is refused as a
//    `Cli.App<ReadonlyArray<A>>` (the form pass 46's own regression names), as `[A, B]` is refused as
//    `[B, A]`, and an application of a mutable list as one of a readonly list. Each hosts the same actors.
const takesA47 = (app: Cli.App<ReadonlyArray<typeof CliA47>>) => app
const takesAB47 = (app: Cli.App<ReadonlyArray<typeof CliA47 | typeof CliB47>>) => app
export const appTypedByListShape = () => {
  const list = [CliA47]
  // rejects a correct program: an application of [A] is one of A
  const a = takesA47(Cli.app([CliA47], envA47))
  // rejects a correct program: an application of [A, B] is one of A and B
  const ab = takesAB47(Cli.app([CliA47, CliB47], envAB47))
  // rejects a correct program: the same two actors, listed the other way round
  const ba: Cli.App<readonly [typeof CliB47, typeof CliA47]> = Cli.app([CliA47, CliB47], envAB47)
  // rejects a correct program: an application of a mutable list of A is one of A
  const m = takesA47(Cli.app(list, envA47))
  return [a, ab, ba, m]
}

// 2. `Cli.MadeApp` and `Cli.Made` are exported classes with a protected constructor, so a subclass may call
//    it; `Made` inherits `MadeApp`'s constructor, whose Layer need only provide the provider. A subclass
//    then makes a `Cli.App<readonly [B]>` (or a bare `Cli.App` listing B) over a Layer that hosts no B,
//    which `Cli.app([B], envP47)` refuses; `isApp`'s `instanceof MadeApp` accepts it, and `shem call` serves
//    clib47 over a Layer without it (decision 227/228: "only `Cli.app` makes one").
export const subclassForgesApp = () => {
  // @ts-expect-error the Layer hosts no clib47 (Cli.app([CliB47], envP47) is refused)
  class Forged extends Cli.Made<readonly [typeof CliB47]> { constructor() { super([CliB47], envP47) } }
  // @ts-expect-error the Layer hosts no clib47, yet the bare application lists it
  class ForgedBare extends Cli.MadeApp { constructor() { super([CliB47], envP47) } }
  // (decision 229: the classes are this module's own, their types exported, not their values: no subclass is
  // written, so neither forged entry is an application either)
  // @ts-expect-error a forged entry is no application
  const typed: Cli.App<readonly [typeof CliB47]> = { [Cli.appKey]: new Forged() }
  // @ts-expect-error a forged entry is no application
  const bare: Cli.App = { [Cli.appKey]: new ForgedBare() }
  return [typed, bare]
}

// 3. `Cli.Made` is a class value, so `instanceof` narrows a bare application's entry to `Made<any>`
//    (every entry is one at runtime), which is assignable to an application of any actors: a bare
//    application, here one of clia47, narrows back to one of clib47 with no cast, which decision 228
//    meant to refuse.
export const instanceofNarrowsBareApp = () => {
  const bare: Cli.App = Cli.app([CliA47], envA47)
  const entry = bare[Cli.appKey]
  let typed: Cli.App<readonly [typeof CliB47]> | undefined
  // @ts-expect-error a bare application is not known to host clib47 (this one hosts clia47)
  if (entry instanceof Cli.Made) typed = { [Cli.appKey]: entry }
  return typed
}
