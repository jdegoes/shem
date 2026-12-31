/**
 * `shem console [--web] [link]` (tickets 189 and 336): the console over a running application, its actors, one actor's
 * detail and the live tail, read through the inspection routes (decision 496). The console is its own package,
 * shem-console (Effect UI): this command finds it, reads the actor types from the module, and runs its process. The
 * console's exit code is the command's.
 *
 * - Without `--web` it is the terminal console, on Bun (OpenTUI's FFI; decision 915). The headers (`--header`, a
 *   target's, and `--token-env`'s bearer token) reach it on a pipe (its fd 3), never on a command line or in its
 *   environment: the variable `--token-env` names is taken out of the child's environment, so `ps` shows the token
 *   in no process of the console's. Given no `--url` (nor a target or `$SHEM_URL`), it opens the saved connection
 *   used last, or its first-run screen.
 * - With `--web` it is the web console's backend on Node, on loopback, which prints the URL to open, with the
 *   session's secret, once; its headers go in `$SHEM_CONSOLE_HEADERS` (ticket 191).
 *
 * The package is found at `$SHEM_CONSOLE` (its folder), else as `shem-console` from the working folder, else beside
 * Shem's own package (a checkout's `code/shem-console`). Bun is `$SHEM_CONSOLE_BUN` (when not empty), else `bun` on the PATH.
 */
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Config, Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { actorsOf } from "./app.js"
import { Done, firstLine, mistake, say } from "./errors.js"
import { root } from "./shared.js"
import { whereOf } from "./transport.js"

const webFlag = Flag.Boolean("web").pipe(Flag.withDescription("the web console: a loopback server that prints the URL to open (default: the terminal console, on Bun)"),
  Flag.withoutNegation, Flag.withDefault(false))
const portFlag = Flag.Int("port").pipe(Flag.withMetavar("n"), Flag.withDescription("--web: the web console's port (default: a free one)"), Flag.optional)
const tokenEnvFlag = Flag.String("token-env").pipe(Flag.withMetavar("NAME"),
  Flag.withDescription("a bearer token read from $NAME, sent as Authorization (never put the token itself in a command line)"), Flag.optional)
const nameFlag = Flag.String("name").pipe(Flag.withMetavar("name"), Flag.withDescription("the connection's name, which deep links carry (default: local on loopback, else the URL's host)"), Flag.optional)
const connectionFlag = Flag.String("connection").pipe(Flag.withMetavar("name"), Flag.withDescription("the terminal console: open the saved connection of this name"), Flag.optional)
const readOnlyFlag = Flag.Boolean("read-only").pipe(Flag.withDescription("the terminal console: turn every write off on this connection"), Flag.withoutNegation, Flag.withDefault(false))
const productionFlag = Flag.Boolean("production").pipe(Flag.withDescription("the connection is production: each write asks for a typed confirmation"), Flag.withoutNegation, Flag.withDefault(false))
const noColorFlag = Flag.Boolean("no-color").pipe(Flag.withDescription("the terminal console: no colour (as $NO_COLOR)"), Flag.withoutNegation, Flag.withDefault(false))
const linkArg = Argument.String("link").pipe(Argument.withDescription("the view to open, a deep link: /, /events, /actors/<type>/<key>?tab=events, each with ?connection=<name>"), Argument.optional)

/** Why no shem-console package was found (ticket 400): `$SHEM_CONSOLE` set names the folder it was given and the file
 *  it looked for, quoted, so a wrong `$SHEM_CONSOLE` is told from a missing install; unset or empty, how to install it.
 *  A folder given is the only place looked in: there is no fallback. */
export const consoleMissing = (env: Readonly<Record<string, string | undefined>>): string => {
  const given = env.SHEM_CONSOLE
  if (given === undefined || given === "") return "shem-console is not installed: npm install shem-console (or give its folder in $SHEM_CONSOLE)"
  return `$SHEM_CONSOLE names ${JSON.stringify(resolve(given))}, which holds no shem-console package (no ${JSON.stringify(join(resolve(given), "package.json"))})`
}

/** The shem-console package's folder, or undefined. */
export const consolePackage = (env: Readonly<Record<string, string | undefined>>, cwd: string): string | undefined => {
  const given = env.SHEM_CONSOLE
  if (given !== undefined && given !== "") return existsSync(join(given, "package.json")) ? resolve(given) : undefined
  try { return dirname(createRequire(join(cwd, "noop.js")).resolve("shem-console/package.json")) } catch { /* not installed here */ }
  // (from dist/src/shem/cli the checkout's code/ is five folders up, from src/shem/cli four)
  const sibling = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "shem-console")
  const own = existsSync(join(sibling, "package.json")) ? sibling : resolve(sibling, "..", "..", "shem-console")
  return existsSync(join(own, "package.json")) ? own : undefined
}

/** The console's process, its stdio the terminal's: its exit code (127 when it did not start). `secret`, when given, is
 *  written to its fd 3 and the pipe closed. Interrupted, it is sent SIGTERM, and the command waits for it to restore
 *  the terminal. */
const runConsole = (command: string, args: ReadonlyArray<string>, env: Record<string, string | undefined>, secret?: string) =>
  Effect.callback<{ readonly code: number; readonly error?: string }>((resume) => {
    const child = spawn(command, args, { env, stdio: secret === undefined ? "inherit" : ["inherit", "inherit", "inherit", "pipe"] })
    if (secret !== undefined) {
      const pipe = child.stdio[3] as NodeJS.WritableStream | null
      pipe?.on("error", () => { /* (the child went before reading it: its exit says why) */ })
      pipe?.end(secret)
    }
    child.on("error", (x) => resume(Effect.succeed({ code: 127, error: firstLine(x) })))
    child.on("close", (code, signal) => resume(Effect.succeed({ code: code ?? (signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1) })))
    return Effect.sync(() => { child.kill("SIGTERM") })
  })

