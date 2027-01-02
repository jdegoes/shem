// Ticket 559, unit: what the events request is sent with, read from the `fetch` it is given, so a regression shows
// on every push and not only in a case that waits out a runtime's 300 s. Both readers, the terminal's client (its
// layer, src/tui/client.ts) and the web backend's feed (src/web/feeds.ts), send `?events` with undici's dispatcher
// with no body timeout (what Node's `fetch` reads; Bun's ignores it) and `timeout: false` (what Bun's reads; Node's
// ignores it), and every other request with neither. The request's own fields are what each runtime reads, so this
// one check covers both; test/integration/events-stream.test.ts waits the (shortened) timeout out under Node, and
// evidence/ticket-559/bun-idle-stream*.out under Bun.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import type { IncomingMessage, ServerResponse } from "node:http"
import { Agent } from "undici"
import { ShemClient } from "../../src/core/client.ts"
import { clientLayer } from "../../src/tui/client.ts"
import { FEED_DEFAULTS, feeds } from "../../src/web/feeds.ts"

interface Sent { readonly url: string; readonly init: RequestInit & { readonly dispatcher?: unknown; readonly timeout?: unknown } }

const EVENT = `${JSON.stringify({ at: "2027-01-01T00:00:00.000Z", actor: "counter", key: "create:1", wire: "init" })}\n`
/** A `fetch` that records each request, and answers `?events` with one event held open and the rest with 404. */
const spy = () => {
  const sent: Array<Sent> = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    sent.push({ url, init: init ?? {} })
    if (url.includes("?events")) {
      return new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode(EVENT)) } }), { status: 200, headers: { "content-type": "application/x-ndjson" } })
    }
    return new Response(`{"error":"not here"}`, { status: 404, headers: { "content-type": "application/json" } })
  }) as typeof globalThis.fetch
  return { sent, fetch }
}

/** An undici Agent's body timeout, as it was made. */
const bodyTimeoutOf = (d: unknown): unknown => {
  if (!(d instanceof Agent)) return `not an undici Agent: ${String(d)}`
  const options = Object.getOwnPropertySymbols(d).find((s) => s.description === "options")
  return options === undefined ? "no options" : (d as unknown as Record<symbol, { bodyTimeout?: unknown }>)[options]?.bodyTimeout
}

const unbounded = (s: Sent | undefined, what: string) => {
  assert.isDefined(s, `${what} was sent`)
  assert.strictEqual(s!.init.timeout, false, `${what}: Bun's idle timer off`)
  assert.strictEqual(bodyTimeoutOf(s!.init.dispatcher), 0, `${what}: Node's body timeout off`)
}
const defaults = (s: Sent | undefined, what: string) => {
  assert.isDefined(s, `${what} was sent`)
  assert.isUndefined(s!.init.timeout, `${what}: the runtime's idle timer`)
  assert.isUndefined(s!.init.dispatcher, `${what}: the runtime's dispatcher`)
}

describe("the events request has no body timeout, and only it (ticket 559)", () => {
  it.effect("the terminal's client: `?events` unbounded, a read on the runtime's defaults", () => Effect.gen(function*() {
    const { sent, fetch } = spy()
    const layer = clientLayer({ url: "http://shem.test", types: ["counter"], headers: {}, fetch })
    yield* Effect.gen(function*() {
      const client = yield* ShemClient
      yield* Stream.runHead(client.events({}))
      yield* Effect.exit(client.actors("counter", { limit: 1, after: null }))
    }).pipe(Effect.provide(Layer.fresh(layer)))
    unbounded(sent.find((s) => s.url.includes("?events")), "the events request")
    defaults(sent.find((s) => s.url.endsWith("/counter?limit=1")), "the list's read")
  }))

  it("the web backend's feed: its upstream `?events` unbounded", async () => {
    const { sent, fetch } = spy()
    const before = globalThis.fetch
    globalThis.fetch = fetch
    const f = feeds({ ...FEED_DEFAULTS, heartbeatMs: 60_000 })
    try {
      const listeners = new Map<string, () => void>()
      const res = {
        writeHead: () => res, write: () => true, end: () => {}, destroy: () => {}, on: (e: string, l: () => void) => { listeners.set(e, l); return res },
        writableNeedDrain: false, destroyed: false, writableLength: 0, writableHighWaterMark: 16384
      }
      f.follow({ headers: {} } as IncomingMessage, res as unknown as ServerResponse, { url: "http://shem.test", headers: {} } as never, "quiet", "")
      for (let i = 0; i < 50 && sent.length === 0; i++) await new Promise((go) => setTimeout(go, 10))
      unbounded(sent.find((s) => s.url.includes("?events")), "the feed's upstream")
      listeners.get("close")?.()
    } finally {
      f.close()
      globalThis.fetch = before
    }
  })
})
