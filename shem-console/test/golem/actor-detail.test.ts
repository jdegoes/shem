// Ticket 202, under `npm run properties` (the "golem actor detail" tier, test/tiers.mjs): the actor detail (C12) on a
// real Golem server. The server is a throwaway one of code/shem-golem's harness (scripts/golem-server.mjs --deploy,
// through test/golem/vitest.mjs), with shem-golem's app deployed; its router is at `$SHEM_GOLEM_HTTP/shem`. A counter
// is made through the router (one `next`, a new agent), and its detail opened through the real Shem client:
//
// - the ask comes first, and no request for that agent reaches the router until the person opens it (an inspect of a
//   Golem agent is not a read only: Golem applies a queued update first, decision 514, which shem-golem's own suite
//   proves; this tier shows the console holds it back on a real server, not only on the stub's table);
// - once opened, the header is what the router's own inspect of that agent answers: its turn, its mode, readable.
//
// - ticket 551: a loop harness's Agent tab draws its budget from the router's inspect's `spend`.
//
// The integration tier plays the same ask on #331's capability stub (test/integration/actor-detail.test.ts), which
// stands in for the console's handling of the answer's shape only.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { LoadGraph } from "../../src/core/actor-tabs.ts"
import * as ShemClient from "../../src/core/client.ts"
import { copy } from "../../src/core/copy.ts"
import { coreLayer } from "../../src/core/services.ts"
import * as Settings from "../../src/core/settings.ts"
import { WebActorDetail } from "../../src/web/views.ts"
import { overIo } from "../fixture/settled.ts"

const http = process.env.SHEM_GOLEM_HTTP
if (http === undefined) throw new Error("SHEM_GOLEM_HTTP is not set: the golem tier runs only under code/shem-golem's harness (test/golem/vitest.mjs)")
const base = `${http.replace(/\/+$/, "")}/shem`
/** The router's inspection token (code/shem-golem/src/main.ts). */
const headers = { authorization: "Bearer shem-inspect-test" }
const types = ["counter"]
const key = `arg:${JSON.stringify({ start: 202_000 + (Date.now() % 1000) })}`
const path = `/shem/counter/${encodeURIComponent(key)}`

type Root = { readonly all: (l: Locator.Locator) => ReadonlyArray<any> }
const text = (root: Root, attr: string, value: string) => { const [n] = root.all(Locator.attr(attr, value)); return n === undefined ? undefined : Locator.textOf(n) }
const until = <A>(look: () => A, ok: (a: A) => boolean, what: string) => Effect.gen(function*() {
  for (const end = Date.now() + 120_000; ;) {
    const r = look()
    if (ok(r)) return r
    if (Date.now() > end) return yield* Effect.die(new Error(`never ${what}: ${JSON.stringify(r).slice(0, 2000)}`))
    yield* Effect.sleep("100 millis")
  }
})

/** The core over the router, with this host's one connection (the header's pinned notes, ticket 197: it reads no
 *  files). */
const layerOf = (types: ReadonlyArray<string>, fetchVia: typeof globalThis.fetch) => Layer.suspend(() => coreLayer.pipe(
  Layer.provideMerge(ShemClient.httpTracked({ connection: { url: base, types, name: "golem" }, base, headers, fetch: fetchVia })),
  Layer.provideMerge(Settings.direct({ name: "golem", url: base, headers, types })),
  Layer.provideMerge(AtomRegistry.layer),
  Layer.provideMerge(TestHost.layer())))