export const consoleCommand = Command.make("console", {
  web: webFlag, port: portFlag, tokenEnv: tokenEnvFlag, name: nameFlag, connection: connectionFlag, readOnly: readOnlyFlag,
  production: productionFlag, noColor: noColorFlag, link: linkArg
}, ({ web, port, tokenEnv, name, connection, readOnly, production, noColor, link }) => Effect.gen(function* () {
  const shared = yield* root
  if (Option.isSome(port) && !web) return yield* mistake("--port is the web console's: give --web too")
  if (web && Option.isSome(connection)) return yield* mistake("--connection opens a saved connection in the terminal console: the web console takes --url")
  if (web && readOnly) return yield* mistake("--read-only is the terminal console's for now: the web console's writes follow its connection")
  const pkg = consolePackage(process.env, process.cwd())
  if (pkg === undefined)
    return yield* mistake(consoleMissing(process.env))
  // (the terminal console with nowhere named to go opens a saved connection: no module or URL is needed)
  const shemUrl = yield* Config.option(Config.String("SHEM_URL")).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const saved = !web && Option.isNone(shared.url) && Option.isNone(shared.target) && Option.isNone(shemUrl)
  if (saved && shared.header.length > 0) return yield* mistake("--header is sent only with --url: a saved connection names its own token")
  if (saved && Option.isSome(tokenEnv)) return yield* mistake("--token-env goes with --url: a saved connection names its own token")
  const headers: Array<readonly [string, string]> = []
  let url: string | undefined, types: ReadonlyArray<string> = []
  if (!saved) {
    const where = yield* whereOf(shared, "console")
    if (Option.isNone(where.url))
      return yield* mistake("console reads a running application over HTTP: give --url (shem dev and shem serve print it), a target with a url, or $SHEM_URL")
    url = where.url.value
    types = actorsOf(Option.getOrThrow(where.app)).map((a) => a.name as string)
    if (types.length === 0) return yield* mistake("the application has no actors: the console shows actors")
    headers.push(...where.headers)
  }
  if (Option.isSome(tokenEnv)) {
    const token = process.env[tokenEnv.value]
    if (token === undefined || token === "") return yield* mistake(`--token-env ${tokenEnv.value}: $${tokenEnv.value} is not set`)
    headers.push(["authorization", `Bearer ${token}`])
  }
  const words = [
    ...(url === undefined ? [] : ["--url", url, "--types", types.join(",")]),
    ...(shared.json ? ["--json"] : []),
    ...(Option.isSome(port) ? ["--port", String(port.value)] : []),
    ...(Option.isSome(name) ? ["--name", name.value] : []),
    ...(Option.isSome(connection) ? ["--connection", connection.value] : []),
    ...(readOnly ? ["--read-only"] : []),
    ...(production ? ["--production"] : []),
    ...(noColor ? ["--no-color"] : []),
    ...(Option.isSome(link) ? [link.value] : [])
  ]
  const env: Record<string, string | undefined> = { ...process.env }
  delete env.SHEM_CONSOLE_HEADERS
  const pairs = JSON.stringify(Object.fromEntries(headers))
  if (web) {
    const ran = yield* runConsole(process.execPath, [join(pkg, "src", "web", "main.ts"), ...words], { ...env, SHEM_CONSOLE_HEADERS: pairs })
    if (ran.error !== undefined) {
      yield* say("failed", `the web console did not start: ${ran.error}`)
      return yield* new Done({ code: 1 })
    }
    if (ran.code !== 0) return yield* new Done({ code: ran.code })
    return
  }
  // (the terminal's headers on its fd 3; the token's variable is not passed on, its name is, for the saved record)
  if (Option.isSome(tokenEnv)) delete env[tokenEnv.value]
  const args = [join(pkg, "src", "tui", "main.ts"), ...words, ...(Option.isSome(tokenEnv) ? ["--token-env", tokenEnv.value] : []), "--headers-fd", "3"]
  const ran = yield* runConsole(env.SHEM_CONSOLE_BUN || "bun", args, env, pairs)
  if (ran.error !== undefined) {
    yield* say("failed", `the terminal console runs on Bun, which did not start (${ran.error}): install Bun 1.3.14 or later (https://bun.sh), or use shem console --web`)
    return yield* new Done({ code: 1 })
  }
  if (ran.code !== 0) return yield* new Done({ code: ran.code })
})).pipe(
  Command.withDescription("the console: the application's actors, one actor's state and the live tail, in the terminal (on Bun) or, with --web, in a browser"),
  Command.withExamples([
    { command: "shem console --url http://localhost:8787", description: "the terminal console over a running shem dev" },
    { command: "shem console --url https://shop.example --token-env SHEM_TOKEN", description: "a deployment, its token read from $SHEM_TOKEN" },
    { command: "shem console", description: "the terminal console on the saved connection used last" },
    { command: "shem console '/actors/order/o-1?connection=prod'", description: "a deep link: that actor, on the saved connection named prod" },
    { command: "shem console --web --url http://localhost:8787", description: "the web console: prints the URL to open" }
  ]))
