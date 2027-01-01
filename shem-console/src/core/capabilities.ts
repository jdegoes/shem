/**
 * The capability map (C2): what a connection's provider serves, asked once on connect, so every screen decides what to
 * show from it, never from the provider's name (test/unit/no-provider-names.test.ts). Shem has no route listing it
 * yet (S12, ticket 253): until then the map is **probed** from today's routes, one harmless request each, and Connect
 * marks it so (`source: "probed"`). When #253 lands, a map Shem serves is read as it is (`source: "served"`).
 *
 * The probes, in order, each an answer Shem gives today (its guide, HTTP; decision 496):
 *
 * - `list`: `GET /<type>?limit=1`, the first type's live actors (the inspection gate: 401 a token refused, 403
 *   inspection off, which fail the whole connect);
 * - `inspect`: `GET /<type>/<key>` of the actor the list named;
 * - `history`: `GET /<type>/<key>/history?limit=1` (501 where the provider keeps no history);
 * - `methods`: `GET /<type>?methods`, the first type's methods and their JSON Schemas (ticket 459), which wakes no
 *   actor and is a GET, so a read-only connection asks it too (ticket 461). A Shem without the route answers it as
 *   the listing (the query's other parameters are not read): a 200 with no `methods` list is `absent`, never `on`;
 * - `calls`: `GET /?calls&limit=1`;
 * - `events`: `GET /?events`, closed as soon as it answers;
 * - `writes`: `POST /` with a `Trigger-At` that is no time, which every Shem router refuses (400) before it reads the
 *   path, so nothing is written; a router behind a verifier that refuses the token answers 401 first. So 400 says
 *   this connection's writes reach Shem, 401 or 403 that its token only reads (the token's role, `web-288`). Not
 *   sent on a read-only connection, which sends nothing but GETs: its writes are off (read-only) (decision 985).
 *
 * A route that is not one in this Shem (404 for a path it does not know, 405) is `absent`: an older Shem (`web-216`).
 * One that answers 501 is `off`, with Shem's own words and its `instead`. One that could not be asked (no actor to
 * read, no type) is `unknown`, never guessed.
 */
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { copy } from "./copy.ts"
import { traitsOf } from "./cost.ts"
import type { Provider } from "./live.ts"

export const CAPABILITY_NAMES = ["list", "inspect", "history", "methods", "calls", "events", "writes"] as const
export const CapabilityName = Schema.Literals(CAPABILITY_NAMES)
export type CapabilityName = typeof CapabilityName.Type

/** `on` served; `off` the provider answers it is unsupported (501); `absent` no such route in this Shem (older);
 *  `unknown` not asked (nothing to ask it of) or not answered plainly. */
export const CapabilityState = Schema.Literals(["on", "off", "absent", "unknown"])
export type CapabilityState = typeof CapabilityState.Type

export const Capability = Schema.Struct({
  name: CapabilityName,
  state: CapabilityState,
  /** Shem's own words, when it gave any (a 501's `error`, a refusal). */
  said: Schema.NullOr(Schema.String),
  /** What Shem says to use instead (a 501's `instead`). */
  instead: Schema.NullOr(Schema.String)
})
export type Capability = typeof Capability.Type

export const CapabilityMap = Schema.Struct({
  /** `probed` from today's routes; `served` by Shem's own route (S12, #253). */
  source: Schema.Literals(["probed", "served"]),
  capabilities: Schema.Array(Capability)
})
export type CapabilityMap = typeof CapabilityMap.Type

/** Why a connection could not be connected at all: its server did not answer, refused the token, serves no
 *  inspection, or answered what is no Shem answer. */
export const ConnectFailure = Schema.Struct({
  kind: Schema.Literals(["unreachable", "token-refused", "inspection-off", "bad-answer"]),
  /** The request that met it, as `GET /order?limit=1`. */
  route: Schema.String,
  status: Schema.NullOr(Schema.Number),
  message: Schema.String
})
export type ConnectFailure = typeof ConnectFailure.Type

export const ProbeResult = UiSchema.TaggedEnum({
  Probed: { map: CapabilityMap },
  Failed: { failure: ConnectFailure }
})
export type ProbeResult = typeof ProbeResult.Type

/** A capability's state in `map` (`unknown` when the map does not name it). */
export const stateOf = (map: CapabilityMap, name: CapabilityName): CapabilityState =>
  map.capabilities.find((c) => c.name === name)?.state ?? "unknown"

export const capabilityOf = (map: CapabilityMap, name: CapabilityName): Capability =>
  map.capabilities.find((c) => c.name === name) ?? { name, state: "unknown", said: null, instead: null }

