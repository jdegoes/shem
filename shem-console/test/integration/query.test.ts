// Ticket 199, integration: the query language over the real Shem client, against #331's throwaway `shem dev` SQLite
// app with the sample shop (test/fixture/shem-dev.ts; no Golem). Each query, evaluated by the core over the page it
// reads (`readPage`, the query bar's Command), equals the same filter applied by this test to what `shem actors`
// (and, for state and mode, `shem inspect`) print. Degraded: no provider serves the filter yet (S10, #251), so the
// bar runs it over one page and says so, on the screen it draws. Gain: the `served filter` block lands with #251.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { Locator, TestHost } from "effect/ui/testing"
import * as ShemClient from "../../src/core/client.ts"
import { copy } from "../../src/core/copy.ts"
import { type queryBarScreen, readPage, type Subject } from "../../src/core/query-bar.ts"
import { evaluate, needs, parse, type Query, typesOf } from "../../src/core/query.ts"
import { coreLayer } from "../../src/core/services.ts"
import * as Settings from "../../src/core/settings.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { settledIo } from "../fixture/settled.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"
import { readFull } from "../harness/read.ts"
import { mount } from "../unit/harness.ts"

let dev: Dev
beforeAll(async () => { dev = await startDev({ seed: "shop" }) }, 180_000)
afterAll(async () => { await dev?.stop() }, 30_000)
printLogOnFailure(() => [dev])

const connection = () => ({ url: dev.url, types: dev.types })
const clientLayer = () => Layer.succeed(ShemClient.ShemClient, ShemClient.make({ connection: connection(), base: dev.url, headers: dev.headers })).pipe(
  Layer.merge(Settings.direct({ name: "local", url: dev.url, headers: dev.headers, types: connection().types })))

/** An actor as the CLI prints it: `shem actors <type> --json` (the first `limit`), and `shem inspect` when asked. */
interface Printed { readonly type: string; readonly key: string; readonly turn?: number; readonly active?: string; readonly created?: string; readonly state?: any; readonly mode?: string | null }
const printed = async (types: ReadonlyArray<string>, limit: number, inspect: boolean): Promise<ReadonlyArray<Printed>> => {
  const out: Array<Printed> = []
  for (const type of types) {
    if (out.length >= limit) break
    const page = JSON.parse(await dev.shemAsync(["actors", type, "--json", "--limit", String(limit - out.length)])) as { actors: ReadonlyArray<Omit<Printed, "type">> }
    for (const a of page.actors) out.push({ type, ...a })
  }
  if (!inspect) return out
  return Promise.all(out.map(async (a) => {
    const d = JSON.parse(await dev.shemAsync(["inspect", a.type, a.key, "--json"])) as { state: unknown; mode: { name: string } | null }
    return { ...a, state: d.state, mode: d.mode?.name ?? null }
  }))
}

const parsed = (s: string): Query => {
  const p = parse(s, { types: dev.types })
  if (p._tag !== "Query") throw new Error(`${s}: ${JSON.stringify(p)}`)
  return p.query
}

/** Each query, and the filter this test applies to what the CLI printed: written apart from the core's evaluator. */
const now = () => Date.now()
const CASES: ReadonlyArray<readonly [string, (a: Printed) => boolean]> = [
  ["type:order", (a) => a.type === "order"],
  ["type:order,payment", (a) => a.type === "order" || a.type === "payment"],
  ["-type:order", (a) => a.type !== "order"],
  ["-type:order,payment", (a) => a.type !== "order" && a.type !== "payment"],
  ["key:arg:{", (a) => a.key.startsWith("arg:{")],
  ["key~o-510", (a) => a.key.includes("o-510")],
  ["type:order key~o-48", (a) => a.type === "order" && a.key.includes("o-48")],
  ["turn>1", (a) => (a.turn ?? 0) > 1],
  ["turn<=2 type:order", (a) => (a.turn ?? 0) <= 2 && a.type === "order"],
  ["turn:2", (a) => (a.turn ?? 0) === 2],
  ["since:1h", (a) => now() - Date.parse(a.active ?? a.created ?? "1970-01-01") <= 3_600_000],
  ["-since:1h", (a) => !(now() - Date.parse(a.active ?? a.created ?? "1970-01-01") <= 3_600_000)],
  ["type:order state.total=\"\"", (a) => a.type === "order" && a.state?.total === ""],
  ["type:order -state.total=\"\"", (a) => a.type === "order" && a.state?.total !== ""],
  ["type:order state.total>5000", (a) => a.type === "order" && typeof a.state?.total === "number" && a.state.total > 5000],
  ["type:order state.total~49", (a) => a.type === "order" && a.state?.total !== undefined && String(a.state.total).includes("49")],
  ["type:order,inventory mode:awaiting-payment", (a) => (a.type === "order" || a.type === "inventory") && a.mode === "awaiting-payment"],
  // (a field Shem does not serve yet filters nothing, and is named: S9's status)
  ["type:order status:defect", (a) => a.type === "order"]
]

