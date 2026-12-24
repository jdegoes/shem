/**
 * `shem deploy golem`'s reading (ticket 76): golem.yaml, as far as the command needs it (the environments, the HTTP
 * API deployment that serves Shem's router, the local server's HTTP port), what Golem's own lines say (a server not
 * reached, credentials refused), and the shape of shem-golem's deploy library (`shem-golem/deploy`), which the command
 * calls in process and whose typed result it reports. Nothing here talks to Golem.
 */

// ---------------------------------------------------------------- golem.yaml: a reader of the YAML it uses

/** A YAML value: what this reader returns. */
export type Yaml = string | number | boolean | null | ReadonlyArray<Yaml> | { readonly [key: string]: Yaml }
interface Line { readonly indent: number; readonly text: string }

/** A line with its comment taken off (a `#` at the start or after a space, outside quotes). */
const uncommented = (line: string): string => {
  let quote: string | undefined
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quote !== undefined) { if (c === quote) quote = undefined; continue }
    if (c === "\"" || c === "'") quote = c
    else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]!))) return line.slice(0, i)
  }
  return line
}
/** Where a `key: value` line's key ends (its `:` followed by a space or the end), outside quotes and brackets. */
const colonOf = (text: string): number => {
  let quote: string | undefined, depth = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote !== undefined) { if (c === quote) quote = undefined; continue }
    if (c === "\"" || c === "'") quote = c
    else if (c === "{" || c === "[") depth++
    else if (c === "}" || c === "]") depth--
    else if (c === ":" && depth === 0 && (i + 1 === text.length || text[i + 1] === " ")) return i
  }
  return -1
}
const unquoted = (s: string): string => {
  const t = s.trim()
  if (t.length >= 2 && t.startsWith("\"") && t.endsWith("\"")) { try { return JSON.parse(t) as string } catch { return t.slice(1, -1) } }
  if (t.length >= 2 && t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'")
  return t
}
/** A flow value (`{ a: b, c: [1, 2] }`), read by a small recursive reader. */
const flow = (text: string): Yaml => {
  let i = 0
  const space = () => { while (i < text.length && /\s/.test(text[i]!)) i++ }
  const value = (stops: string): Yaml => {
    space()
    if (text[i] === "{") {
      i++
      const o: Record<string, Yaml> = {}
      for (space(); text[i] !== "}" && i < text.length; space()) {
        const key = unquoted(word(":"))
        i++
        o[key] = value(",}")
        space()
        if (text[i] === ",") i++
      }
      i++
      return o
    }
    if (text[i] === "[") {
      i++
      const a: Array<Yaml> = []
      for (space(); text[i] !== "]" && i < text.length; space()) {
        a.push(value(",]"))
        space()
        if (text[i] === ",") i++
      }
      i++
      return a
    }
    return scalar(word(stops))
  }
  const word = (stops: string) => {
    const start = i
    let quote: string | undefined
    for (; i < text.length; i++) {
      const c = text[i]!
      if (quote !== undefined) { if (c === quote) quote = undefined; continue }
      if (c === "\"" || c === "'") quote = c
      else if (stops.includes(c)) break
    }
    return text.slice(start, i)
  }
  return value("")
}
const scalar = (raw: string): Yaml => {
  const t = raw.trim()
  if (t.startsWith("{") || t.startsWith("[")) return flow(t)
  if (t.startsWith("\"") || t.startsWith("'")) return unquoted(t)
  if (t === "" || t === "~" || t === "null") return null
  if (t === "true") return true
  if (t === "false") return false
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  return t
}

/**
 * golem.yaml read: block maps and sequences, flow values, quoted and plain scalars (block scalars, `|` and `>`, read as
 * their lines joined). Enough for the keys `deploy golem` reads; anything else Golem's own parser checks.
 */
export const readYaml = (text: string): Yaml => {
  const trimmed = text.trim()
  if (trimmed.startsWith("{")) { try { return JSON.parse(trimmed) as Yaml } catch { /* read as YAML below */ } }
  const lines: Array<Line> = []
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(---|\.\.\.)\s*$/.test(raw)) continue
    const t = uncommented(raw).trimEnd()
    if (t.trim() === "") continue
    lines.push({ indent: t.length - t.trimStart().length, text: t.trimStart() })
  }
  let i = 0
  const isItem = (l: Line) => l.text === "-" || l.text.startsWith("- ")
  const valueAfter = (rest: string, indent: number): Yaml => {
    if (rest === "|" || rest === ">" || /^[|>][+-]?\d*$/.test(rest)) {
      const parts: Array<string> = []
      while (i < lines.length && lines[i]!.indent > indent) parts.push(lines[i++]!.text)
      return parts.join(rest.startsWith("|") ? "\n" : " ")
    }
    if (rest !== "") return scalar(rest)
    const next = lines[i]
    if (next === undefined) return null
    if (next.indent > indent) return block(next.indent)
    if (next.indent === indent && isItem(next)) return block(indent)
    return null
  }
  const block = (indent: number): Yaml => {
    const first = lines[i]!
    if (isItem(first)) {
      const items: Array<Yaml> = []
      while (i < lines.length && lines[i]!.indent === indent && isItem(lines[i]!)) {
        const content = lines[i]!.text.slice(1).trimStart()
        if (content === "") { i++; items.push(valueAfter("", indent)); continue }
        if (!content.startsWith("{") && !content.startsWith("[") && colonOf(content) > 0) {
          // (an item that is a map: its first key on the item's line, the rest below it, indented as that key is)
          const inner = indent + (lines[i]!.text.length - content.length)
          lines[i] = { indent: inner, text: content }
          items.push(block(inner))
        } else { i++; items.push(scalar(content)) }
      }
      return items
    }
    const map: Record<string, Yaml> = {}
    while (i < lines.length && lines[i]!.indent === indent && !isItem(lines[i]!)) {
      const { text: t } = lines[i]!
      const at = colonOf(t)
      i++
      if (at < 0) continue
      map[unquoted(t.slice(0, at))] = valueAfter(t.slice(at + 1).trim(), indent)
    }
    return map
  }
  return lines.length === 0 ? null : block(lines[0]!.indent)
}

