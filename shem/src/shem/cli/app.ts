/** The application (`Cli.app`) and where its module is found: `--app`, `$SHEM_APP`, the nearest `package.json`. */
import { Config, Context, Effect, FileSystem, Layer, Option, Path } from "effect"
import { pathToFileURL } from "node:url"
import type { ActorDefinitionBase } from "../internal/actor.js"
import type { Definition, Fn, Signature } from "../internal/function.js"
import { refuseUnknownKeys } from "../internal/function.js"
import { methodOf } from "../internal/host.js"
import type { ActorAvailableOf, FnAvailableOf } from "../internal/launch.js"
import type { ShemProvider } from "../internal/launch.js"
import { isFunction, isStringRecord, refuseNonObject, refuseValue } from "../internal/options.js"
import type { Target } from "./args.js"
import { firstLine, mistake } from "./errors.js"
import type { Where } from "./transport.js"

/** A definition an application lists: an actor type's or a function's. */
export type Def = ActorDefinitionBase<any, any, any> | Fn<any>
type ActorsOf<D> = Extract<D, ActorDefinitionBase<any, any, any>>
type SigsOf<D> = D extends infer F ? F extends Definition<infer Sg> ? (F extends ActorDefinitionBase<any, any, any> ? never : Sg) : never : never
/** What an application's Layer provides: the provider, each listed actor type, and each listed function. */
type Provides<D> = ShemProvider | ActorAvailableOf<ActorsOf<D>> | FnAvailableOf<SigsOf<D>>
/** Headers for each request over `--url`, as `Http.provider` takes them: fixed (a token), or computed from the
 *  request's body (a signature, `Http.signHmacSha256`). */
export type Headers = Record<string, string> | ((body: Uint8Array) => Promise<Record<string, string>>)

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
  protected constructor(readonly definitions: ReadonlyArray<Def>, readonly layer: Layer.Layer<ShemProvider, unknown, never>, readonly headers: Headers | undefined) {}
  private made(): true { return true }
}
/** One application's: its Layer provides the provider and each of its definitions (invariant in them: an
 *  application of some is not one of others). */
class MadeClass<in out D extends Def> extends MadeAppClass {
  declare readonly layer: Layer.Layer<Provides<D>, unknown, never>
  private declare readonly d: D
}
export type MadeApp = MadeAppClass
export type Made<D extends Def> = MadeClass<D>
const made = <D extends Def>(definitions: ReadonlyArray<D>, layer: Layer.Layer<Provides<D>, unknown, never>, headers: Headers | undefined): Made<D> =>
  new (MadeClass as unknown as new (d: typeof definitions, l: typeof layer, h: Headers | undefined) => Made<D>)(definitions, layer, headers)
/**
 * An application for the `shem` command: its actor and function definitions and the Layer that runs them, which
 * must provide the provider, every listed actor type and every listed function (as `Http.handler` requires; a
 * missing one does not compile). `headers`, as `Http.provider`'s, are sent with each request over `--url`, before
 * any `--header`: a record (a token) or a function of the body (a signature, `Http.signHmacSha256`).
 */
