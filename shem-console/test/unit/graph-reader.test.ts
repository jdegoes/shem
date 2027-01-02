// Ticket 550, unit: the Graph tab's reader of a type's static graph (`LoadGraph`, src/core/actor-tabs.ts) through the
// real Shem client (src/core/client.ts) over a fetch that plays Shem's `GET /<actor>?permissions` (ticket 512): the
// four lists it answers, an empty one kept as empty, a 501 from a router that does not host the type with Shem's
// words and its `instead`, and a 404 for an unknown type. It wakes no actor: only `?permissions` is asked.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Layer } from "effect"
import { LoadGraph } from "../../src/core/actor-tabs.ts"
import * as ShemClient from "../../src/core/client.ts"

const GRAPHY = { actor: "graphy", functions: ["price"], calls: ["counter"], creates: ["counter"], core: ["Timer.Sleep"] }
const NONE = { actor: "counter", functions: [], calls: [], creates: [], core: [] }
const NOT_HOSTED = { error: "this router does not host graphy: its permissions are the provider's to say", unsupported: "permissions", instead: "ask the router that hosts graphy" }

/** A client over a fetch that answers `?permissions` as Shem does, recording each path asked. */
const over = (asked: Array<string>) => ShemClient.http({
  connection: { url: "http://shem.test", types: ["graphy", "counter", "remote"] },
  base: "http://shem.test",
  fetch: (async (input: RequestInfo | URL) => {
    const u = new URL(String(input))
    asked.push(u.pathname + u.search)
    const body = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } })
    if (u.search !== "?permissions") return body(400, { error: "not asked here" })
    if (u.pathname === "/graphy") return body(200, GRAPHY)
    if (u.pathname === "/counter") return body(200, NONE)
    if (u.pathname === "/remote") return body(501, NOT_HOSTED)
    return body(404, { error: `no actor ${JSON.stringify(u.pathname.slice(1))}` })
  }) as typeof globalThis.fetch
})

const read = (type: string, asked: Array<string>) =>
  Effect.gen(function*() { return yield* ((yield* LoadGraph) as any)({ type }) }).pipe(
    Effect.provide(LoadGraph.layer.pipe(Layer.provide(over(asked)))), Effect.scoped, Effect.exit) as Effect.Effect<Exit.Exit<any, any>>

describe("the Graph tab's static graph reader (ticket 550)", () => {
  it.effect("answers the four lists of GET /<actor>?permissions, asking nothing else", () =>
    Effect.gen(function*() {
      const asked: Array<string> = []
      const got = yield* read("graphy", asked)
      assert.isTrue(Exit.isSuccess(got), `answered: ${JSON.stringify(got)}`)
      const value = Exit.isSuccess(got) ? got.value : undefined
      assert.deepInclude(value, { functions: ["price"], calls: ["counter"], creates: ["counter"], core: ["Timer.Sleep"] })
      assert.deepStrictEqual(asked, ["/graphy?permissions"], "no actor is woken: only the type's permissions are asked")
    }))

  it.effect("keeps an empty list empty: the type declares none of that kind", () =>
    Effect.gen(function*() {
      const got = yield* read("counter", [])
      assert.isTrue(Exit.isSuccess(got), `answered: ${JSON.stringify(got)}`)
      const value = Exit.isSuccess(got) ? got.value : undefined
      assert.deepInclude(value, { functions: [], calls: [], creates: [], core: [] })
    }))

  it.effect("a 501 from a router that does not host the type fails unsupported, with Shem's words and its instead", () =>
    Effect.gen(function*() {
      const got = yield* read("remote", [])
      assert.isTrue(Exit.isFailure(got), `failed: ${JSON.stringify(got)}`)
      const e = Exit.isFailure(got) ? (got.cause.reasons[0] as any).error : undefined
      assert.strictEqual(e?.kind, "unsupported")
      assert.include(e?.message, NOT_HOSTED.error, "Shem's own words")
      assert.strictEqual(e?.instead, NOT_HOSTED.instead)
    }))

  it.effect("an unknown type fails not-found", () =>
    Effect.gen(function*() {
      const got = yield* read("nobody", [])
      assert.isTrue(Exit.isFailure(got), `failed: ${JSON.stringify(got)}`)
      assert.strictEqual(Exit.isFailure(got) ? (got.cause.reasons[0] as any).error?.kind : undefined, "not-found")
    }))
})