// ---------------------------------------------------------------- golem.yaml: what deploy golem reads

/** The agent type of Shem's router, which the HTTP API deployment must serve, and the path it is mounted at. */
export const ROUTER = "ShemHttp"
export const ROUTER_PATH = "/shem"
/** The local server's HTTP port for HTTP API deployments, unless the manifest sets `localServer.customRequestPort`. */
export const LOCAL_HTTP_PORT = 9006

const obj = (y: Yaml | undefined): Readonly<Record<string, Yaml>> =>
  y !== null && y !== undefined && typeof y === "object" && !Array.isArray(y) ? y as Record<string, Yaml> : {}
const arr = (y: Yaml | undefined): ReadonlyArray<Yaml> => Array.isArray(y) ? y : []

export interface GolemEnvironment { readonly name: string; readonly isDefault: boolean; readonly server: "local" | "cloud" | "custom" }
export interface GolemManifest {
  readonly app: string | undefined
  readonly environments: ReadonlyArray<GolemEnvironment>
  /** Each environment's HTTP API deployments. */
  readonly deployments: Readonly<Record<string, ReadonlyArray<Readonly<Record<string, Yaml>>>>>
  /** `localServer` (merged from the manifest's `includes`). */
  readonly localServer: Readonly<Record<string, Yaml>>
  /** The include patterns, for the caller to read (`localServer` from them). */
  readonly includes: ReadonlyArray<string>
}
/** golem.yaml's text, read for `deploy golem`. */
export const manifestOf = (text: string): GolemManifest => {
  const y = obj(readYaml(text))
  const environments = Object.entries(obj(y.environments)).map(([name, e]) => {
    const server = obj(e).server
    return { name, isDefault: obj(e).default === true, server: server === "local" ? "local" : server === "cloud" ? "cloud" : server === undefined || server === null ? (name === "cloud" ? "cloud" : "local") : "custom" } as const
  })
  const deployments: Record<string, ReadonlyArray<Readonly<Record<string, Yaml>>>> = {}
  for (const [env, list] of Object.entries(obj(obj(y.httpApi).deployments))) deployments[env] = arr(list).map(obj)
  return { app: typeof y.app === "string" ? y.app : undefined, environments, deployments, localServer: obj(y.localServer),
    includes: arr(y.includes).filter((p): p is string => typeof p === "string") }
}
/** Whether any HTTP API deployment of the manifest serves Shem's router. */
export const servesRouter = (m: GolemManifest): boolean => Object.values(m.deployments).some((list) => list.some((d) => ROUTER in obj(d.agents)))
/** The environment `-L`, `-C`, `-E <env>` or none picks, as Golem picks it: with none, the one marked `default:
 *  true`, else the first declared. */
