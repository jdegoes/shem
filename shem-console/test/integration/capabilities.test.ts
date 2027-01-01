// Ticket 197, integration: the capability map (C2, src/core/capabilities.ts) probed through the real Shem client's
// routes against #331's throwaway `shem dev` on SQLite and against a module served in memory (`shem serve --memory`,
// as the web backend hosts one, src/web/hosted.ts), each matching what that server serves: what `shem` itself
// reads back from it. Degraded: until #253 lands every map is "probed", and Connect marks it so. #262 to #265 each
// add a `describe` block here; the gain, with #253, is the `served map` block.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { CAPABILITY_NAMES, type CapabilityMap, probe, ProbeResult, readOnlyWrites, roleOf, stateOf } from "../../src/core/capabilities.ts"
import { lineOf } from "../../src/core/connect-screen.ts"
import { copy } from "../../src/core/copy.ts"
import { host, type Hosted } from "../../src/web/hosted.ts"
import { APP, type Dev, startDev } from "../fixture/shem-dev.ts"

let dev: Dev
let memory: Hosted
beforeAll(async () => { [dev, memory] = await Promise.all([startDev(), host({ name: "memory", app: APP }, [])]) }, 120_000)
afterAll(async () => { await Promise.all([dev?.stop(), memory?.stop()]) }, 30_000)

const mapOf = (r: ProbeResult): CapabilityMap => {
  if (r._tag !== "Probed") throw new Error(`not probed: ${JSON.stringify(r.failure)}`)
  return r.map
}
const states = (map: CapabilityMap) => Object.fromEntries(CAPABILITY_NAMES.map((n) => [n, stateOf(map, n)]))

/** What the server itself answers on a route the map names: its status and its words. */
const asked = (url: string, path: string, headers: Readonly<Record<string, string>> = {}) => Effect.promise(async () => {
  const r = await fetch(`${url}${path}`, { headers: { accept: "application/json", ...headers } })
  return { status: r.status, body: await r.json().catch(() => null) as { error?: string; instead?: string } | null }
})

