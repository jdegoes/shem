/**
 * The web backend's pure rules (ticket 191): which connection a request is for, a tab's session, the job watch, and
 * redaction. No I/O here, so the unit tier tests each rule alone (test/unit/backend-session.test.ts).
 *
 * - **A session per tab.** The backend holds every connection it was given; a tab's connection is the one its address
 *   names (a deep link's `connection=`, routes.ts), so two tabs on two connections never share one. A tab reaches
 *   Shem as `/connections/<name>/shem/<route>`, and its events as `/connections/<name>/events`; `/shem/<route>` is the
 *   first connection's (the page of one connection, ticket 189).
 * - **The job watch.** A job event on any saved connection reaches every open tab, marked when it comes from another
 *   connection than the tab's (`web-301`). The job service is #266's: until it lands no event comes, and the job
 *   routes answer "not served".
 * - **Redaction.** What the backend forwards to a model, and what it hands back, has every secret it holds (each
 *   connection's header values, the model's key) replaced, so neither reaches the model nor the page.
 * - **The environment.** The connections, hosted modules and model the web process is given in its environment
 *   (`webOptionsOf`), and the environment a hosted module gets: the backend's, less every secret (`childEnvOf`), so
 *   the application's code, run for What-if or a preview, holds neither a token nor the model's key.
 */
import { conn } from "../core/connections.ts"
import { copy } from "../core/copy.ts"
import type { ConnectionInfo } from "../core/domain.ts"
import { type Identity, identityOf } from "../core/frame.ts"
import { land, type Landing } from "../core/routes.ts"
import type { Connection } from "../core/client.ts"
import type { Provider } from "../core/live.ts"
import { PROVIDERS } from "../core/options.ts"

/** A connection as the backend holds it: what the page may know, and the headers (the token) only it sends. */
export interface Held extends Connection {
  readonly headers: Readonly<Record<string, string>>
}

/** What the page is told of the backend's connections: never their headers. */
export const infosOf = (held: ReadonlyArray<Held>): ReadonlyArray<ConnectionInfo> => held.map((c) => conn(c))

/** Who the console acts as with `headers` (frame.ts's `identityOf`), as a field of what the page is told: the page
 *  learns the identity, never the credential it comes from. */
export const identityAt = async (headers: Readonly<Record<string, string>>, user: string | undefined): Promise<{ readonly identity?: Identity }> => {
  const identity = await identityOf(headers, user)
  return identity === undefined ? {} : { identity }
}

/** Two connections may not share a name: a link names one. */
export const duplicateNames = (held: ReadonlyArray<Held>): ReadonlyArray<string> => {
  const names = infosOf(held).map((c) => c.name)
  return [...new Set(names.filter((n, i) => names.indexOf(n) !== i))]
}

/** A request's target: the connection it names and the route on it, or `undefined` when it names none. */
export type Target =
  | { readonly kind: "shem"; readonly connection: string | undefined; readonly route: string }
  | { readonly kind: "events"; readonly connection: string | undefined; readonly query: string }

/** `/shem/<route>` (the first connection), `/connections/<name>/shem/<route>`, `/connections/<name>/events?...`. */
export const targetOf = (pathname: string, search: string): Target | undefined => {
  if (pathname === "/shem" || pathname.startsWith("/shem/")) return { kind: "shem", connection: undefined, route: `${pathname.slice(5) || "/"}${search}` }
  const m = /^\/connections\/([^/]+)\/(shem|events)(\/.*)?$/.exec(pathname)
  if (m === null) return undefined
  let name: string
  try { name = decodeURIComponent(m[1]!) } catch { return undefined }
  if (m[2] === "events") return m[3] === undefined ? { kind: "events", connection: name, query: search } : undefined
  return { kind: "shem", connection: name, route: `${m[3] ?? "/"}${search}` }
}

/** The held connection a target names (the first when it names none), or `undefined`. */
export const heldFor = (held: readonly [Held, ...Array<Held>], connection: string | undefined): Held | undefined =>
  connection === undefined ? held[0] : held.find((c) => conn(c).name === connection)

/** A tab's session: where its address lands (routes.ts) and the base its client reaches Shem by. */
export interface TabSession extends Landing {
  readonly base: string
  readonly events: string
}