export const environmentOf = (m: GolemManifest, picked: string | undefined): GolemEnvironment | string => {
  if (picked === undefined) {
    const e = m.environments.find((e) => e.isDefault) ?? m.environments[0]
    return e ?? "golem.yaml declares no environment: add local (and cloud) under environments"
  }
  return m.environments.find((e) => e.name === picked) ?? `golem.yaml has no environment ${JSON.stringify(picked)}: it has ${m.environments.map((e) => e.name).join(", ") || "none"}`
}
/** The router's base URL in an environment, from its HTTP API deployment that serves `ShemHttp`; or what is missing. */
export const routerUrlOf = (m: GolemManifest, env: GolemEnvironment): { readonly url: string } | { readonly missing: string } => {
  const d = (m.deployments[env.name] ?? []).find((d) => ROUTER in obj(d.agents))
  if (d === undefined) return { missing: `golem.yaml has no HTTP API deployment for the ${env.name} environment that serves Shem's router: add one under httpApi.deployments.${env.name} with the agent ${ROUTER}` }
  const scheme = typeof d.scheme === "string" ? d.scheme : env.server === "local" ? "http" : "https"
  let host: string
  if (typeof d.domain === "string") host = d.domain
  else if (typeof d.subdomain === "string" && env.server === "local") {
    const port = typeof m.localServer.customRequestPort === "number" ? m.localServer.customRequestPort : LOCAL_HTTP_PORT
    host = `${d.subdomain}.localhost:${port}`
  } else if (typeof d.subdomain === "string" && env.server === "cloud") host = `${d.subdomain}.apps.golem.cloud`
  else return { missing: `golem.yaml's HTTP API deployment of ${ROUTER} for the ${env.name} environment has no domain: give it a domain (a subdomain resolves only on Golem's local server and cloud)` }
  return { url: `${scheme}://${host}${ROUTER_PATH}` }
}

// ---------------------------------------------------------------- the deploy: shem-golem's library