/** What an older Shem lacks: the routes it does not have. Empty for a Shem of today. */
export const missingOf = (map: CapabilityMap): ReadonlyArray<CapabilityName> =>
  map.capabilities.filter((c) => c.state === "absent").map((c) => c.name)

/** The token's role, as the writes probe found it: `reader` when Shem refuses its writes, `writer` when they reach
 *  it, `unknown` otherwise (a read-only connection's too: its writes probe is not sent). */
export const roleOf = (map: CapabilityMap): "reader" | "writer" | "unknown" => {
  if (isReadOnly(map)) return "unknown"
  const w = stateOf(map, "writes")
  return w === "off" ? "reader" : w === "on" ? "writer" : "unknown"
}

/** Where a probe asks: the application's base URL, the headers its connection carries, its types, and `fetch`. */
export interface ProbeTarget {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly types: ReadonlyArray<string>
  readonly fetch?: typeof globalThis.fetch | undefined
  /** Each request's bound, in milliseconds (default 10 000). */
  readonly timeoutMs?: number | undefined
  /** The connection's writes are off (`--read-only`, or saved with writes off): no request but a GET leaves the
   *  console, so the writes probe is not sent and `writes` is off (read-only), its role not asked (decision 985). */
  readonly readOnly?: boolean | undefined
  /** The connection's provider, when named: where an inspect applies queued work first (its traits, decision 984;
   *  Golem, decision 514) the probe inspects no actor, so `inspect` and `history` are not asked (decision 986). */
  readonly provider?: Provider | undefined
}

/** The header every probe request carries, so a server's log (and a test's) tells the probe from a screen's reads. */
export const PROBE_HEADER = "shem-console-probe"

/** Writes on a read-only connection: off, and not asked, so no `POST` is sent (decision 985). */
export const readOnlyWrites: Capability = { name: "writes", state: "off", said: copy.capabilities.readOnly, instead: null }

/** Whether the map's writes are off because the connection is read-only, not because Shem refused them. */
export const isReadOnly = (map: CapabilityMap): boolean => {
  const w = map.capabilities.find((c) => c.name === "writes")
  return w !== undefined && w.state === "off" && w.said === copy.capabilities.readOnly
}

interface Answer { readonly status: number; readonly body: unknown }

const said = (body: unknown): string | null => {
  if (body === null || typeof body !== "object") return typeof body === "string" && body !== "" ? body.slice(0, 300) : null
  const e = (body as { error?: unknown }).error
  return typeof e === "string" ? e : e === undefined ? null : JSON.stringify(e)
}
const insteadOf = (body: unknown): string | null => {
  const i = body !== null && typeof body === "object" ? (body as { instead?: unknown }).instead : undefined
  return typeof i === "string" ? i : null
}

/** A probe's answer read as a capability: 2xx on, 501 off, 404 or 405 absent (a route this Shem does not have). */
const fromAnswer = (name: CapabilityName, a: Answer): Capability =>
  a.status >= 200 && a.status < 300 ? { name, state: "on", said: null, instead: null }
    : a.status === 501 ? { name, state: "off", said: said(a.body), instead: insteadOf(a.body) }
    : a.status === 404 || a.status === 405 ? { name, state: "absent", said: said(a.body), instead: null }
    : { name, state: "unknown", said: said(a.body), instead: null }

/** The writes probe read: 400 (the bad `Trigger-At` refused, past any verifier) on; 401 or 403 off; else unknown. */
const fromWrite = (a: Answer): Capability =>
  a.status === 400 ? { name: "writes", state: "on", said: null, instead: null }
    : a.status === 401 || a.status === 403 ? { name: "writes", state: "off", said: said(a.body), instead: null }
    : a.status === 501 ? { name: "writes", state: "off", said: said(a.body), instead: insteadOf(a.body) }
    : { name: "writes", state: "unknown", said: said(a.body), instead: null }

/** The methods probe read: a 200 whose body lists `methods` on; a 200 without one, a Shem that read the request as
 *  its listing, absent; else as any route's answer. */
const fromMethods = (a: Answer): Capability =>
  a.status === 200 && !Array.isArray((a.body as { methods?: unknown } | null)?.methods)
    ? { name: "methods", state: "absent", said: null, instead: null }
    : fromAnswer("methods", a)

const unknown = (name: CapabilityName): Capability => ({ name, state: "unknown", said: null, instead: null })

/** The `Trigger-At` the writes probe sends: no time, so every Shem router refuses it before anything else. */
export const NO_TIME = "not-a-time"

/** The capability map of `target`, probed from today's routes (see the module's comment). Never fails: a connection
 *  that cannot be connected is `Failed`, with the request that found it. */
