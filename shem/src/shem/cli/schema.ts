/** `shem schema --openapi`: the application's HTTP surface as an OpenAPI 3.1 document (`Http.openApi`), from the
 *  module's definitions (nothing is built or sent); its `info` from the `package.json` nearest the module, its
 *  `servers` from `--url`. */
import { Effect, FileSystem, Option, Path } from "effect"
import { Command, Flag } from "effect/cli"
import { openApi } from "../internal/openapi.js"
import { type App, appKey } from "./app.js"
import { Application, modulePath } from "./module.js"
import { mistake } from "./errors.js"
import { printJson } from "./output.js"
import { root } from "./shared.js"
import { whereOf } from "./transport.js"

export const schema = Command.make("schema", {
  openapi: Flag.Boolean("openapi").pipe(Flag.withDescription("print OpenAPI 3.1 (the one format; required)"), Flag.withoutNegation, Flag.withDefault(false))
}, ({ openapi }) => Effect.gen(function* () {
  if (!openapi) return yield* mistake("schema needs a format: --openapi (Shem's own JSON Schemas: shem list --json)")
  const shared = yield* root
  const where = yield* whereOf(shared, "schema")
  if (shared.header.length > 0) return yield* mistake("schema sends nothing, so it takes no --header (--url only names the document's server)")
  const a = (where.app as Option.Some<App>).value
  const info = yield* packageInfo(shared.app)
  return yield* printJson(openApi(a[appKey].definitions, {
    ...info,
    ...(Option.isSome(where.url) ? { servers: [where.url.value.replace(/\/+$/, "")] } : {})
  }))
})).pipe(Command.withDescription(
  "print the application's HTTP surface as an OpenAPI 3.1 document: its routes, bodies (from the Schemas), headers and statuses"))

/** The `name` and `version` of the `package.json` nearest the module (the working folder's, for an application given
 *  to `Cli.run`), as the document's `title` and `version`; nothing for one that has neither, or is not JSON. */
const packageInfo = (flag: Option.Option<string>) => Effect.gen(function* () {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const given = Option.isSome(yield* Application)
  const found = given ? Option.none<{ path: string }>() : yield* modulePath(flag)
  let dir = Option.isSome(found) ? path.dirname(found.value.path) : path.resolve(".")
  for (;;) {
    const file = path.join(dir, "package.json")
    if (yield* Effect.orElseSucceed(fs.exists(file), () => false)) {
      const text = yield* Effect.orElseSucceed(fs.readFileString(file), () => "")
      let pkg: { name?: unknown; version?: unknown } = {}
      try { pkg = JSON.parse(text) ?? {} } catch { /* not JSON: no title or version */ }
      return {
        ...(typeof pkg.name === "string" && pkg.name !== "" ? { title: pkg.name } : {}),
        ...(typeof pkg.version === "string" && pkg.version !== "" ? { version: pkg.version } : {})
      }
    }
    const up = path.dirname(dir)
    if (up === dir) return {}
    dir = up
  }
})
