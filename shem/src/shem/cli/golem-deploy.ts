/**
 * `shem deploy golem`'s reading (ticket 76): golem.yaml, as far as the command needs it (the environments, the HTTP
 * API deployment that serves Shem's router, the local server's HTTP port), and shem-golem's deploy report, read line by
 * line as it comes (the deployment made current, whether traffic was held, each component's revision, the agents moved
 * and those left behind). The deploy itself is shem-golem's `scripts/deploy.mjs`, which the command runs as `npm run
 * deploy` does; nothing here talks to Golem.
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

// ---------------------------------------------------------------- the deploy's report

/** An agent the deploy left on its old revision: its component, its name, and Golem's reason. */
export interface LeftBehind { readonly component: string; readonly agent: string; readonly reason: string }
/** What shem-golem's deploy reported, as `deploy golem --json` gives it. */
export interface GolemReport {
  deployment: number | null
  readonly components: Array<{ name: string; revision: number }>
  moved: number
  skipped: boolean
  readonly failed: Array<LeftBehind>
  held: boolean
  window: number | undefined
  /** The command that switches forward, when the deploy left the earlier deployment current. */
  forward: string | undefined
  /** A line of Golem's said the server was not reached, or refused the credentials. */
  unreachable: boolean
  unauthorized: boolean
}
export const emptyReport = (): GolemReport => ({ deployment: null, components: [], moved: 0, skipped: false, failed: [], held: false, window: undefined,
  forward: undefined, unreachable: false, unauthorized: false })

const DEPLOY = "shem-golem deploy: ", UPDATE = "shem-golem update-agents: "
/** An agent's name and the reason after it (`Type(args): reason`). */
const agentAndReason = (component: string, text: string): LeftBehind => {
  const m = /^(.*?\)): (.*)$/.exec(text)
  return m === null ? { component, agent: text, reason: "" } : { component, agent: m[1]!, reason: m[2]! }
}
/** One line of the deploy's output (its own, update-agents', or Golem's passed through), read into `r`. */
export const readLine = (r: GolemReport, line: string): void => {
  if (line.startsWith(UPDATE)) {
    const t = line.slice(UPDATE.length)
    let m = /^(.+?): refused: (.*)$/.exec(t)
    if (m !== null) { r.failed.push(agentAndReason(m[1]!, m[2]!)); return }
    m = /^(.+?): failed, so it stays on its old code: (.*)$/.exec(t)
    if (m !== null) r.failed.push(agentAndReason(m[1]!, m[2]!))
    return
  }
  if (line.startsWith(DEPLOY)) {
    const t = line.slice(DEPLOY.length)
    let m: RegExpExecArray | null
    if ((m = /^switched back to deployment \d+ (\d+) ms after deployment (\d+) became current/.exec(t)) !== null) {
      r.window = Number(m[1]); r.deployment = Number(m[2]); r.held = false
    } else if ((m = /^deployment (\d+) is current, its new revisions loaded before it/.exec(t)) !== null) {
      r.deployment = Number(m[1]); if (r.window === undefined) r.held = true
    } else if ((m = /^switched to deployment (\d+) in /.exec(t)) !== null) r.deployment = Number(m[1])
    else if ((m = /^(.+?): revision (\d+) answered in /.exec(t)) !== null) {
      const name = m[1]!, revision = Number(m[2])
      const known = r.components.find((c) => c.name === name)
      if (known === undefined) r.components.push({ name, revision }); else known.revision = revision
    } else if ((m = /^(.+?): \d+ Shem agents below revision \d+; (\d+) updates asked/.exec(t)) !== null) r.moved += Number(m[2])
    else if (/^agent updates skipped/.test(t)) r.skipped = true
    else if ((m = /still current: switch to the new one with (golem deploy --revision \d+.*)$/.exec(t)) !== null) r.forward = m[1]!.trim()
    return
  }
  // (Golem's own lines: a server not reached, or credentials refused)
  if (/connection refused|tcp connect error|error trying to connect|ECONNREFUSED|failed to connect|dns error/i.test(line)) r.unreachable = true
  else if (/\b401\b|unauthori[sz]ed|authentication failed|invalid token/i.test(line)) r.unauthorized = true
}

/** `golem --version`'s answer: whether shem-golem supports it (Golem 1.6, the manifest's `manifestVersion`). */
export const SUPPORTED_GOLEM = "1.6"
export const golemVersionOf = (text: string): string | undefined => /(\d+\.\d+\.\d+)/.exec(text)?.[1]
export const supportedGolem = (version: string): boolean => version.startsWith(`${SUPPORTED_GOLEM}.`)
