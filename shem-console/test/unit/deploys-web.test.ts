// Ticket 225, unit: the web's Deploys (src/web/deploys-view.ts) drawn in the frame over fake versions, since no
// connection serves any until #429: newest first, a version's detail opened by Enter, the rollback note (a note, never
// a button), and a long list; then "no deployments" and "not served yet" as the connection keeps them; and on the
// screen, no single letter writes (ticket 340's rule, the frame's write keys among them), with a planted twin.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { ConsoleMessage, initOf, reduce, Screen, top, writeOf } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import { DeploysAnswer, Deployments, type Version } from "../../src/core/deploys.ts"
import { consoleKeys, deploysKeys, type Row } from "../../src/core/keys.ts"
import type { Provider } from "../../src/core/live.ts"
import { WebConsole } from "../../src/web/views.ts"
import { AtomRegistry } from "effect/reactivity"
import { ShemClient } from "../../src/core/client.ts"
import { coreLayer } from "../../src/core/services.ts"
import { Settings } from "../../src/core/settings.ts"
import { clientOf, settingsOf } from "./harness.ts"

const version = (id: string, created: string, over: Partial<Version> = {}): Version => ({
  id, created, by: null, current: false, message: null, commit: null, handlers: null, actorsLast: null, defectsSince: null, cannotRead: null, ...over
})
const at = (i: number) => new Date(Date.UTC(2026, 10, 1) + i * 3_600_000).toISOString()
// (out of order, as a provider might list them)
const THREE = [version("v13", at(13)), version("v15", at(15), { current: true, message: "add reset" }), version("v14", at(14))]
const MANY = Array.from({ length: 60 }, (_, i) => (i * 37) % 60).map((i) => version(`v${i}`, at(i), { current: i === 59 }))

type Named = Exclude<Provider, "unknown">
type Played = any
const DEPLOYED = "https://shop.example.com"
const connectionOf = (provider: Named, url = DEPLOYED) => ({ name: "staging", url, types: ["order"], production: false, provider })
/** The core's layer over a client connected as the frame is (its provider and URL: what `Deployments` reads), with
 *  the deployments a Shem would serve (#429), or, without them, what the connection keeps. */
const served = (versions: ReadonlyArray<Version> | null, provider: Named, url = DEPLOYED) => {
  const base = clientOf({ types: ["order"] })
  const client = { ...base, connection: { ...base.connection, url, provider } }
  const world = coreLayer.pipe(Layer.provideMerge(Layer.succeed(ShemClient, client)), Layer.provideMerge(Layer.succeed(Settings, settingsOf())), Layer.provideMerge(AtomRegistry.layer))
  return versions === null ? world
    : Layer.merge(world, Deployments.toLayer(Effect.succeed(() => Effect.succeed(DeploysAnswer.Listed({ versions })))))
}