/** An agent the deploy left on its old revision: its component, its name, and Golem's reason. */
export interface LeftBehind { readonly component: string; readonly agent: string; readonly reason: string }
/** What shem-golem's `deploy` resolves to (its deploy.mjs says each field). */
export interface GolemDeployResult {
  readonly code: number
  readonly failure?: { readonly kind: "stopped" | "did-not-start" | "unreachable" | "unauthorized" | "agents-left" | "unsupported-sdk" | "gate-default-missing" | "drain-unfinished" | "failed"; readonly message: string } | undefined
  readonly deployment: number | null
  readonly components: ReadonlyArray<{ readonly name: string; readonly revision: number }>
  readonly held: boolean
  readonly window?: number | undefined
  readonly agents: { readonly moved: number; readonly skipped: boolean; readonly failed: ReadonlyArray<LeftBehind> }
  readonly forward?: string | undefined
}
/** shem-golem's deploy library, as the command calls it. */
export interface GolemDeployer {
  readonly deploy: (options: {
    readonly args: ReadonlyArray<string>
    readonly skipAgentUpdates: boolean
    /** Decision 670: how long, ms, the work in flight may take to end once a deploy across Shem's protocol shuts its
     *  gate (shem-golem's default when absent; an older shem-golem takes none). */
    readonly drainBound?: number | undefined
    readonly cwd: string
    readonly env: Readonly<Record<string, string | undefined>>
    readonly out: (line: string) => void
    readonly err: (line: string) => void
    readonly golemOutput: (line: string) => void
    readonly signal: AbortSignal
  }) => Promise<GolemDeployResult>
  /** The environment's deployments, newest first (ticket 77); rejects with an Error whose `kind` is "unreachable",
   *  "unauthorized", "none" (nothing deployed there) or "failed". An older shem-golem has none. */
  readonly deployments?: (options: {
    readonly args: ReadonlyArray<string>
    readonly cwd: string
    readonly env: Readonly<Record<string, string | undefined>>
  }) => Promise<GolemHistory>
  /** Makes an earlier deployment current and moves Shem's agents to it (ticket 77): never rejects but for a bug. An
   *  older shem-golem has none. */
  readonly rollback?: (options: {
    readonly args: ReadonlyArray<string>
    readonly cwd: string
    readonly env: Readonly<Record<string, string | undefined>>
    readonly to: number | undefined
    readonly skipAgentUpdates: boolean
    /** Decision 674: how long, ms, the work in flight may take to end once a rollback across Shem's protocol shuts its
     *  gate, before its switch (shem-golem's default when absent; an older shem-golem takes none). */
    readonly drainBound?: number | undefined
    readonly out: (line: string) => void
    readonly err: (line: string) => void
  }) => Promise<GolemRollbackResult>
}
/** What shem-golem's `rollback` resolves to (its deploy.mjs says each field). */
export interface GolemRollbackResult {
  readonly code: number
  readonly failure: { readonly kind: string; readonly message: string } | null
  readonly deployment: GolemHistory["deployments"][number] | null
  readonly previous: GolemHistory["deployments"][number] | null
  readonly agents: { readonly moved: number; readonly skipped: boolean; readonly failed: ReadonlyArray<LeftBehind>; readonly undecodable?: ReadonlyArray<Undecodable> }
}
/** An actor the rolled-back code cannot read: its component and agent, the actor and key, and why. */
export interface Undecodable { readonly component: string; readonly agent: string; readonly actor: string; readonly key: string; readonly reason: string }
/** What shem-golem's `deployments` resolves to. */
export interface GolemHistory {
  readonly environment: string
  readonly current: number | undefined
  readonly deployments: ReadonlyArray<{
    readonly revision: number
    readonly version: string | null
    readonly hash: string | null
    readonly created: string | null
    readonly components: ReadonlyArray<{ readonly name: string; readonly revision: number }>
  }>
}

/** What one of Golem's own lines says: its server not reached, or the credentials refused. */
export const golemSays = (line: string): "unreachable" | "unauthorized" | undefined =>
  /connection refused|tcp connect error|error trying to connect|ECONNREFUSED|failed to connect|dns error/i.test(line) ? "unreachable"
    : /\b401\b|unauthori[sz]ed|authentication failed|invalid token/i.test(line) ? "unauthorized" : undefined

/** `golem --version`'s answer: whether shem-golem supports it (Golem 1.6, the manifest's `manifestVersion`). */
export const SUPPORTED_GOLEM = "1.6"
export const golemVersionOf = (text: string): string | undefined => /(\d+\.\d+\.\d+)/.exec(text)?.[1]
export const supportedGolem = (version: string): boolean => version.startsWith(`${SUPPORTED_GOLEM}.`)
