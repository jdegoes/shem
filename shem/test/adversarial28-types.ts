// Adversarial compile-time checks, pass 28: type-safety holes an adversarial
// read found (decision 210). Each `@ts-expect-error` names a wrong program
// that once compiled (or, where marked, a documented limit); each plain line
// marked "correct" was a correct program rejected.
// Type-only: every check is inside a function never called.
import { Context, Effect, Layer, Schema, SchemaGetter } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, ShemProvider, TestRuntime } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

declare const runtime: TestRuntime

// 1. `Cli.App`'s Layer is typed `Layer<never, …>` (decision 209), and Layers
//    are contravariant in what they provide, so every Layer is a
//    `Layer<never>`: an App written by hand (or spread from `Cli.app`'s with
//    other actors) passes `Cli.run` with a Layer that hosts none of its
//    actors, or no provider at all, which `Cli.app` refuses.
const CliA = Actor.define("clia28", { methods: { go: { result: Schema.Number } } })
const CliB = Actor.define("clib28", { methods: { go: { result: Schema.Number } } })
declare const envCliA: Layer.Layer<ShemProvider.ShemProvider | Actor.Available<"clia28", typeof CliA>>
export const cliAppByHand = () => {
  // @ts-expect-error the Layer does not host clib28 (Cli.app([CliB], envCliA) is refused)
  Cli.run({ actors: [CliB], layer: envCliA }, "clib28", "upsert:", "go", undefined, console.log)
  // @ts-expect-error Layer.empty provides neither the provider nor clia28
  Cli.run({ actors: [CliA], layer: Layer.empty }, "clia28", "upsert:", "go", undefined, console.log)
  const app = Cli.app([CliA], envCliA)
  // @ts-expect-error the application's Layer hosts clia28, not clib28
  Cli.run({ ...app, actors: [CliB] }, "clib28", "upsert:", "go", undefined, console.log)
}

// 2. `TestRuntime.invoke`, `send` and `provide` check their argument through
//    `OneSig`, a conditional on the signature, which a helper generic over a
//    signature cannot decide: a correct helper is refused.
//    (Decision 210: a known limit, documented. A value-only check cannot be
//    carried by a test runtime's results, and refusing union signatures
//    concretely (decision 209) is worth more here than generic helpers over
//    a whole signature, which name the signature's parts instead. Each line
//    stays, expected to fail.)
type SyncFn<Sg extends Fn.Signature> = (input: Sg["argument"]) =>
  { readonly ok: true; readonly result: Sg["result"] } | { readonly ok: false; readonly error: Sg["error"] }
export const testRuntimeGenericHelpers = () => {
  // correct: a helper generic over a signature supplies a stand-in
  // @ts-expect-error (the limit) refused in a helper generic over a whole signature
  const provideIn = <Sg extends Fn.Signature>(f: Fn.Fn<Sg>, run: SyncFn<Sg>) => runtime.provide(f, run)
  // correct: and invokes a method with its argument
  // @ts-expect-error (the limit) refused in a helper generic over a whole signature
  const invokeIn = <Sg extends Fn.Signature>(id: Actor.Id<Sg["owner"]>, m: Fn.Definition<Sg>, a: Sg["argument"]) => runtime.invoke(id, m, a)
  // correct: and sends an element on its handle
  // @ts-expect-error (the limit) refused in a helper generic over a whole signature
  const sendIn = <Sg extends Fn.Signature>(h: Fn.Outgoing<Sg>, e: Sg["receives"]) => runtime.send(h, e)
  return [provideIn, invokeIn, sendIn]
}

// 3. `Actor.idSchema` and `Actor.messageSchema` wrap their whole Schema in a
//    conditional on the definition (decision 209), which a helper generic
//    over a definition cannot decide: a Struct holding one has field types
//    TypeScript does not resolve, so a handler cannot read an argument
//    holding an id or a message. (Before decision 209 these compiled.)
export const schemasInGenericHelpers = () => {
  const tell = <D extends Actor.Definition<string, void, any>>(d: D) => {
    const T = Actor.define("tell28", { methods: { tell: { argument: { peer: Actor.idSchema(d) }, result: Schema.String } } })
    // correct: the argument holds an id of d's actors
    return Actor.implement(T)({ methods: { tell: ({ argument, succeed }) => [succeed(argument.peer.key)] } })
  }
  const log = <D extends Actor.Definition<string, void, any>>(d: D) => {
    const L = Actor.define("log28", { methods: { log: { argument: { m: Actor.messageSchema(d) }, result: Schema.String } } })
    // correct: the argument holds a message of d
    return Actor.implement(L)({ methods: { log: ({ argument, succeed }) => [succeed(argument.m._tag)] } })
  }
  return [tell, log]
}

// 4. A policy on a streaming function is refused (`PolicyFor`), but through a
//    helper generic over a signature the conditional is accepted undecided:
//    instantiated with a streaming function, the timeout compiles and
//    `Fn.implement` drops it at runtime (a Channel gets no policy).
//    (Decision 210: `Fn.implement` now refuses it when called, a defect, and
//    the guide says so; through a helper the types cannot. The line stays,
//    marked, so a TypeScript that decides it shows here.)
const Upto28 = Fn.define("upto28", { argument: { to: Schema.Number }, yields: Schema.Number })
export const policyOnStreamThroughHelper = () => {
  const withTimeout = <Sg extends Fn.Signature>(f: Fn.Fn<Sg>, run: Fn.Implementation<Sg, never>) =>
    Fn.implement(f)(run, { timeout: "1 second" })
  const layer: Layer.Layer<Fn.AvailableOf<Fn.SignatureOf<typeof Upto28>>, never, never> = withTimeout(Upto28, ({ to }) => Ch.fromIterable([to]))   // (the limit: compiles; refused when called)
  return layer
}

// 5. Definitions take any `Schema.Top`, Schemas needing services included,
//    but Shem encodes and decodes with the sync adapters and no services:
//    every call dies ("Sync adapter can only throw schema errors"), the
//    service provided or not, and the program's type requires nothing.
class Rate28 extends Context.Service<Rate28, number>()("Rate28") {}
const Cents28 = Schema.Number.pipe(Schema.decodeTo(Schema.Number, {
  decode: SchemaGetter.transformEffect((n: number) => Effect.map(Effect.service(Rate28), (r) => n * r)),
  encode: SchemaGetter.transformEffect((n: number) => Effect.map(Effect.service(Rate28), (r) => n / r))
}))
export const schemasNeedingServices = () => {
  // @ts-expect-error the argument's Schema needs Rate28 to decode and encode, which Shem never provides
  const A = Actor.define("cents28", { methods: { go: { argument: { c: Cents28 }, result: Schema.Number } } })
  // @ts-expect-error the same for a function's argument and result
  const F = Fn.define("cents28f", { argument: Cents28, result: Cents28 })
  return [A, F]
}
