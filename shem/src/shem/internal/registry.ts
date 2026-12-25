/**
 * The registry, untyped (as on Golem): what the provider offers
 * at runtime, its reflected metadata (names, descriptions, JSON Schemas),
 * and dynamic calls with JSON in and JSON out, for code without static
 * types, such as AI agents choosing tools. Typed code uses definitions and
 * `Fn.Available` / `Actor.Available` instead.
 */
import { Effect, Exit, Option, Schema } from "effect"
import { jsonCodec } from "./json.js"
import type { ActorDefinitionBase } from "./actor.js"
import { idForArgument } from "./actor.js"
import { fresh, IdempotencyKey } from "../Idempotency.js"
import { implementationKeyed } from "./keyed.js"
import type { Definition, Signature } from "./function.js"
import type { FunctionService, Provider } from "./launch.js"

export type Json = Schema.Json
/** Why a dynamic call did not succeed. */
export type DynamicError =
  | { readonly _tag: "Invalid"; readonly message: string }        // the JSON did not decode
  | { readonly _tag: "Failure"; readonly error: Json }            // the invocation failed with its error
  | { readonly _tag: "Interrupted" }
  | { readonly _tag: "Unsupported"; readonly message: string }    // e.g. a streaming invocation is not one call
  | { readonly _tag: "Unknown"; readonly name: string }

interface SignatureEntry {
  readonly name: string
  readonly description?: string
  readonly argument: object
  readonly result: object
  readonly error: object
  /** JSON Schema has no streams: whether it emits or receives elements. */
  readonly streams: { readonly emits?: object; readonly receives?: object }
}
export interface FunctionEntry extends SignatureEntry { readonly kind: "function" }
export interface MethodEntry extends SignatureEntry { readonly kind: "method" }
export interface ActorEntry {
  readonly kind: "actor"
  readonly name: string
  readonly description?: string
  readonly constructor: object
  readonly methods: ReadonlyArray<MethodEntry>
}
export interface Registry {
  readonly functions: ReadonlyArray<FunctionEntry>
  readonly actors: ReadonlyArray<ActorEntry>
  /** Call a registered function with JSON. */
  readonly call: (fn: string, argument: Json) => Effect.Effect<Json, DynamicError>
  /** Invoke a method of the actor of type `actor` for constructor input `key` (get-or-create), with JSON. */
  readonly invoke: (actor: string, key: Json, method: string, argument: Json) => Effect.Effect<Json, DynamicError>
}

const jsonSchema = (s: Schema.Top): object => Schema.toJsonSchemaDocument(s as never) as object
const isNever = (s: Schema.Top) => s.ast._tag === "Never"   // (by the AST: an annotated Schema.Never is another object)
const entryOf = (d: Definition<Signature>) => ({
  name: d.name,
  ...(d.description ? { description: d.description } : {}),
  argument: jsonSchema(d.schemas.argument),
  result: jsonSchema(d.schemas.result),
  error: jsonSchema(d.schemas.error),
  streams: {
    ...(isNever(d.schemas.emits) ? {} : { emits: jsonSchema(d.schemas.emits) }),
    ...(isNever(d.schemas.receives) ? {} : { receives: jsonSchema(d.schemas.receives) })
  }
})
const streams = (d: Definition<Signature>) => !isNever(d.schemas.emits) || !isNever(d.schemas.receives)
const json = (s: Schema.Top) => jsonCodec(s) as unknown as Schema.Codec<unknown, Json>
const decode = (s: Schema.Top, v: Json) => Effect.try({
  try: () => Schema.decodeUnknownSync(json(s))(v),
  catch: (e): DynamicError => ({ _tag: "Invalid", message: String(e) })
})
const encode = (s: Schema.Top, v: unknown): Json => Schema.encodeSync(json(s))(v)

