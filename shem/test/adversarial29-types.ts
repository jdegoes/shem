// Adversarial compile-time checks, pass 29: type-safety holes an adversarial
// read found (decision 211). Each `@ts-expect-error` names a wrong program that compiles;
// each plain line marked "correct" is a correct program rejected.
// Type-only: every check is inside a function never called.
import { Context, Effect, Layer, Schema, SchemaGetter } from "effect"
import { Actor, Fn, ShemProvider, Call } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"
import * as Core from "../src/shem/core.js"

// 1. Decision 210 refuses Schemas needing services in definitions
//    (`PureSchema`), but an implementation's own Schemas are still
//    `Schema.Top`: an actor's or a node's `state`, a Core `decision`, a
//    node's `emit`, a mode's `argument`/`result`, an inline `Child.modes`
//    Schema. They cross the store and the log through the same sync
//    adapters, so every turn crashes ("Sync adapter can only throw schema
//    errors"), the service provided or not: every call ends interrupted.
class Rate29 extends Context.Service<Rate29, number>()("Rate29") {}
const Cents29 = Schema.Number.pipe(Schema.decodeTo(Schema.Number, {
  decode: SchemaGetter.transformEffect((n: number) => Effect.map(Effect.service(Rate29), (r) => n * r)),
  encode: SchemaGetter.transformEffect((n: number) => Effect.map(Effect.service(Rate29), (r) => n / r))
}))
const Ctr29 = Actor.define("ctr29", { methods: { add: { argument: { n: Schema.Number }, result: Schema.Number } } })
const F29 = Fn.define("f29", { argument: Schema.Number, result: Schema.Number })
export const implementationSchemasRequiringServices = () => {
  const actor = Actor.implement(Ctr29)({
    // @ts-expect-error the state's Schema needs Rate29 to encode and decode, which Shem never provides
    state: Cents29,
    methods: { add: ({ argument, succeed }) => [succeed(argument.n)] },
    on: { start: () => ({ state: 0 }) }
  })
  // @ts-expect-error a Core decision's Schema needing Rate29: every decision is logged through it
  const decided = Core.callee(Ctr29.methods.add, { decision: Cents29, decide: () => 1 })
  // @ts-expect-error a request's emit Schema needing Rate29: its elements are logged through it
  const emitting = Call.handled(F29, { emit: Cents29 })
  const modes = Actor.implement(Ctr29)({
    // @ts-expect-error an inline mode Schema needing Rate29: the mode's state is stored through it
    modes: { counting: Cents29 },
    methods: { add: ({ argument, succeed }) => [succeed(argument.n)] }
  })
  return [actor, decided, emitting, modes]
}

// 2. `PureSchema` refuses every Schema annotated `Schema.Schema<T>` (its
//    services are `unknown`), the annotation Effect users write for a
//    recursive Schema or for "any Schema of T": a correct definition is
//    refused, and the guide does not say so (a `Schema.Codec<T, E>`
//    annotation passes).
//    (Decision 211: a known limit, documented. Whether a Schema needs services
//    cannot be read from that annotation: annotate `Schema.Codec<T, E>`, and a
//    helper constrains its Schema with `Fn.PureSchema`. Each line stays,
//    expected to fail.)
interface Tree29 { readonly v: number; readonly kids: ReadonlyArray<Tree29> }
const Tree29: Schema.Schema<Tree29> = Schema.Struct({ v: Schema.Number, kids: Schema.Array(Schema.suspend((): Schema.Schema<Tree29> => Tree29)) })
export const schemaAnnotatedSchemas = () => {
  // @ts-expect-error (the limit) the Schema is pure; only its annotation forgets it
  const Walk = Fn.define("walk29", { argument: Tree29, result: Schema.Number })
  // @ts-expect-error (the limit) a helper over any Schema of T
  const echo = <A>(s: Schema.Schema<A>) => Fn.define("echo29", { argument: s, result: s })
  return [Walk, echo]
}

// 3. Decision 210 made the default `Cli.App` (no type argument) require a
//    Layer providing `ActorAvailable<any, ActorDefinitionBase<any, any, any>>`,
//    which no real Layer provides: the type the guide names for "what an
//    application module default-exports" holds no application, not even
//    one `Cli.app` built.
const CliA29 = Actor.define("clia29", { methods: { go: { result: Schema.Number } } })
declare const envCliA29: Layer.Layer<ShemProvider.ShemProvider | Actor.Available<"clia29", typeof CliA29>>
export const cliAppAnnotated = () => {
  // correct: an application Cli.app built, annotated as the guide names it
  const app: Cli.App = Cli.app([CliA29], envCliA29)
  return app
}

// 4. `Actor.idSchema` and `Actor.messageSchema` of a definition typed as a
//    union now give a Codec whose value type is `never` (decision 210), not
//    no Schema: decoding with it compiles and yields `never`, which the
//    program may use as either member's id or message. At runtime the
//    Schema is one member's, so the other member's id or message is typed
//    as this one's. The same holds for a definition holding such a field.
//    (Decision 211: a known limit, documented. A mark in the Codec's services
//    would refuse it, but is undecided in a helper generic over the
//    definition, refusing the helpers decision 210 made build; the decoded
//    `never` is the price. The lines compile, wrongly, kept as the record.)
const U1x29 = Actor.define("u1u29", { methods: { go: { result: Schema.Number }, only1: { result: Schema.Number } } })
const U2x29 = Actor.define("u2u29", { methods: { go: { result: Schema.Number }, only2: { result: Schema.String } } })
export const unionSchemasDecode = (c: boolean, json: unknown) => {
  // (the limit: compiles)
  const id: Actor.Id<"u1u29", typeof U1x29> = Schema.decodeUnknownSync(Actor.idSchema(c ? U1x29 : U2x29))(json)
  // (the limit: compiles)
  const m: Actor.MessageOf<typeof U1x29> = Schema.decodeUnknownSync(Actor.messageSchema(c ? U1x29 : U2x29))(json)
  // (the limit: compiles)
  const T = Actor.define("tell29", { methods: { tell: { argument: { peer: Actor.idSchema(c ? U1x29 : U2x29) }, result: Schema.String } } })
  return [id, m, T]
}