export const tabSession = (link: string | undefined, connections: readonly [ConnectionInfo, ...Array<ConnectionInfo>]): TabSession => {
  const landing = land(link, connections)
  const at = `/connections/${encodeURIComponent(conn(landing.connection).name)}`
  return { ...landing, base: `${at}/shem`, events: `${at}/events` }
}

// ---------------------------------------------------------------- the job watch

/** A job's state as the job service (#266) reports it. */
export type JobState = "queued" | "running" | "paused" | "done" | "failed" | "cancelled"

export interface JobEvent {
  readonly connection: string
  readonly job: string
  readonly state: JobState
  readonly at: string
}

export interface OpenTab {
  readonly tab: string
  readonly connection: string
}

/** What a tab is told of a job: the job, where it ran, and whether that is another connection than the tab's. */
export interface Notification {
  readonly tab: string
  readonly connection: string
  readonly job: string
  readonly state: JobState
  readonly elsewhere: boolean
}

/** The states a person is told of: a job that needs them or has ended. */
const NOTIFIES: ReadonlySet<JobState> = new Set(["paused", "done", "failed", "cancelled"])

/** The notifications one job event makes: one per open tab, when it is on a saved connection and a state worth
 *  telling; none otherwise. */
export const notificationsOf = (saved: ReadonlyArray<string>, tabs: ReadonlyArray<OpenTab>, event: JobEvent): ReadonlyArray<Notification> =>
  !saved.includes(event.connection) || !NOTIFIES.has(event.state) ? []
    : tabs.map((t) => ({ tab: t.tab, connection: event.connection, job: event.job, state: event.state, elsewhere: t.connection !== event.connection }))

/** The notifications a run of job events makes, in order; a job's repeated state tells once. */
export const watch = (saved: ReadonlyArray<string>, tabs: ReadonlyArray<OpenTab>, events: ReadonlyArray<JobEvent>): ReadonlyArray<Notification> => {
  const last = new Map<string, JobState>()
  return events.flatMap((e) => {
    const id = `${e.connection}\u0000${e.job}`
    if (last.get(id) === e.state) return []
    last.set(id, e.state)
    return notificationsOf(saved, tabs, e)
  })
}

// ---------------------------------------------------------------- redaction

export const REDACTED = "[redacted]"

/** The secrets the backend holds: each connection's header values (and a bearer token without its scheme), and the
 *  model's key. Short values (under eight characters) are no secret, and would redact ordinary words. */
export const secretsOf = (held: ReadonlyArray<Held>, modelKey: string | undefined): ReadonlyArray<string> => {
  const out = new Set<string>()
  for (const c of held) for (const v of Object.values(c.headers)) {
    out.add(v)
    const bare = /^(?:bearer|basic|token)\s+(.+)$/i.exec(v)
    if (bare !== null) out.add(bare[1]!)
  }
  if (modelKey !== undefined) out.add(modelKey)
  return [...out].filter((s) => s.length >= 8).sort((a, b) => b.length - a.length)
}

/** `text` with every secret replaced, and the secrets' JSON-escaped forms too. */
export const redact = (text: string, secrets: ReadonlyArray<string>): string => {
  let out = text
  for (const s of secrets) for (const form of new Set([s, JSON.stringify(s).slice(1, -1), encodeURIComponent(s)])) out = out.split(form).join(REDACTED)
  return out
}

// ---------------------------------------------------------------- the environment

/** A module the backend hosts in memory (hosted.ts): a connection (C1), the rollback preview (C20) or What-if's
 *  private copy (C28, not listed). */
export interface HostedSpec {
  readonly name: string
  /** The application module's path. */
  readonly app: string
  /** `connection` (C1, the default), `preview` (C20) or `whatif` (C28, not listed). */
  readonly role?: "connection" | "preview" | "whatif" | undefined
  /** Added to the module's environment (after the secrets are taken out of the backend's). */
  readonly env?: Readonly<Record<string, string>> | undefined
}

/** What the web process reads from its environment, beside the command line's one connection. */
export interface WebEnv {
  readonly connections: ReadonlyArray<Held>
  readonly hosted: ReadonlyArray<HostedSpec>
  readonly model: { readonly url: string; readonly key: string } | undefined
}

/** A mistake in the web process's environment, which it prints as a usage mistake (exit 2). */
export class EnvError extends Error {}

type Env = Readonly<Record<string, string | undefined>>

