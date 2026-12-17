/** Where the application's module is found (`--app`, `$SHEM_APP`, the nearest `package.json`'s `"shem": {"app"}`), and
 *  how it is loaded; and the nearest package.json's `"shem": {"provider"}` (ticket 57). */
import { Config, Context, Effect, FileSystem, Option, Path } from "effect"
import { pathToFileURL } from "node:url"
import { type App, isApp } from "./app.js"
import { firstLine, mistake } from "./errors.js"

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

/** The nearest package.json's `"shem"` object: its `"app"` and `"provider"` (ticket 57), and the file's folder; none
 *  if the nearest package.json has no `"shem"` (or there is none). */
export const nearestPackage = Effect.gen(function* () {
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
      if (shem === undefined) return Option.none<PackageShem>()
      if (typeof shem !== "object" || shem === null || Array.isArray(shem)) return yield* mistake(`${file}: "shem" is not {"app": "<module>"}`)
      const { app, provider } = shem as { app?: unknown; provider?: unknown }
      if (app !== undefined && (typeof app !== "string" || app === "")) return yield* mistake(`${file}: "shem" is not {"app": "<module>"}`)
      if (provider !== undefined && (typeof provider !== "string" || provider === ""))
        return yield* mistake(`${file}: "shem": {"provider"} is not a provider's name (memory, sqlite, sqlite:<file>, cloudflare-local, golem-local)`)
      return Option.some<PackageShem>({ file, dir, ...(app === undefined ? {} : { app }), ...(provider === undefined ? {} : { provider }) })
    }
    const up = path.dirname(dir)
    if (up === dir) return Option.none<PackageShem>()
    dir = up
  }
})
/** The nearest package.json with a `"shem"` object: the file, its folder, and its `"app"` and `"provider"`. */
export interface PackageShem { readonly file: string; readonly dir: string; readonly app?: string; readonly provider?: string }
interface Found { readonly path: string; readonly shown: string; readonly home: Option.Option<string> }
/** The module's absolute path: `--app` (or a target's `app`, given in its place), else `$SHEM_APP`, else the nearest
 *  `package.json`'s `"shem": {"app": ...}`, resolved against that file's folder (a `"shem"` without `"app"`, say
 *  one with only `"targets"`, names no module); `home`, that package.json's folder when it named the module. */
export const modulePath = (given: Option.Option<string>) => Effect.gen(function* () {
  const path = yield* Path.Path
  const env = yield* Config.option(Config.String("SHEM_APP")).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const flag = Option.isSome(given) ? given : env
  if (Option.isSome(flag)) return Option.some<Found>({ path: path.resolve(flag.value), shown: flag.value, home: Option.none() })
  const pkg = yield* nearestPackage
  if (Option.isNone(pkg) || pkg.value.app === undefined) return Option.none<Found>()
  const { file, dir, app } = pkg.value
  return Option.some<Found>({ path: path.resolve(dir, app), shown: `${app} (from ${file})`, home: Option.some(dir) })
})
/** The module the nearest `package.json` (walking up from the working folder) names in `"shem": {"app": ...}`,
 *  resolved against that file's folder: none if that file has no `"shem"`, or a `"shem"` without `"app"` (say one
 *  with only `"targets"`). A file that is not JSON, or an `"app"` that is no path, is a mistake (`shem doctor`). */
export const packageModule = Effect.gen(function* () {
  const path = yield* Path.Path
  const pkg = yield* nearestPackage
  if (Option.isNone(pkg) || pkg.value.app === undefined) return Option.none<{ path: string; shown: string }>()
  const { file, dir, app } = pkg.value
  return Option.some({ path: path.resolve(dir, app), shown: `${app} (from ${file})` })
})
export const NO_MODULE ="no application module: give --app <module>, set $SHEM_APP, or add \"shem\": {\"app\": \"./dist/app.js\"} to package.json (or call a deployment with --url)"
/** The application given to `Cli.run`, else the module found (`--app`, `$SHEM_APP`, `package.json`) loaded; none
 *  if there is no module. */
export const applicationOf = (flag: Option.Option<string>) => Effect.map(locatedApplicationOf(flag), Option.map((l) => l.app))
/** The same, with the module's absolute path and its home, the folder of the package.json naming it (none for an
 *  application given to `Cli.run`): `serve` reports the path, and `.shem/` is kept in the home. */
export const locatedApplicationOf = (flag: Option.Option<string>) => Effect.gen(function* () {
  const given = yield* Application
  if (Option.isSome(given)) return Option.some<Located>({ app: given.value, path: Option.none(), home: Option.none() })
  const found = yield* modulePath(flag)
  if (Option.isNone(found)) return Option.none<Located>()
  const load = yield* Loader
  const fs = yield* FileSystem.FileSystem
  const { path, shown, home } = found.value
  if (!(yield* Effect.orElseSucceed(fs.exists(path), () => true))) return yield* mistake(`cannot load ${shown}: no such file`)
  const loaded = yield* Effect.catch(Effect.tryPromise(() => load(path)), (e) => mistake(`cannot load ${shown}: ${firstLine(e.cause ?? e).replace(/ imported from \S+$/, "")}`))
  if (!isApp(loaded.default)) return yield* mistake(`${shown} does not default-export Cli.app(definitions, layer)`)
  return Option.some<Located>({ app: loaded.default, path: Option.some(path), home })
})
/** An application found: the module's path (none for one given to `Cli.run`) and its home (see above). */
export interface Located { readonly app: App; readonly path: Option.Option<string>; readonly home: Option.Option<string> }