/** Run a typed call dynamically: its Exit, re-encoded as JSON. */
// (an outcome its Schema refuses is a defect too: logged, the call interrupted, as a call over the wire)
const encoded = (d: Definition<Signature>, s: Schema.Top, v: unknown, k: (j: Json) => Effect.Effect<Json, DynamicError>): Effect.Effect<Json, DynamicError> => {
  let j: Json
  try { j = encode(s, v) } catch (e) { return Effect.andThen(Effect.logError(`${d.name}: an outcome that does not encode: ${String(e)}`), Effect.fail<DynamicError>({ _tag: "Interrupted" })) }
  return k(j)
}
const settle = (d: Definition<Signature>, call: Effect.Effect<unknown, unknown>): Effect.Effect<Json, DynamicError> =>
  Effect.flatMap(Effect.exit(call), (exit) =>
    Exit.isSuccess(exit) ? encoded(d, d.schemas.result, exit.value, (j) => Effect.succeed(j))
      : Exit.hasInterrupts(exit) ? Effect.fail<DynamicError>({ _tag: "Interrupted" })
      // a defect has no typed error to encode: the call ends interrupted, its defect logged (as a call over the wire)
      : Option.match(Exit.findErrorOption(exit), {
        onNone: () => Effect.andThen(Effect.logError(`${d.name}: a defect`, exit.cause), Effect.fail<DynamicError>({ _tag: "Interrupted" })),
        onSome: (error) => encoded(d, d.schemas.error, error, (j) => Effect.fail<DynamicError>({ _tag: "Failure", error: j }))
      }))

/** Build the registry for what a provider offers (providers call this). */
export const makeRegistry = (provider: Provider, functions: ReadonlyArray<FunctionService>, actors: ReadonlyArray<ActorDefinitionBase<any, any, any>>): Registry => {
  const fns = new Map(functions.map((f) => [f.definition.name, f]))
  const acts = new Map(actors.map((d) => [d.name, d]))
  return {
    functions: [...fns.values()].map((f) => ({ kind: "function", ...entryOf(f.definition) })),
    actors: [...acts.values()].map((d) => ({
      kind: "actor", name: d.name,
      ...(d.description ? { description: d.description } : {}),
      constructor: jsonSchema(d.constructorSchema),
      methods: Object.values(d.methods as Record<string, Definition<Signature>>).map((m) => ({ kind: "method", ...entryOf(m) }))
    })),
    call: (name, argument) => {
      const f = fns.get(name)
      if (!f) return Effect.fail({ _tag: "Unknown", name })
      if (streams(f.definition)) return Effect.fail({ _tag: "Unsupported", message: `${name} streams; a dynamic call is one value` })
      // with the caller's idempotency key, or a fresh one (every invocation has a key, spec §12)
      return Effect.flatMap(decode(f.definition.schemas.argument, argument), (a) => Effect.flatMap(Effect.service(IdempotencyKey), (k) =>
        // (suspended: an implementation that throws when called is a defect of the call, ended Interrupted)
        settle(f.definition, implementationKeyed(Effect.suspend(() => f.call(a) as Effect.Effect<unknown, unknown>), k ?? fresh()))))
    },
    invoke: (actor, key, method, argument) => {
      const d = acts.get(actor)
      if (!d) return Effect.fail({ _tag: "Unknown", name: actor })
      // a method the definition declares (a name from outside: not one of Object's, "constructor" say)
      const m = Object.hasOwn(d.methods, method) ? (d.methods as Record<string, Definition<Signature>>)[method] : undefined
      if (!m) return Effect.fail({ _tag: "Unknown", name: `${actor}.${method}` })
      if (streams(m)) return Effect.fail({ _tag: "Unsupported", message: `${actor}.${method} streams; a dynamic call is one value` })
      return Effect.gen(function* () {
        const ctor = yield* decode(d.constructorSchema, key)
        const a = yield* decode(m.schemas.argument, argument)
        const id = yield* provider.start(actor, { id: idForArgument(d, ctor) })
        const client = provider.client(d, id) as unknown as (msg: unknown) => Effect.Effect<unknown, unknown>
        return yield* settle(m, client({ _tag: method, argument: a }))
      })
    }
  }
}
