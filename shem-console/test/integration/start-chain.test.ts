// Ticket 569, integration: the requests the console's start path sends, counted deterministically. At start the
// list reads its actors (`LoadActors`) and the sidebar its counts (`ActorCounts`), at once. Here both run, as the start
// runs them, through the real Shem client over HTTP against a server that answers every `GET /<type>` listing after
// a fixed delay and records when each request began and ended. Two numbers say what a start costs in round trips,
// whatever the machine's speed:
//
// - the round trips: how many requests the start sends;
// - the longest chain: the most requests of them that each began only after the one before it had ended, which is
//   the start's wait at the server's latency (one chain of `n` is `n` round trips end to end).
//
// Ticket 520 made each type's read its own (`Effect.result`), and 569 asks whether that lengthened the chain. The case
// runs unchanged on main and on `a1cfbc215^`, and the Log has both counts. The serial per-type read it pins is older
// than 520, and reading the types concurrently is ticket 570, which will change the chain this case asserts.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { LoadActors } from "../../src/core/actor-list.ts"
import * as ShemClient from "../../src/core/client.ts"
import { ActorCounts } from "../../src/core/frame.ts"

/** The types the connection lists, and the delay each listing answers after. */
const TYPES = ["counter", "cart", "order"] as const
const DELAY_MS = 40
/** One request the server saw: its path, and when it began and ended (ms, the server's clock). */
interface Seen { readonly path: string; readonly start: number; readonly end: number }

let server: Server, url: string
const seen: Array<Seen> = []
beforeAll(async () => {
  server = createServer((req, res) => {
    const start = performance.now()
    const u = new URL(req.url ?? "/", "http://x")
    const type = u.pathname.slice(1)
    setTimeout(() => {
      const body = JSON.stringify({ actor: type, actors: [{ key: `create:${type}-1` }, { key: `create:${type}-2` }], next: null })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(body, () => seen.push({ path: u.pathname + u.search, start, end: performance.now() }))
    }, DELAY_MS)
  })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => { await new Promise<void>((go) => server.close(() => go())) })

/** The longest chain in `requests`: the most of them in a row where each began at or after the previous one ended. */
export const longestChain = (requests: ReadonlyArray<Seen>): number => {
  const byEnd = [...requests].sort((a, b) => a.end - b.end)
  const best = byEnd.map(() => 1)
  byEnd.forEach((r, i) => { for (let j = 0; j < i; j++) if (byEnd[j]!.end <= r.start + 0.5) best[i] = Math.max(best[i]!, best[j]! + 1) })
  return Math.max(0, ...best)
}

describe("the start path's requests (ticket 569)", () => {
  it("the chain counter itself: serial requests chain, overlapping ones don't", () => {
    assert.strictEqual(longestChain([{ path: "a", start: 0, end: 10 }, { path: "b", start: 10, end: 20 }, { path: "c", start: 20, end: 30 }]), 3)
    assert.strictEqual(longestChain([{ path: "a", start: 0, end: 10 }, { path: "b", start: 1, end: 11 }, { path: "c", start: 2, end: 12 }]), 1)
    assert.strictEqual(longestChain([]), 0)
  })

  it.live("LoadActors and ActorCounts at once: one listing a type each, in one chain per reader", () =>
    Effect.gen(function*() {
      seen.length = 0
      const loadActors = (yield* LoadActors) as unknown as (a: { limit?: number }) => Effect.Effect<unknown>
      const counts = (yield* ActorCounts) as unknown as (a: { generation: number }) => Effect.Effect<unknown>
      const [listed, counted] = yield* Effect.all([loadActors({}), counts({ generation: 0 })], { concurrency: "unbounded" })
      assert.strictEqual((listed as { _tag: string })._tag, "LoadedActors", JSON.stringify(listed).slice(0, 300))
      assert.deepStrictEqual((counted as { byType: Record<string, number> }).byType, { counter: 2, cart: 2, order: 2 })
      const chain = longestChain(seen)
      // (what the start costs: its round trips, and its longest chain, each on the Log for main and a1cfbc215^)
      console.log(`[569] round trips ${seen.length}, longest chain ${chain}: ${seen.map((s) => `${s.path} ${s.start.toFixed(0)}..${s.end.toFixed(0)}`).join(", ")}`)
      assert.strictEqual(seen.length, 2 * TYPES.length, "a listing a type for the list, and one a type for the counts")
      assert.strictEqual(chain, TYPES.length, "each reader reads its types one after another; the two readers overlap")
    }).pipe(Effect.provide(Layer.suspend(() => Layer.mergeAll(LoadActors.layer, ActorCounts.layer).pipe(
      Layer.provide(ShemClient.http({ connection: { url, types: [...TYPES], name: "count" }, base: url })))))))
})
