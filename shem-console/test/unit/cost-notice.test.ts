// Ticket 200, unit: the cost notice (C11, src/core/cost.ts). For each continuous scan (the list's reads, the live
// counts, S9's status, the check exporter, the polling fallback, the agent's tools) on each provider, the requests
// one run sends, the actors it wakes, the requests a minute it sends on its own, and whether the console asks first,
// runs it only by hand, or refuses it; and that the frame's counts read nothing on their own where each count wakes
// every object. Where the provider comes from: `--provider`, or a connection's `provider` in
// `$SHEM_CONSOLE_CONNECTIONS`, through `conn` to the page.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { ShemClient } from "../../src/core/client.ts"
import { conn } from "../../src/core/connections.ts"
import { copy } from "../../src/core/copy.ts"
import { parseOptions, UsageError } from "../../src/core/options.ts"
import { EnvError, webOptionsOf } from "../../src/web/sessions.ts"
import { asksBeforeListing, COUNTS_EVERY_MS, costOf, GOLEM_LISTING_CAP, PAGE_LIMIT, SCANS } from "../../src/core/cost.ts"
import { ActorCounts } from "../../src/core/frame.ts"
import { BUDGET, type Provider } from "../../src/core/live.ts"
import { clientOf } from "./harness.ts"

const STORES: ReadonlyArray<Provider> = ["memory", "sqlite", "effect-cluster", "unknown"]
const PROVIDERS: ReadonlyArray<Provider> = [...STORES, "cloudflare", "golem"]
/** Two types, 2 500 and 10 actors: three pages and one. */
const ctx = (provider: Provider) => ({ provider, types: 2, actors: [2500, 10] })

describe("the cost notice: each scan's count of requests", () => {
  it("the list: a request a page of every type; on Cloudflare each request wakes every object, so it asks first", () => {
    for (const p of STORES) {
      const c = costOf("list", ctx(p))
      assert.strictEqual(c.requests, 3 + 1, p)
      assert.strictEqual(c.wakes, 0, p)
      assert.isFalse(c.ask, p)
      assert.isTrue(c.continuous, `${p}: it reads again after a write`)
    }
    const cf = costOf("list", ctx("cloudflare"))
    assert.strictEqual(cf.requests, 4)
    assert.strictEqual(cf.wakes, 4 * 2510, "every request wakes every object of the namespace")
    assert.isTrue(cf.ask)
    assert.isFalse(cf.continuous, "after it, the list reads again only by hand")
    assert.strictEqual(cf.note, copy.cost.list.cloudflare(2, 4, 2510))
    assert.include(cf.note, "4 requests")
    // (before the actors are known: at least a request a type)
    const first = costOf("list", { provider: "cloudflare", types: 3 })
    assert.isNull(first.requests)
    assert.include(first.note, "at least 3")
    assert.isTrue(asksBeforeListing("cloudflare"))
    for (const p of STORES) assert.isFalse(asksBeforeListing(p))
    assert.isFalse(asksBeforeListing("golem"), "Golem's listing wakes no agent (decision 502)")
  })

  it("the list on Golem: one request a page, nothing woken; past 10 000 agents refused (501)", () => {
    const g = costOf("list", ctx("golem"))
    assert.deepStrictEqual([g.requests, g.wakes, g.ask, g.refused], [4, 0, false, false])
    const big = costOf("list", { provider: "golem", types: 1, actors: [GOLEM_LISTING_CAP + 1] })
    assert.isTrue(big.refused)
    assert.strictEqual(big.note, copy.cost.golemCapped(GOLEM_LISTING_CAP))
  })

  it("the live counts: the list's requests every 30 s; on Cloudflare none on their own", () => {
    for (const p of [...STORES, "golem" as const]) {
      const c = costOf("counts", ctx(p))
      assert.strictEqual(c.requests, 4, p)
      assert.strictEqual(c.perMinute, 4 * (60_000 / COUNTS_EVERY_MS), p)
      assert.isTrue(c.continuous, p)
    }
    const cf = costOf("counts", ctx("cloudflare"))
    assert.deepStrictEqual([cf.perMinute, cf.continuous, cf.ask], [0, false, true])
    assert.strictEqual(cf.note, copy.cost.counts.byHand)
  })

  it("S9's status: a read an actor watched, not served yet; it would wake each on Cloudflare", () => {
    for (const p of PROVIDERS) {
      const c = costOf("status", { provider: p, types: 1, actors: [40], watched: 12 })
      assert.strictEqual(c.requests, 12, p)
      assert.strictEqual(c.wakes, p === "cloudflare" ? 12 : 0, p)
      assert.isTrue(c.refused, `${p}: not served (#250)`)
      assert.strictEqual(c.note, copy.cost.status.notServed)
    }
  })

  it("the check exporter: a listing a check a run, not served yet", () => {
    for (const p of PROVIDERS) {
      const c = costOf("exporter", { ...ctx(p), checks: 3 })
      assert.strictEqual(c.requests, 4 * 3, p)
      assert.strictEqual(c.wakes, p === "cloudflare" ? 4 * 2510 * 3 : 0, p)
      assert.isTrue(c.refused, p)
    }
  })

  it("the polling fallback: a read a watched actor at the budget's pace; refused past it; off on Golem", () => {
    const c = costOf("polling", { provider: "sqlite", types: 1, watched: 2 })
    assert.strictEqual(c.requests, 2)
    assert.strictEqual(c.perMinute, 2 * 60_000 / BUDGET.everyMs)
    assert.isTrue(c.continuous)
    const stretched = costOf("polling", { provider: "cloudflare", types: 1, watched: 30 })
    assert.isAtMost(stretched.perMinute!, BUDGET.readsPerMinute, "stretched to the budget")
    assert.strictEqual(stretched.wakes, 30)
    const refused = costOf("polling", { provider: "sqlite", types: 1, watched: 61 })
    assert.isTrue(refused.refused)
    assert.strictEqual(refused.perMinute, 0)
    const golem = costOf("polling", { provider: "golem", types: 1, watched: 1 })
    assert.deepStrictEqual([golem.requests, golem.refused, golem.note], [0, true, copy.liveData.golem])
  })

  it("the agent's tools: a listing as the list; one inspect a request, which on Golem wakes the agent and asks", () => {
    for (const p of PROVIDERS) {
      const l = costOf("agent", { ...ctx(p), tool: "list" })
      assert.strictEqual(l.requests, 4, p)
      assert.strictEqual(l.ask, p === "cloudflare", p)
      assert.strictEqual(l.perMinute, 0, `${p}: the agent's tools run when it calls them, never on their own`)
      const i = costOf("agent", { provider: p, types: 1, tool: "inspect" })
      assert.strictEqual(i.requests, 1, p)
      assert.strictEqual(i.ask, p === "golem", p)
    }
  })

  it("every scan is counted on every provider, with a note", () => {
    for (const scan of SCANS) for (const p of PROVIDERS) {
      const c = costOf(scan, { ...ctx(p), watched: 1, checks: 1, tool: "list" })
      assert.isString(c.note)
      assert.isAbove(c.note.length, 0, `${scan} on ${p}`)
    }
    assert.strictEqual(PAGE_LIMIT, 1000)
  })
})

