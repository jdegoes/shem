/** The application, `Cli.app`: its definitions and Layer, in one of two forms. Nothing here reads files or loads
 *  modules (`module.ts` finds and loads the module), so a Worker bundles it alone (cloudflare-local, ticket 57). */
import { Layer, Option } from "effect"
import type { ActorDefinitionBase } from "../internal/actor.js"
import type { Definition, Fn, Signature } from "../internal/function.js"
import { refuseUnknownKeys } from "../internal/function.js"
import { methodOf } from "../internal/host.js"
import type { ActorAvailableOf, FnAvailableOf } from "../internal/launch.js"
import type { ShemProvider } from "../internal/launch.js"
import { isFunction, isStringRecord, refuseNonObject, refuseValue } from "../internal/options.js"
import type { Verifier } from "../Http.js"
import type { Target } from "./args.js"
import type { Where } from "./transport.js"

/** A definition an application lists: an actor type's or a function's. */
export type Def = ActorDefinitionBase<any, any, any> | Fn<any>
type ActorsOf<D> = Extract<D, ActorDefinitionBase<any, any, any>>
type SigsOf<D> = D extends infer F ? F extends Definition<infer Sg> ? (F extends ActorDefinitionBase<any, any, any> ? never : Sg) : never : never
/** What an application's implementations provide: each listed actor type, and each listed function. */
export type Implements<D> = ActorAvailableOf<ActorsOf<D>> | FnAvailableOf<SigsOf<D>>
/** What an application's Layer with its provider provides: the provider, and its implementations. */
type Provides<D> = ShemProvider | Implements<D>
/** Headers for each request over `--url`, as `Http.provider` takes them: fixed (a token), or computed from the
 *  request's body (a signature, `Http.signHmacSha256`). */
export type Headers = Record<string, string> | ((body: Uint8Array) => Promise<Record<string, string>>)
/** `Cli.app`'s options: `headers` sent over `--url`, and `inspection`, the inspection routes' verifier for `shem serve`
 *  beyond loopback. */
export interface AppOptions { readonly headers?: Headers; readonly inspection?: Verifier }

/** The key an application's definitions and Layer sit under: only `Cli.app` makes one (a hand-built object, or a
 *  spread with other definitions, is no application). */
export const appKey: unique symbol = Symbol.for("shem/cli-app")
// (the bare `App`, an application of some definitions, any `Cli.app` value: its Layer is read as providing the
// provider only; a typed one, of the definitions its list holds (in any order or form), is a bare one, never the
// other way)
export type App<Ds extends ReadonlyArray<Def> = never> = [Ds] extends [never] ? AnyApp : TypedApp<Ds[number]>
export interface AnyApp { readonly [appKey]: MadeApp }
export interface TypedApp<D extends Def> { readonly [appKey]: Made<D> }
/** Some application's definitions and Layer, as only `Cli.app` makes them: a class private to this module (its type
 *  exported, not its value: no subclass, no `instanceof`), with a private method a spread drops, so an object
 *  written by hand under the key (exported, for declarations), or `Cli.app`'s entry respread, is none. */
class MadeAppClass {
  // (`layer`: with its provider, or without it, requiring `ShemProvider`; which, is found when it starts, `provider.ts`)
  protected constructor(readonly definitions: ReadonlyArray<Def>, readonly layer: Layer.Layer<never, unknown, ShemProvider>, readonly headers: Headers | undefined,
    readonly inspection: Verifier | undefined) {}
  private made(): true { return true }
}
/** One application's: its Layer provides the provider and each of its definitions (invariant in them: an
 *  application of some is not one of others). */