const listOf = (env: Env, name: string): ReadonlyArray<Record<string, unknown>> => {
  const text = env[name]
  if (text === undefined || text.trim() === "") return []
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new EnvError(copy.web.env.notJson(name)) }
  if (!Array.isArray(parsed) || parsed.some((e) => typeof e !== "object" || e === null || Array.isArray(e))) throw new EnvError(copy.web.env.notList(name))
  return parsed as ReadonlyArray<Record<string, unknown>>
}

const W = copy.web.env.wants
const text = (name: string, at: number, o: Record<string, unknown>, field: string, optional = false): string | undefined => {
  const v = o[field]
  if (v === undefined && optional) return undefined
  if (typeof v !== "string" || v.trim() === "") throw new EnvError(copy.web.env.field(name, at, field, W.text))
  return v
}
const strings = (name: string, at: number, o: Record<string, unknown>, field: string, wants: string): Record<string, string> => {
  const v = o[field]
  if (v === undefined) return {}
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.values(v).some((x) => typeof x !== "string"))
    throw new EnvError(copy.web.env.field(name, at, field, wants))
  return v as Record<string, string>
}

/** `$SHEM_CONSOLE_CONNECTIONS` (a list of `{name, url, types, production?, headers?, provider?}`), `$SHEM_CONSOLE_HOSTED` (a
 *  list of `{name, app, role?, env?}`) and `$SHEM_CONSOLE_MODEL_URL` with `$SHEM_CONSOLE_MODEL_KEY`, each checked. */
export const webOptionsOf = (env: Env): WebEnv => {
  const C = "SHEM_CONSOLE_CONNECTIONS", H = "SHEM_CONSOLE_HOSTED"
  const connections = listOf(env, C).map((o, at): Held => {
    const name = text(C, at, o, "name")!, url = text(C, at, o, "url")!
    try { new URL(url) } catch { throw new EnvError(copy.web.env.field(C, at, "url", W.url)) }
    const types = o.types
    if (!Array.isArray(types) || types.some((t) => typeof t !== "string")) throw new EnvError(copy.web.env.field(C, at, "types", W.list))
    if (o.production !== undefined && typeof o.production !== "boolean") throw new EnvError(copy.web.env.field(C, at, "production", W.flag))
    if (o.provider !== undefined && !(PROVIDERS as ReadonlyArray<unknown>).includes(o.provider)) throw new EnvError(copy.web.env.field(C, at, "provider", W.provider(PROVIDERS)))
    return {
      name, url: url.replace(/\/+$/, ""), types: types as ReadonlyArray<string>, production: o.production === true, headers: strings(C, at, o, "headers", W.headers),
      ...(o.provider === undefined ? {} : { provider: o.provider as Provider })
    }
  })
  const hosted = listOf(env, H).map((o, at): HostedSpec => {
    const role = o.role
    if (role !== undefined && role !== "connection" && role !== "preview" && role !== "whatif") throw new EnvError(copy.web.env.field(H, at, "role", W.role))
    return { name: text(H, at, o, "name")!, app: text(H, at, o, "app")!, role, env: strings(H, at, o, "env", W.headers) }
  })
  const url = env.SHEM_CONSOLE_MODEL_URL, key = env.SHEM_CONSOLE_MODEL_KEY
  const given = (v: string | undefined) => v !== undefined && v !== ""
  if (given(url) !== given(key)) throw new EnvError(copy.web.env.modelHalf)
  if (given(url)) { try { new URL(url!) } catch { throw new EnvError(copy.web.env.field("SHEM_CONSOLE_MODEL_URL", 0, "url", W.url)) } }
  return { connections, hosted, model: given(url) ? { url: url!, key: key! } : undefined }
}

/** The variables that carry the console's credentials, whatever their values. */
const CREDENTIALS = new Set(["SHEM_CONSOLE_HEADERS", "SHEM_CONSOLE_CONNECTIONS", "SHEM_CONSOLE_MODEL_KEY", "SHEM_CONSOLE_HOSTED"])

/** The environment a hosted module runs with: the backend's, less the variables that carry credentials and every
 *  variable whose value holds one of `secrets` (a `--token-env` variable among them), then `extra`. */
export const childEnvOf = (env: Env, secrets: ReadonlyArray<string>, extra: Readonly<Record<string, string>> = {}): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || CREDENTIALS.has(k) || secrets.some((s) => v.includes(s))) continue
    out[k] = v
  }
  return { ...out, ...extra }
}
