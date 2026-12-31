/**
 * The command line both hosts read (`shem console`, which the `shem` CLI hands on): where the application is, its
 * actor types, the first screen, and the credentials, which come from the environment only, never from argv
 * (a process's argv is visible to every user of the machine).
 *
 *     --url <base>          the application (required)
 *     --types <a,b,...>     its actor types (the shem CLI reads them from the module)
 *     --token-env <NAME>    a bearer token in $NAME, sent as `Authorization: Bearer ...`
 *     --port <n>            the web backend's port (web only; default 0, a free one)
 *     --json                the web backend's start line as JSON (web only)
 *     --name <name>         the connection's name, which deep links carry (default: local on loopback, else the
 *                           URL's host)
 *     --production          the connection is production: each write asks for a typed confirmation
 *     --provider <name>     its provider (memory, sqlite, effect-cluster, cloudflare, golem), for the cost notice
 *                           and what the list may read (C11, ticket 200); unknown when absent, until #253
 *     [link]                the first screen, a deep link (routes.ts): /, /events, /actors/<type>/<key>?tab=events,
 *                           each with ?connection=<name>
 *
 * The terminal's own (`parseTerminalOptions`, ticket 336), where `--url` is optional (without it the terminal opens a
 * saved connection: src/tui/start.ts):
 *
 *     --connection <name>   open the saved connection of this name
 *     --read-only           every write off on the connection opened
 *     --headers-fd <n>      the headers as a JSON object read from file descriptor n (`shem console` writes them to a
 *                           pipe, so no token is in the console's argv or environment); read by main.ts, which hands
 *                           them over as `$SHEM_CONSOLE_HEADERS` is read here
 *
 * `$SHEM_CONSOLE_HEADERS`, a JSON object, adds headers (the shem CLI's `-H`), as the token does.
 *
 * The terminal's colours (`colour`): none with `--no-color` or `$NO_COLOR` set (no-color.org); else
 * `$SHEM_CONSOLE_COLORS` (`256`, `16` or `none`) when set; else 256 when `$COLORTERM` or `$TERM` says so
 * (`truecolor`, `24bit`, `*-256color`), none for `TERM=dumb`, and 16 otherwise.
 */
import { copy } from "./copy.ts"
import type { Provider } from "./live.ts"

/** The providers `--provider` names. */
export const PROVIDERS: ReadonlyArray<Provider> = ["memory", "sqlite", "effect-cluster", "cloudflare", "golem"]

const U = copy.usage

export type ColourMode = "256" | "16" | "none"

export const colourModeOf = (env: Readonly<Record<string, string | undefined>>, noColor = false): ColourMode => {
  if (noColor || (env.NO_COLOR ?? "") !== "") return "none"
  const asked = env.SHEM_CONSOLE_COLORS
  if (asked === "256" || asked === "16" || asked === "none") return asked
  if (/truecolor|24bit/i.test(env.COLORTERM ?? "") || /256col|direct|truecolor/i.test(env.TERM ?? "")) return "256"
  if (env.TERM === "dumb") return "none"
  return "16"
}

export interface Options {
  readonly url: string
  readonly types: ReadonlyArray<string>
  readonly headers: Readonly<Record<string, string>>
  readonly port: number
  readonly json: boolean
  readonly path: string | undefined
  readonly colour: ColourMode
  readonly name: string | undefined
  readonly production: boolean
  readonly provider: Provider | undefined
}

/** The terminal's options: `--url` may be absent, and it has its own flags. */
export interface TerminalOptions extends Omit<Options, "url"> {
  readonly url: string | undefined
  readonly connection: string | undefined
  readonly readOnly: boolean
  /** `--token-env`'s variable's name (a saved connection records it, never the token). */
  readonly tokenEnv: string | undefined
  readonly headersFd: number | undefined
}

export class UsageError extends Error {}

/** The web's command line (src/web/main.ts): `--url` required. */
export const parseOptions = (argv: ReadonlyArray<string>, env: Readonly<Record<string, string | undefined>>): Options => {
  const o = parse(argv, env, false)
  if (o.url === undefined) throw new UsageError(U.noUrl)
  return { url: o.url, types: o.types, headers: o.headers, port: o.port, json: o.json, path: o.path, colour: o.colour, name: o.name, production: o.production, provider: o.provider }
}

/** The terminal's command line (src/tui/main.ts): the same words, `--url` optional, and the terminal's own flags. */
export const parseTerminalOptions = (argv: ReadonlyArray<string>, env: Readonly<Record<string, string | undefined>>): TerminalOptions =>
  parse(argv, env, true)

const parse = (argv: ReadonlyArray<string>, env: Readonly<Record<string, string | undefined>>, terminal: boolean): TerminalOptions => {
  let url: string | undefined, types: Array<string> = [], tokenEnv: string | undefined, port = 0, json = false
  let path: string | undefined, noColor = false, name: string | undefined, production = false
  let connection: string | undefined, readOnly = false, headersFd: number | undefined, provider: Provider | undefined
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    const value = () => {
      const v = argv[++i]
      if (v === undefined) throw new UsageError(U.needsValue(a))
      return v
    }
    if (a === "--url") url = value()
    else if (a === "--types") types = value().split(",").map((t) => t.trim()).filter((t) => t !== "")
    else if (a === "--token-env") tokenEnv = value()
    else if (a === "--port") {
      port = Number(value())
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError(U.noPort(argv[i]!))
    } else if (a === "--json") json = true
    else if (a === "--no-color") noColor = true
    else if (a === "--name") {
      name = value()
      if (name.trim() === "") throw new UsageError(U.noName)
    } else if (a === "--production") production = true
    else if (a === "--provider") {
      const v = value()
      if (!(PROVIDERS as ReadonlyArray<string>).includes(v)) throw new UsageError(U.noProvider(v, PROVIDERS))
      provider = v as Provider
    }
    else if (terminal && a === "--connection") {
      connection = value()
      if (connection.trim() === "") throw new UsageError(U.noName)
    } else if (terminal && a === "--read-only") readOnly = true
    else if (terminal && a === "--headers-fd") {
      headersFd = Number(value())
      if (!Number.isInteger(headersFd) || headersFd < 3) throw new UsageError(U.noFd(argv[i]!))
    } else if (a.startsWith("-")) throw new UsageError(U.unknownFlag(a))
    else if (path === undefined) path = a
    else throw new UsageError(U.onePath(path, a))
  }
  if (url !== undefined) try { new URL(url) } catch { throw new UsageError(U.badUrl(url)) }
  if (url !== undefined && connection !== undefined) throw new UsageError(U.urlOrConnection)
  const headers: Record<string, string> = {}
  const extra = env.SHEM_CONSOLE_HEADERS
  if (extra !== undefined && extra !== "") {
    let parsed: unknown
    try { parsed = JSON.parse(extra) } catch { throw new UsageError(U.badHeaders) }
    for (const [k, v] of Object.entries(parsed as object)) if (typeof v === "string") headers[k] = v
  }
  // (with the headers handed over on a descriptor, `shem console` read the token: the variable is only named here)
  if (tokenEnv !== undefined && headersFd === undefined) {
    if (url === undefined) throw new UsageError(U.tokenWithoutUrl)
    const token = env[tokenEnv]
    if (token === undefined || token === "") throw new UsageError(U.noToken(tokenEnv))
    headers.authorization = `Bearer ${token}`
  }
  return {
    url: url?.replace(/\/+$/, ""), types, headers, port, json, path, colour: colourModeOf(env, noColor), name, production, provider,
    connection, readOnly, tokenEnv, headersFd
  }
}