const play = (versions: ReadonlyArray<Version> | null, provider: Named, url?: string, start: Screen = Screen.Deploys({})) =>
  <A>(f: (p: Played) => Effect.Effect<A, unknown, any>): Effect.Effect<A, unknown, never> =>
    Effect.gen(function*() {
      const p = yield* HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), start], width: 160, height: 40, connection: connectionOf(provider, url) })
      yield* TestHost.settle
      return yield* f(p)
    }).pipe(Effect.provide(served(versions, provider, url).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped) as Effect.Effect<A, unknown, never>

/** The versions' rows as drawn (a version's id is its row's `data-row`; the world lists no actors, so no other row is). */
const rowIds = (p: Played) => Effect.sync(() =>
  p.root.all(Locator.attr("data-row")).map((e: any) => String(e.attrs["data-row"])))
const selectedOf = (p: Played) => Effect.sync(() =>
  p.root.all(Locator.attr("aria-selected", "true")).map((e: any) => e.attrs["data-row"]).filter((id: unknown) => id !== undefined)[0])
const factsOf = (p: Played) => Effect.sync(() => {
  const dts = p.root.all(Locator.tag("dt")).map((e: any) => Locator.textOf(e)), dds = p.root.all(Locator.tag("dd")).map((e: any) => Locator.textOf(e))
  return dts.map((t: string, i: number) => [t, dds[i]])
})

describe("Deploys on the web, over fake versions", () => {
  it.effect("newest first, the current marked; the rollback note beside, never a button", () =>
    play(THREE, "cloudflare")((p) => Effect.gen(function*() {
      yield* p.expect(HtmlLocator.role("grid", { name: "Deploys" })).toExist()
      assert.deepStrictEqual(yield* rowIds(p), ["v15", "v14", "v13"])
      yield* p.expect(HtmlLocator.role("note", { name: "Rollback" })).toExist()
      yield* p.expect(Locator.text(/Code only\./)).toExist()
      yield* p.expect(HtmlLocator.role("button", { name: /roll ?back/i })).toBeAbsent()
    })))

  it.effect("Enter opens the version under the cursor: its detail, the unknown marked; Esc goes back", () =>
    play(THREE, "golem")((p) => Effect.gen(function*() {
      yield* p.press("j")
      yield* p.press("Enter")
      yield* TestHost.settle
      yield* p.expect(HtmlLocator.role("region", { name: "Deploy v14" })).toExist()
      const facts = yield* factsOf(p)
      assert.deepInclude(facts, [copy.deploys.detail.heads.handlers, copy.deploys.unknownMark])
      assert.deepInclude(facts, [copy.deploys.detail.heads.deployed, at(14)])
      yield* p.expect(Locator.text(/By the deploy’s move\./)).toExist()
      yield* p.press("Escape")
      yield* TestHost.settle
      yield* p.expect(HtmlLocator.role("grid", { name: "Deploys" })).toExist()
    })))

  it.effect("a long list (60, given out of order): newest first, the cursor at both ends, the last one's detail", () =>
    play(MANY, "cloudflare")((p) => Effect.gen(function*() {
      assert.deepStrictEqual(yield* rowIds(p), Array.from({ length: 60 }, (_, i) => `v${59 - i}`))
      yield* p.press("k")
      assert.strictEqual(yield* selectedOf(p), "v59", "above the first, it stays")
      for (let i = 0; i < 65; i++) yield* p.press("j")
      yield* TestHost.settle
      assert.strictEqual(yield* selectedOf(p), "v0", "past the last, it stays")
      yield* p.press("Enter")
      yield* TestHost.settle
      yield* p.expect(HtmlLocator.role("region", { name: "Deploy v0" })).toExist()
    })))

  it.effect("a deep link to a version opens its detail", () =>
    play(THREE, "cloudflare", undefined, Screen.Deploys({ version: "v13" }))((p) =>
      p.expect(HtmlLocator.role("region", { name: "Deploy v13" })).toExist()))
})

describe("Deploys on the web, as the connection keeps them (decision 1141)", () => {
  it.effect("SQLite: no deployments, said as such; no grid, no button", () =>
    play(null, "sqlite", "http://127.0.0.1:8787")((p) => Effect.gen(function*() {
      yield* p.expect(Locator.text(copy.deploys.none("SQLite"))).toExist()
      yield* p.expect(HtmlLocator.role("grid", { name: "Deploys" })).toBeAbsent()
      yield* p.expect(Locator.text(/Not on SQLite\./)).toExist()
    })))

  it.effect("a deployed Worker: not served yet, naming the command", () =>
    play(null, "cloudflare")((p) => Effect.gen(function*() {
      yield* p.expect(Locator.text(copy.deploys.notServed("Cloudflare"))).toExist()
      yield* p.expect(Locator.text("shem deployments cloudflare")).toExist()
    })))

  it.effect("the sidebar's Deploys entry opens it", () =>
    Effect.gen(function*() {
      const p = yield* HtmlPlay.make(WebConsole, { start: [Screen.Actors({})], width: 160, height: 40, connection: connectionOf("sqlite", "http://127.0.0.1:8787") })
      yield* TestHost.settle
      yield* p.click(HtmlLocator.role("link", { name: "Deploys" }))
      yield* TestHost.settle
      yield* p.expect(Locator.text(copy.deploys.none("SQLite"))).toExist()
    }).pipe(Effect.provide(served(null, "sqlite", "http://127.0.0.1:8787").pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped))
})

// ---------------------------------------------------------------- no key on the screen writes (ticket 340)

const LETTERS = [..."abcdefghijklmnopqrstuvwxyz", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"]
/** The letters bound on Deploys (its own rows and the frame's write keys) that open a write's dialog there. */
const writingOn = (rows: ReadonlyArray<Row<unknown>>, writes: (letter: string) => boolean) =>
  LETTERS.filter((l) => rows.some((r) => r.key === l) && writes(l))

/** The footer's key hints as drawn: each hint's key. */
const hintKeys = (p: Played) => Effect.sync(() => {
  const list = p.root.all(Locator.attr("aria-label", copy.web.frame.keyHints))[0]
  return list === undefined ? [] : Locator.all(list, Locator.tag("kbd")).map((e: any) => Locator.textOf(e))
})

describe("Deploys' key hints offer only what can happen (ticket 475)", () => {
  it.effect("an empty list (SQLite keeps none): R and esc, no move, no open", () =>
    play(null, "sqlite", "http://127.0.0.1:4000")((p) => Effect.gen(function*() {
      yield* p.expect(Locator.text(copy.deploys.none("SQLite"))).toExist()
      assert.deepStrictEqual(yield* hintKeys(p), ["R", "esc"])
    })))

  it.effect("a list of three: every key, for each can happen", () =>
    play(THREE, "cloudflare")((p) => Effect.gen(function*() {
      yield* p.expect(HtmlLocator.role("grid", { name: "Deploys" })).toExist()
      assert.deepStrictEqual(yield* hintKeys(p), copy.keys.deploys.map(([k]) => k))
    })))

  it.effect("a list of one: open, refresh and back, but no move", () =>
    play([version("v1", at(1))], "cloudflare")((p) => Effect.gen(function*() {
      yield* p.expect(HtmlLocator.role("grid", { name: "Deploys" })).toExist()
      assert.deepStrictEqual(yield* hintKeys(p), ["enter", "R", "esc"])
    })))
})

describe("Deploys: no single letter writes (ticket 340's rule)", () => {
  const model = initOf({ start: [Screen.Actors({}), Screen.Deploys({})], width: 160, height: 40, connection: { name: "local", url: "http://127.0.0.1:8787", types: ["order"], production: false } })
  const opensWrite = (letter: string) => {
    // (a write key opens a dialog only when `writeOf` gives a write; Deploys gives none)
    const row = consoleKeys.write.find((r) => r.key === letter)
    if (row === undefined) return false
    const next = reduce(model, row.message as ConsoleMessage)
    return next.dialog !== null
  }

  it("on Deploys and a version's detail, every write key says why and opens nothing; its own keys write nothing", () => {
    assert.strictEqual(top(model)._tag, "Deploys")
    assert.isNotEmpty(consoleKeys.write.filter((r) => /^[a-zA-Z]$/.test(r.key)), "the frame binds write letters (not vacuous)")
    assert.deepStrictEqual(writingOn([...consoleKeys.write, ...deploysKeys], opensWrite), [])
    assert.deepStrictEqual(writeOf(model, "invoke"), { reason: copy.writes.noActor })
    // (every other write says why without a dialog: not served, or no call to cancel)
    for (const r of consoleKeys.write) assert.property(writeOf(model, (r.message as { readonly action: Parameters<typeof writeOf>[1] }).action), "reason", r.key)
    const detail = { ...model, stack: [Screen.Actors({}), Screen.Deploys({ version: "v1" })] as typeof model.stack }
    assert.deepStrictEqual(writeOf(detail, "invoke"), { reason: copy.writes.noActor })
  })

  it("a planted twin, a writeOf that lets Deploys' c open New actor as a list's does, fails it", () => {
    const plantedWriteOf: typeof writeOf = (m, action, n) =>
      action === "invoke" && top(m)._tag === "Deploys" ? writeOf({ ...m, stack: [Screen.ActorsOfType({ type: "order" })] }, action, n) : writeOf(m, action, n)
    const writesBy = (w: typeof writeOf) => (letter: string) => {
      const row = consoleKeys.write.find((r) => r.key === letter)
      const action = row === undefined ? undefined : (row.message as { readonly action?: Parameters<typeof writeOf>[1] }).action
      return action !== undefined && "write" in w(model, action)
    }
    assert.deepStrictEqual(writingOn([...consoleKeys.write, ...deploysKeys], writesBy(writeOf)), [], "the real one")
    assert.deepStrictEqual(writingOn([...consoleKeys.write, ...deploysKeys], writesBy(plantedWriteOf)), ["c"])
  })
})
