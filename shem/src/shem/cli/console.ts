/**
 * `shem console [--web]` (ticket 189): the console over a running application, its actors, one actor's detail and
 * the live tail, read through the inspection routes (decision 496). The console is its own package, shem-console
 * (Effect UI): this command finds it, reads the actor types from the module, and runs its process, passing the URL
 * and the types as words and the headers (`--header`, a target's, so a token) in `$SHEM_CONSOLE_HEADERS`, never on a
 * command line. Without `--web` it is the terminal console, on Bun (OpenTUI's FFI; decision 915); with `--web` the
 * web console's backend on Node, on loopback, which prints the URL to open, with the session's secret, once. The
 * console's exit code is the command's.
 *
 * The package is found at `$SHEM_CONSOLE` (its folder), else as `shem-console` from the working folder, else beside
 * Shem's own package (a checkout's `code/shem-console`). Bun is `$SHEM_CONSOLE_BUN`, else `bun` on the PATH.
 */
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Option } from "effect"
import { Command, Flag } from "effect/cli"
import { actorsOf } from "./app.js"
import { Done, firstLine, mistake, say } from "./errors.js"
import { root } from "./shared.js"
import { whereOf } from "./transport.js"

const webFlag = Flag.Boolean("web").pipe(Flag.withDescription("the web console: a loopback server that prints the URL to open (default: the terminal console, on Bun)"),
  Flag.withoutNegation, Flag.withDefault(false))
const portFlag = Flag.Int("port").pipe(Flag.withMetavar("n"), Flag.withDescription("--web: the web console's port (default: a free one)"), Flag.optional)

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

/** The console's process, its stdio the terminal's: its exit code (127 when it did not start). Interrupted, it is sent
 *  SIGTERM, and the command waits for it to restore the terminal. */
const runConsole = (command: string, args: ReadonlyArray<string>, env: Record<string, string | undefined>) =>
  Effect.callback<{ readonly code: number; readonly error?: string }>((resume) => {
    const child = spawn(command, args, { env, stdio: "inherit" })
    child.on("error", (x) => resume(Effect.succeed({ code: 127, error: firstLine(x) })))
    child.on("close", (code, signal) => resume(Effect.succeed({ code: code ?? (signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1) })))
    return Effect.sync(() => { child.kill("SIGTERM") })
  })

export const consoleCommand = Command.make("console", { web: webFlag, port: portFlag }, ({ web, port }) => Effect.gen(function* () {
  const shared = yield* root
  if (Option.isSome(port) && !web) return yield* mistake("--port is the web console's: give --web too")
  const where = yield* whereOf(shared, "console")
  if (Option.isNone(where.url))
    return yield* mistake("console reads a running application over HTTP: give --url (shem dev and shem serve print it), a target with a url, or $SHEM_URL")
  const types = actorsOf(Option.getOrThrow(where.app)).map((a) => a.name as string)
  if (types.length === 0) return yield* mistake("the application has no actors: the console shows actors")
  const pkg = consolePackage(process.env, process.cwd())
  if (pkg === undefined)
    return yield* mistake("shem-console is not installed: npm install shem-console (or give its folder in $SHEM_CONSOLE)")
  const args = ["--url", where.url.value, "--types", types.join(","), ...(shared.json ? ["--json"] : []),
    ...(Option.isSome(port) ? ["--port", String(port.value)] : [])]
  const env = { ...process.env, SHEM_CONSOLE_HEADERS: JSON.stringify(Object.fromEntries(where.headers)) }
  const [command, entry] = web
    ? [process.execPath, join(pkg, "src", "web", "main.ts")]
    : [process.env.SHEM_CONSOLE_BUN ?? "bun", join(pkg, "src", "tui", "main.ts")]
  const ran = yield* runConsole(command, [entry, ...args], env)
  if (ran.error !== undefined) {
    yield* say("failed", web ? `the web console did not start: ${ran.error}`
      : `the terminal console runs on Bun, which did not start (${ran.error}): install Bun 1.3.14 or later, or use shem console --web`)
    return yield* new Done({ code: 1 })
  }
  if (ran.code !== 0) return yield* new Done({ code: ran.code })
})).pipe(
  Command.withDescription("the console: the application's actors, one actor's state and the live tail, in the terminal (on Bun) or, with --web, in a browser"),
  Command.withExamples([
    { command: "shem console --url http://localhost:8787", description: "the terminal console over a running shem dev" },
    { command: "shem console --web --url http://localhost:8787", description: "the web console: prints the URL to open" }
  ]))
