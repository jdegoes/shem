// The capability map against what a server serves (ticket 197): each route the map names read straight, as the
// server's own word for it, and the probed map checked against it. Used by test/integration/capabilities-providers.test.ts
// (Cluster, Cloudflare local) and test/golem/capabilities.test.ts (Golem, under `npm run golem`).
import { assert } from "vitest"
import { Effect } from "effect"
import { CAPABILITY_NAMES, type CapabilityMap, type CapabilityState, probe, stateOf } from "../../src/core/capabilities.ts"
import { traitsOf } from "../../src/core/cost.ts"
import type { Provider } from "../../src/core/live.ts"

/** What the server answers on each route the map names, read straight: its own word for each capability. */
export const servedBy = async (url: string, headers: Readonly<Record<string, string>>, type: string): Promise<Record<string, CapabilityState>> => {
  const ask = async (path: string, init: RequestInit = {}) => {
    const controller = new AbortController()
    const r = await fetch(`${url}${path}`, { ...init, signal: controller.signal, headers: { accept: "application/json", ...headers, ...(init.headers as object) } })
    controller.abort()
    return r.status
  }
  const word = (s: number): CapabilityState => s >= 200 && s < 300 ? "on" : s === 501 ? "off" : s === 404 || s === 405 ? "absent" : "unknown"
  // (an actor to inspect, where the listing names one; where it is off, as on Cloudflare without its account API,
  //  there is none, and inspect and history are not asked)
  const listed = await fetch(`${url}/${type}?limit=1`, { headers: { accept: "application/json", ...headers } })
  const page = listed.status === 200 ? await listed.json() as { actors?: ReadonlyArray<{ key: string }> } : (await listed.arrayBuffer(), {})
  const key = page.actors?.[0]?.key
  const at = key === undefined ? undefined : `/${type}/${encodeURIComponent(key)}`
  const writes = await ask("/", { method: "POST", headers: { "content-type": "application/json", "trigger-at": "not-a-time" }, body: "{}" })
  return {
    list: word(await ask(`/${type}?limit=1`)),
    inspect: at === undefined ? "unknown" : word(await ask(at)),
    history: at === undefined ? "unknown" : word(await ask(`${at}/history?limit=1`)),
    // (ticket 461: a 200 that lists no methods is a Shem answering its listing, the route absent)
    methods: await (async () => {
      const r = await fetch(`${url}/${type}?methods`, { headers: { accept: "application/json", ...headers } })
      const body = await r.json().catch(() => null) as { methods?: unknown } | null
      return r.status === 200 ? (Array.isArray(body?.methods) ? "on" : "absent") : word(r.status)
    })(),
    calls: word(await ask("/?calls&limit=1")),
    events: word(await ask("/?events", { headers: { accept: "application/x-ndjson" } })),
    writes: writes === 400 ? "on" : writes === 401 || writes === 403 ? "off" : word(writes)
  }
}

/** Each capability's state in `map`. */
export const statesOf = (map: CapabilityMap) => Object.fromEntries(CAPABILITY_NAMES.map((n) => [n, stateOf(map, n)]))

/** The map of `url` against what it serves, every capability; and that it is marked probed. With `provider` named,
 *  as the product's hosts name it: where its inspect applies queued work (decision 986) inspect and history are not
 *  asked, so they are unknown, and the rest match. `asked` collects each request the probe sent (method and path). */
export const matches = async (url: string, headers: Readonly<Record<string, string>>, type: string,
  options: { readonly provider?: Provider; readonly asked?: Array<string> } = {}) => {
  const fetching = ((input: string | URL | Request, init?: RequestInit) => {
    options.asked?.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`)
    return fetch(input, init)
  }) as typeof fetch
  const result = await Effect.runPromise(probe({ url, headers, types: [type], provider: options.provider, fetch: fetching }))
  assert.strictEqual(result._tag, "Probed", JSON.stringify(result))
  if (result._tag !== "Probed") return
  assert.strictEqual(result.map.source, "probed", "degraded until #253: probed")
  const served = await servedBy(url, headers, type)
  const expected = traitsOf(options.provider).inspectAsks ? { ...served, inspect: "unknown", history: "unknown" } : served
  assert.deepStrictEqual(statesOf(result.map), expected)
  return result.map
}