describe("the actor detail on a Golem server", () => {
  const seen: Array<string> = []
  const fetchSeen = ((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    seen.push(u.pathname + u.search)
    return globalThis.fetch(input, init)
  }) as typeof globalThis.fetch

  it.live("asks first and sends no inspect until opened; then the header is the router's inspect", () =>
    Effect.gen(function*() {
      const made = yield* Effect.promise(() => fetch(`${base}/counter/${encodeURIComponent(key)}/next`, { method: "POST", signal: AbortSignal.timeout(120_000) }))
      assert.strictEqual(made.status, 200, yield* Effect.promise(() => made.text()))
      const play = yield* overIo(HtmlPlay.make(WebActorDetail, { type: "counter", key, active: true, rows: 40, width: 180, opensAtTrouble: true, provider: "golem", url: base }), { ms: 120_000 })
      const root = play.root as Root
      assert.lengthOf(root.all(Locator.attr("role", "dialog")), 1, "the ask")
      assert.include(Locator.textOf(root.all(Locator.attr("role", "dialog"))[0]), copy.actor.ask.head)
      assert.deepStrictEqual(seen.filter((p) => p.startsWith(path)), [], "no request for the agent before it is opened")
      yield* (play as unknown as { press: (k: string) => Effect.Effect<void> }).press("Enter")
      const turn = yield* until(() => text(root, "data-fact", "turn"), (t) => t !== undefined, "the header after Open")
      const inspected = yield* Effect.promise(async () =>
        await (await fetch(`${base}/counter/${encodeURIComponent(key)}`, { headers, signal: AbortSignal.timeout(120_000) })).json() as { turn: number; readable: boolean; mode: { name: string } | null })
      assert.include(turn!, inspected.turn === 0 ? copy.actor.noTurn : copy.detail.turn(inspected.turn))
      assert.include(text(root, "data-fact", "mode")!, inspected.mode === null ? copy.detail.noMode : inspected.mode.name)
      assert.isTrue(inspected.readable)
      assert.isAtLeast(seen.filter((p) => p === path).length, 1, "the inspect, once opened")
    }).pipe(Effect.provide(layerOf(types, fetchSeen)), Effect.scoped), 600_000)

  // (ticket 551: the Agent tab's budget over a real loop harness, shem-golem's `harness` (Harness.loop, maxSteps 16);
  //  its model answers at once, so it is read idle, as shem-golem's scripts/spend.mjs reads it. Prompts held at a
  //  step, and no `spend` key, are the stub's: test/unit/harness-spend.test.ts and test/integration/actor-tabs.test.ts)
  it.live("a loop harness's Agent tab: its budget is the router's inspect's spend, no prompt running", () =>
    Effect.gen(function*() {
      const hkey = `arg:${JSON.stringify({ instructions: `console 551 ${Date.now()}`, workspace: null })}`
      const hpath = `${base}/harness/${encodeURIComponent(hkey)}`
      const made = yield* Effect.promise(() => fetch(`${hpath}/history`, { method: "POST", signal: AbortSignal.timeout(120_000) }))
      assert.strictEqual(made.status, 200, yield* Effect.promise(() => made.text()))
      const play = yield* overIo(HtmlPlay.make(WebActorDetail, { type: "harness", key: hkey, at: "agent", active: true, rows: 40, width: 180, opensAtTrouble: true, provider: "golem", url: base }), { ms: 120_000 })
      const root = play.root as Root
      // (the ask first, as for every Golem inspect; then the tab)
      yield* until(() => root.all(Locator.attr("role", "dialog")).length, (n) => n === 1, "the ask")
      yield* (play as unknown as { press: (k: string) => Effect.Effect<void> }).press("Enter")
      const budget = yield* until(() => { const [n] = root.all(Locator.attr("data-budget", "")); return n === undefined ? undefined : Locator.textOf(n) },
        (t) => t !== undefined && t !== copy.tabs207.agent.reading, "the budget read")
      const inspected = yield* Effect.promise(async () =>
        await (await fetch(hpath, { headers, signal: AbortSignal.timeout(120_000) })).json() as { spend?: { unit: string; limit: number; prompts: ReadonlyArray<unknown> } })
      assert.deepStrictEqual(inspected.spend, { unit: "steps", limit: 16, prompts: [] }, "the router's inspect: a loop harness, idle")
      assert.strictEqual(budget, "no prompt running, 16 steps each")
      assert.lengthOf(root.all(Locator.attr("role", "meter")), 0, "no bar: no prompt is running")
    }).pipe(Effect.provide(layerOf(["counter", "harness"], globalThis.fetch)), Effect.scoped), 600_000)
})

// (ticket 550: the Graph tab's static graph, `LoadGraph`, read from the router's `GET /graphy?permissions` (ticket 512),
//  shem-golem's app's type whose graph has every kind: it answers what the route itself answers, and wakes no agent)
describe("the Graph tab's static graph on a Golem server (ticket 550)", () => {
  it.live("LoadGraph answers the router's own GET /graphy?permissions: functions, calls, creates and core", () =>
    Effect.gen(function*() {
      const asked: Array<string> = []
      const fetchAsked = ((input: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(input))
        asked.push(u.pathname + u.search)
        return globalThis.fetch(input, init)
      }) as typeof globalThis.fetch
      const route = yield* Effect.promise(async () => {
        const r = await fetch(`${base}/graphy?permissions`, { headers, signal: AbortSignal.timeout(120_000) })
        return { status: r.status, body: await r.json() as { actor: string; functions: ReadonlyArray<string>; calls: ReadonlyArray<string>; creates: ReadonlyArray<string>; core: ReadonlyArray<string> } }
      })
      assert.strictEqual(route.status, 200, JSON.stringify(route.body))
      for (const kind of ["functions", "calls", "creates", "core"] as const) assert.isAbove(route.body[kind].length, 0, `graphy declares ${kind}`)
      const got = yield* Effect.gen(function*() { return yield* ((yield* LoadGraph) as any)({ type: "graphy" }) }).pipe(
        Effect.provide(LoadGraph.layer.pipe(Layer.provide(ShemClient.http({ connection: { url: base, types: ["graphy"] }, base, headers, fetch: fetchAsked })))),
        Effect.scoped) as Effect.Effect<any>
      assert.deepInclude(got, { functions: route.body.functions, calls: route.body.calls, creates: route.body.creates, core: route.body.core })
      assert.deepStrictEqual(asked.map((p) => p.replace(/^.*\/shem/, "")), ["/graphy?permissions"], "only the type's permissions are asked: no agent is woken")
    }), 600_000)
})