export const app = <const Ds extends ReadonlyArray<Def>, E>(
  definitions: Ds, layer: Layer.Layer<Provides<Ds[number]>, E, never>, options?: { readonly headers?: Headers }
): App<Ds> => {
  refuseNonObject("Cli.app", options)
  refuseUnknownKeys("Cli.app", options ?? {}, ["headers"])
  if (options?.headers !== null) refuseValue("Cli.app", "headers", options?.headers, (h) => isFunction(h) || isStringRecord(h), "a record of strings, or a function of the body giving one")
  return { [appKey]: made<Ds[number]>(definitions, layer, options?.headers ?? undefined) } as App<Ds>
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

// ---------------------------------------------------------------- services

/**
 * How a module is loaded (`--app`, `$SHEM_APP`, `package.json`), given its absolute path: by default a dynamic
 * import, so Node loads a `.js` module or (type-stripped) a `.ts` one.
 */
export const Loader = Context.Reference<(path: string) => Promise<{ readonly default?: unknown }>>("shem/cli/Loader", {
  defaultValue: () => (path) => import(pathToFileURL(path).href)
})
/** The application, given in place of a module to load (`Cli.run`'s `app`): none by default. */
export const Application = Context.Reference<Option.Option<App>>("shem/cli/Application", { defaultValue: () => Option.none() })

// ---------------------------------------------------------------- the module

/** The module's absolute path: `--app` (or a target's `app`, given in its place), else `$SHEM_APP`, else the nearest
 *  `package.json`'s `"shem": {"app": ...}` (`packageModule`). */
export const modulePath = (given: Option.Option<string>) => Effect.gen(function* () {
  const path = yield* Path.Path
  const env = yield* Config.option(Config.String("SHEM_APP")).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const flag = Option.isSome(given) ? given : env
  if (Option.isSome(flag)) return Option.some({ path: path.resolve(flag.value), shown: flag.value })
  return yield* packageModule
})
/** The module the nearest `package.json` (walking up from the working folder) names in `"shem": {"app": ...}`,
 *  resolved against that file's folder: none if that file has no `"shem"`, or a `"shem"` without `"app"` (say one
 *  with only `"targets"`). A file that is not JSON, or an `"app"` that is no path, is a mistake. */
export const packageModule = Effect.gen(function* () {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  let dir = path.resolve(".")
  for (;;) {
    const file = path.join(dir, "package.json")
    if (yield* Effect.orElseSucceed(fs.exists(file), () => false)) {
      const text = yield* Effect.catch(fs.readFileString(file), (e) => mistake(`cannot read ${file}: ${firstLine(e)}`))
      let pkg: unknown
      try { pkg = JSON.parse(text) } catch { return yield* mistake(`${file} is not JSON`) }
      const shem = (pkg as { shem?: unknown }).shem
      if (shem === undefined) return Option.none<{ path: string; shown: string }>()
      const app = typeof shem === "object" && shem !== null && !Array.isArray(shem) ? (shem as { app?: unknown }).app : null
      if (app === undefined) return Option.none<{ path: string; shown: string }>()
      if (typeof app !== "string" || app === "") return yield* mistake(`${file}: "shem" is not {"app": "<module>"}`)
      return Option.some({ path: path.resolve(dir, app), shown: `${app} (from ${file})` })
    }
    const up = path.dirname(dir)
    if (up === dir) return Option.none<{ path: string; shown: string }>()
    dir = up
  }
})
export const NO_MODULE = "no application module: give --app <module>, set $SHEM_APP, or add \"shem\": {\"app\": \"./dist/app.js\"} to package.json (or call a deployment with --url)"
/** The application given to `Cli.run`, else the module found (`--app`, `$SHEM_APP`, `package.json`) loaded; none
 *  if there is no module. */
export const applicationOf = (flag: Option.Option<string>) => Effect.map(locatedApplicationOf(flag), Option.map((l) => l.app))
/** The same, with the module's absolute path (none for an application given to `Cli.run`): `serve` reports it. */
export const locatedApplicationOf = (flag: Option.Option<string>) => Effect.gen(function* () {
  const given = yield* Application
  if (Option.isSome(given)) return Option.some({ app: given.value, path: Option.none<string>() })
  const found = yield* modulePath(flag)
  if (Option.isNone(found)) return Option.none<{ app: App; path: Option.Option<string> }>()
  const load = yield* Loader
  const fs = yield* FileSystem.FileSystem
  const { path, shown } = found.value
  if (!(yield* Effect.orElseSucceed(fs.exists(path), () => true))) return yield* mistake(`cannot load ${shown}: no such file`)
  const loaded = yield* Effect.catch(Effect.tryPromise(() => load(path)), (e) => mistake(`cannot load ${shown}: ${firstLine(e.cause ?? e).replace(/ imported from \S+$/, "")}`))
  if (!isApp(loaded.default)) return yield* mistake(`${shown} does not default-export Cli.app(definitions, layer)`)
  return Option.some({ app: loaded.default, path: Option.some(path) })
})