class MadeClass<in out D extends Def> extends MadeAppClass {
  declare readonly layer: Layer.Layer<Provides<D>, unknown, never> | Layer.Layer<Implements<D>, unknown, ShemProvider>
  private declare readonly d: D
}
export type MadeApp = MadeAppClass
export type Made<D extends Def> = MadeClass<D>
const made = <D extends Def>(definitions: ReadonlyArray<D>, layer: Layer.Layer<any, unknown, any>, headers: Headers | undefined, inspection: Verifier | undefined): Made<D> =>
  new (MadeClass as unknown as new (d: typeof definitions, l: typeof layer, h: Headers | undefined, i: Verifier | undefined) => Made<D>)(definitions, layer, headers, inspection)
/**
 * An application for the `shem` command: its actor and function definitions and the Layer that runs them, in one of
 * two forms, each checked when it compiles (a missing implementation, or any other requirement, does not):
 *
 * - **with its provider**: `Cli.app(definitions, layer)`, the Layer providing the provider (`ShemProvider.memory`,
 *   `persistent`, ...), every listed actor type and every listed function (as `Http.handler` requires). The
 *   application always runs on that provider; `--provider` is refused for it.
 * - **without its provider**: `Cli.app(definitions, implementations)`, a Layer that provides every listed actor type
 *   and function and requires `ShemProvider` and nothing else. The command chooses the provider (`--provider`, ticket
 *   57): memory, sqlite, cloudflare-local, golem-local.
 *
 * `headers`, as `Http.provider`'s, are sent with each request over `--url`, before any `--header`: a record (a token)
 * or a function of the body (a signature, `Http.signHmacSha256`). `inspection`, the inspection routes' verifier when
 * `shem serve` listens beyond loopback (decision 496: `Http.bearer`, say; bound to loopback, `serve` needs none).
 */
export const app: {
  <const Ds extends ReadonlyArray<Def>, E>(definitions: Ds, layer: Layer.Layer<Provides<Ds[number]>, E, never>, options?: AppOptions): App<Ds>
  <const Ds extends ReadonlyArray<Def>, E>(definitions: Ds, implementations: Layer.Layer<Implements<Ds[number]>, E, ShemProvider>, options?: AppOptions): App<Ds>
} = <const Ds extends ReadonlyArray<Def>>(definitions: Ds, layer: Layer.Layer<any, unknown, any>, options?: AppOptions): App<Ds> => {
  refuseNonObject("Cli.app", options)
  refuseUnknownKeys("Cli.app", options ?? {}, ["headers", "inspection"])
  if (options?.headers !== null) refuseValue("Cli.app", "headers", options?.headers, (h) => isFunction(h) || isStringRecord(h), "a record of strings, or a function of the body giving one")
  if (options?.inspection !== null) refuseValue("Cli.app", "inspection", options?.inspection, isFunction, "a verifier (Http.bearer, say)")
  return { [appKey]: made<Ds[number]>(definitions, layer, options?.headers ?? undefined, options?.inspection ?? undefined) } as App<Ds>
}
export const isApp = (x: unknown): x is App =>
  typeof x === "object" && x !== null && (x as App)[appKey] instanceof MadeAppClass && Array.isArray((x as App)[appKey].definitions) && Layer.isLayer((x as App)[appKey].layer)

const isActor = (d: Def): d is ActorDefinitionBase<any, any, any> => (d as { kind: string }).kind === "actor"
export const actorsOf = (a: App) => a[appKey].definitions.filter(isActor)
export const functionsOf = (a: App) => a[appKey].definitions.filter((d) => !isActor(d)) as ReadonlyArray<Definition<Signature>>
/** A call's definition, when the module has it. */
export const definitionOf = (where: Where, t: Target): Definition<Signature> | undefined => {
  if (Option.isNone(where.app)) return undefined
  if (t._tag === "Function") return functionsOf(where.app.value).find((f) => f.name === t.name)
  const d = actorsOf(where.app.value).find((x) => x.name === t.actor)
  return d !== undefined && Object.hasOwn(d.methods, t.method) ? methodOf(d, t.method) : undefined
}
export const receives = (m: Definition<Signature>) => m.schemas.receives.ast._tag !== "Never"
export const streams = (m: Definition<Signature>) => m.schemas.emits.ast._tag !== "Never"