describe("each query over a page of the shop equals the filter applied to shem actors", () => {
  for (const [s, filter] of CASES)
    it.live(s, () =>
      Effect.gen(function*() {
        const q = parsed(s)
        const types = typesOf(q, dev.types)
        const answer = yield* readPage({ types: [...types], detail: needs(q).detail, limit: 200 })
        assert.strictEqual(answer._tag, "LoadedPage")
        if (answer._tag !== "LoadedPage") return
        const ours = evaluate(q, answer.rows as ReadonlyArray<Subject>, now()).rows.map((r) => `${r.type}/${r.key}`)
        const theirs = (yield* Effect.promise(() => printed(types, 200, needs(q).detail))).filter(filter).map((a) => `${a.type}/${a.key}`)
        assert.deepStrictEqual(ours, theirs)
        // (not vacuous: the shop's seed gives each of these a result to compare, or none on purpose)
        if (s !== "-since:1h" && s !== "-type:order,payment" && !s.includes("mode:")) assert.isAbove(theirs.length, 0, `${s} matched nothing`)
        if (s.includes("status:")) assert.deepStrictEqual(evaluate(q, answer.rows as ReadonlyArray<Subject>, now()).unserved, ["status"])
      }).pipe(Effect.provide(clientLayer())), 60_000)
})

describe("degraded: no provider serves the filter (S10), so it runs over one page and says so", () => {
  it.live("over a page of ten, it filters those ten only, and its note says the page only", () =>
    Effect.gen(function*() {
      const q = parsed("type:order key~o-4")
      const answer = yield* readPage({ types: ["order"], detail: false, limit: 10 })
      if (answer._tag !== "LoadedPage") return assert.fail(JSON.stringify(answer))
      assert.strictEqual(answer.rows.length, 10)
      assert.isTrue(answer.more, "the shop has more orders than the page")
      const theirs = (yield* Effect.promise(() => printed(["order"], 10, false))).filter((a) => a.key.includes("o-4")).map((a) => a.key)
      assert.deepStrictEqual(evaluate(q, answer.rows as ReadonlyArray<Subject>, now()).rows.map((r) => r.key), theirs)
    }).pipe(Effect.provide(clientLayer())), 60_000)

  it.live("the bar's screen, over the real client, says filtered on this page only", () =>
    Effect.gen(function*() {
      const play = yield* mount("QueryBar", { q: "type:order", types: dev.types.join(","), limit: "10" })
      yield* settledIo()
      // (the screen whole, not the printed text cut at 20 rows, ticket 431)
      const screen = () => readFull(play, "screen") as ReturnType<typeof queryBarScreen>
      assert.strictEqual(screen().where, copy.query.pageOnly(10))
      assert.isTrue(screen().gold)
      assert.strictEqual(screen().count, copy.query.count(10))
      // typed: a state term reads each actor's inspect, over the same page, and still says so
      yield* play.fire(Locator.attr("data-input"), "input", { value: "type:order state.total=\"\"" })
      yield* settledIo()
      const theirs = (yield* Effect.promise(() => printed(["order"], 10, true))).filter((a) => a.state?.total === "").map((a) => a.key)
      assert.deepStrictEqual(screen().rows.map((r) => r.key), theirs.slice(0, 12))
      assert.strictEqual(screen().where, copy.query.pageOnly(10))
    }).pipe(Effect.provide(coreLayer.pipe(Layer.provideMerge(clientLayer()), Layer.provideMerge(AtomRegistry.layer), Layer.provideMerge(TestHost.layer()))), Effect.scoped), 60_000)
})

describe("served filter", () => {
  // (the gain, with #251: the provider's filtered page equals the client-side one)
  it.todo("the provider's filtered page equals the one filtered here, for every query above")
})