export const probe = (target: ProbeTarget): Effect.Effect<ProbeResult> => Effect.promise(() => probeAsync(target))

const probeAsync = async (target: ProbeTarget): Promise<ProbeResult> => {
  const doFetch = target.fetch ?? globalThis.fetch
  const base = target.url.replace(/\/+$/, "")
  const bound = target.timeoutMs ?? 10_000
  /** One request: its status and body (JSON, else text); status 0, with the reason as its body, when it got no
   *  answer (a stream that answered 200 is closed before its first event). */
  const ask = async (method: "GET" | "POST", path: string, extra: Record<string, string> = {}, stream = false): Promise<Answer> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), bound)
    try {
      const r = await doFetch(`${base}${path}`, {
        method, signal: controller.signal, cache: "no-store",
        headers: {
          accept: stream ? "application/x-ndjson" : "application/json", ...(method === "POST" ? { "content-type": "application/json" } : {}),
          [PROBE_HEADER]: "capabilities", ...extra, ...target.headers
        },
        ...(method === "POST" ? { body: "{}" } : {})
      } as RequestInit)
      if (stream && r.status === 200) { controller.abort(); return { status: 200, body: null } }
      const text = await r.text()
      let body: unknown = text
      try { body = JSON.parse(text) } catch { /* not JSON: kept as text */ }
      return { status: r.status, body }
    } catch (e) {
      const why = String((e as { cause?: unknown }).cause ?? e).split("\n")[0]!.slice(0, 300)
      return { status: 0, body: controller.signal.aborted ? copy.capabilities.noAnswer(base, bound) : copy.capabilities.refused(base, why) }
    } finally { clearTimeout(timer) }
  }
  /** The first request decides whether there is a connection at all: no answer, a refused token, no inspection. */
  const gate = (route: string, a: Answer): ConnectFailure | undefined =>
    a.status === 0 ? { kind: "unreachable", route, status: null, message: String(a.body) }
      : a.status === 401 ? { kind: "token-refused", route, status: 401, message: said(a.body) ?? "" }
      : a.status === 403 ? { kind: "inspection-off", route, status: 403, message: said(a.body) ?? "" }
      : undefined
  const type = target.types[0]
  const capabilities: Array<Capability> = []
  let key: string | undefined
  const calls = "/?calls&limit=1"
  if (type === undefined) {
    capabilities.push(unknown("list"), unknown("inspect"), unknown("history"), unknown("methods"))
    const first = await ask("GET", calls)
    const refused = gate(`GET ${calls}`, first)
    if (refused !== undefined) return ProbeResult.Failed({ failure: refused })
    capabilities.push(fromAnswer("calls", first))
  } else {
    const path = `/${encodeURIComponent(type)}?limit=1`
    const list = await ask("GET", path)
    const refused = gate(`GET ${path}`, list)
    if (refused !== undefined) return ProbeResult.Failed({ failure: refused })
    if (list.status === 200) {
      const actors = (list.body as { actors?: ReadonlyArray<{ key?: unknown }> } | null)?.actors
      if (!Array.isArray(actors)) return ProbeResult.Failed({ failure: { kind: "bad-answer", route: `GET ${path}`, status: 200, message: String(JSON.stringify(list.body)).slice(0, 200) } })
      key = typeof actors[0]?.key === "string" ? actors[0].key : undefined
    }
    capabilities.push(fromAnswer("list", list))
    if (key === undefined) capabilities.push(unknown("inspect"), unknown("history"))
    else if (traitsOf(target.provider).inspectAsks)
      // (an inspect here would apply the actor's queued work: not asked, decision 986)
      capabilities.push(...(["inspect", "history"] as const).map((name) => ({ name, state: "unknown" as const, said: copy.capabilities.inspectApplies, instead: null })))
    else {
      const at = `/${encodeURIComponent(type)}/${encodeURIComponent(key)}`
      capabilities.push(fromAnswer("inspect", await ask("GET", at)))
      capabilities.push(fromAnswer("history", await ask("GET", `${at}/history?limit=1`)))
    }
    capabilities.push(fromMethods(await ask("GET", `/${encodeURIComponent(type)}?methods`)))
    capabilities.push(fromAnswer("calls", await ask("GET", calls)))
  }
  capabilities.push(fromAnswer("events", await ask("GET", "/?events", {}, true)))
  capabilities.push(target.readOnly === true ? readOnlyWrites : fromWrite(await ask("POST", "/", { "trigger-at": NO_TIME })))
  return ProbeResult.Probed({ map: { source: "probed", capabilities } })
}