describe("the capability map, probed from today's routes", () => {
  it.live("shem dev on SQLite: what it serves is on, the history it keeps none of is off in its words; marked probed", () =>
    Effect.gen(function*() {
      const map = mapOf(yield* probe({ url: dev.url, headers: dev.headers, types: dev.types }))
      assert.strictEqual(map.source, "probed", "degraded until #253: probed, and Connect says so")
      assert.deepStrictEqual(states(map), { list: "on", inspect: "on", history: "off", methods: "on", calls: "on", events: "on", writes: "on" })
      // (each against the server's own answer: shem lists and inspects the actor the probe read, and refuses its
      //  history in the words the map keeps)
      const listed = JSON.parse(yield* Effect.promise(() => dev.shemAsync(["actors", "counter", "--json"]))) as { actors: ReadonlyArray<{ key: string }> }
      assert.isAbove(listed.actors.length, 0)
      const key = listed.actors[0]!.key
      const inspected = JSON.parse(yield* Effect.promise(() => dev.shemAsync(["inspect", "counter", key, "--json"]))) as { key: string }
      assert.strictEqual(inspected.key, key)
      const history = yield* asked(dev.url, `/counter/${encodeURIComponent(key)}/history?limit=1`, dev.headers)
      const h = map.capabilities.find((c) => c.name === "history")!
      assert.deepStrictEqual([history.status, h.said, h.instead], [501, history.body?.error ?? null, history.body?.instead ?? null])
      assert.strictEqual(roleOf(map), "writer", "its token's writes reach Shem")
    }))

  it.live("a read-only connection: only GETs are sent, and its writes are off (read-only), not asked (decision 985)", () =>
    Effect.gen(function*() {
      const methods: Array<string> = []
      const recording = ((input: string | URL | Request, init?: RequestInit) => {
        methods.push(init?.method ?? "GET")
        return fetch(input, init)
      }) as typeof fetch
      const map = mapOf(yield* probe({ url: dev.url, headers: dev.headers, types: dev.types, fetch: recording, readOnly: true }))
      assert.isAbove(methods.length, 0, "the map was asked")
      assert.deepStrictEqual(methods.filter((m) => m !== "GET"), [], "no request but a GET")
      assert.deepStrictEqual(map.capabilities.find((c) => c.name === "writes"), readOnlyWrites)
      assert.strictEqual(lineOf(readOnlyWrites).value, copy.connect.state.writesReadOnly, "shown as off (read-only)")
      assert.strictEqual(roleOf(map), "unknown", "no role: the writes probe was not sent")
      assert.strictEqual(stateOf(map, "list"), "on", "its reads are probed as before")
    }))

  it.live("a provider whose inspect applies queued work (Golem): no actor is inspected, inspect and history not asked (decision 986)", () =>
    Effect.gen(function*() {
      const paths: Array<string> = []
      const recording = ((input: string | URL | Request, init?: RequestInit) => {
        paths.push(new URL(String(input)).pathname)
        return fetch(input, init)
      }) as typeof fetch
      const map = mapOf(yield* probe({ url: dev.url, headers: dev.headers, types: dev.types, fetch: recording, provider: "golem" }))
      assert.deepStrictEqual(paths.filter((p) => p.split("/").filter((s) => s !== "").length >= 2), [], "no GET /<type>/<key>, nor its history")
      for (const name of ["inspect", "history"] as const)
        assert.deepStrictEqual(map.capabilities.find((c) => c.name === name), { name, state: "unknown", said: copy.capabilities.inspectApplies, instead: null })
      assert.strictEqual(stateOf(map, "list"), "on", "the list is probed as before")
    }))

  it.live("a module in memory: the same routes as shem serve --memory serves them; inspect asked once an actor exists", () =>
    Effect.gen(function*() {
      const url = memory.held.url
      const empty = mapOf(yield* probe({ url, headers: {}, types: memory.held.types }))
      assert.deepStrictEqual([stateOf(empty, "inspect"), stateOf(empty, "history")], ["unknown", "unknown"], "no actor to ask: unknown, never guessed")
      assert.deepStrictEqual([stateOf(empty, "list"), stateOf(empty, "calls"), stateOf(empty, "events"), stateOf(empty, "writes")], ["on", "on", "on", "on"])
      // (an actor made, the probe reads it)
      yield* Effect.promise(() => fetch(`${url}/counter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start: 1 }) }))
      const map = mapOf(yield* probe({ url, headers: {}, types: memory.held.types }))
      assert.strictEqual(map.source, "probed")
      assert.strictEqual(stateOf(map, "inspect"), "on")
      const listed = yield* asked(url, "/counter?limit=1")
      const key = (listed.body as unknown as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
      const history = yield* asked(url, `/counter/${encodeURIComponent(key)}/history?limit=1`)
      assert.strictEqual(stateOf(map, "history"), history.status === 200 ? "on" : history.status === 501 ? "off" : "unknown", "history as the server answers it")
      assert.strictEqual(roleOf(map), "writer")
    }))

  it.live("a server that does not answer fails the connect with the request that met it; a type it lacks is absent", () =>
    Effect.gen(function*() {
      const gone = yield* probe({ url: "http://127.0.0.1:9", headers: {}, types: ["counter"], timeoutMs: 2000 })
      assert.isTrue(gone._tag === "Failed" && gone.failure.kind === "unreachable" && gone.failure.route === "GET /counter?limit=1")
      const none = mapOf(yield* probe({ url: dev.url, headers: dev.headers, types: ["no-such-type"] }))
      assert.strictEqual(stateOf(none, "list"), "absent", "a type this application does not have is no route here")
    }))

  // (the gain, with #253: Shem's own route lists what it serves, and the map is read from it, marked served)
  describe("served map", () => {
    it.todo("#253: the map is read from Shem's route (S12), marked served, and equals the probed one on each provider")
  })
})