describe("the cost notice: the frame's counts keep to it", () => {
  const counted = (provider: Provider | undefined) => Effect.gen(function*() {
    const calls: Array<unknown> = []
    const base = clientOf({ types: ["cart", "order"], rows: [], calls: calls as any })
    const client = { ...base, connection: { ...base.connection, ...(provider === undefined ? {} : { provider }) } }
    const out = yield* Effect.gen(function*() { return yield* ((yield* ActorCounts) as any)({ generation: 0 }) }).pipe(
      Effect.provide(ActorCounts.layer.pipe(Layer.provide(Layer.succeed(ShemClient, client))))) as Effect.Effect<any>
    return { out, calls: calls.length }
  })
  it.effect("on Cloudflare the counts read nothing and say why; elsewhere a listing a type", () =>
    Effect.gen(function*() {
      const cf = yield* counted("cloudflare")
      assert.strictEqual(cf.calls, 0)
      assert.strictEqual(cf.out.unsupported, copy.cost.counts.byHand)
      const sqlite = yield* counted("sqlite")
      assert.strictEqual(sqlite.calls, 2)
      assert.isNull(sqlite.out.unsupported)
    }))
})

describe("the cost notice: where the provider comes from", () => {
  it("--provider names it, one of the five; none is unknown", () => {
    assert.strictEqual(parseOptions(["--url", "http://x.test", "--provider", "cloudflare"], {}).provider, "cloudflare")
    assert.isUndefined(parseOptions(["--url", "http://x.test"], {}).provider)
    assert.throws(() => parseOptions(["--url", "http://x.test", "--provider", "aws"], {}), UsageError, copy.usage.noProvider("aws", ["memory", "sqlite", "effect-cluster", "cloudflare", "golem"]))
  })

  it("a connection of $SHEM_CONSOLE_CONNECTIONS names it, checked; conn hands it to the page", () => {
    const [cf] = webOptionsOf({ SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "cf", url: "http://cf.test", types: ["order"], provider: "cloudflare" }]) }).connections
    assert.strictEqual(cf!.provider, "cloudflare")
    assert.strictEqual(conn(cf!).provider, "cloudflare")
    assert.isUndefined(conn({ url: "http://x.test", types: [] }).provider)
    assert.isUndefined(conn({ url: "http://x.test", types: [], provider: "unknown" }).provider)
    assert.throws(() => webOptionsOf({ SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "cf", url: "http://cf.test", types: [], provider: "aws" }]) }), EnvError, "provider")
  })
})
