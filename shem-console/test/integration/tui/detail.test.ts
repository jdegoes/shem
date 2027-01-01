// Ticket 347, integration: the terminal's actor detail over the real Shem client (the TUI's own client Layer)
// against #331's throwaway `shem dev` SQLite app with the sample shop (test/fixture/shem-dev.ts). A seeded order opens
// with its header as today's `inspect` gives it: the status as inspected, its turn, its mode, and the revision marked
// not served (as inspected) until #258. It opens the same way from the list's Enter and from a deep link. On a Golem
// connection, played by #331's capability stub in front of the shop, the detail asks before its first inspect: no
// inspect reaches the stub until Enter.
//
// Gains: a check's actor opens the same way once checks are served (#277), `describe("golem revision")` with #261,
// and `describe("incident")`, o-48213 at turn 41 with attempt 42✘ and its trouble line, with #240 and #258.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { linkOf, readLink } from "../../../src/core/routes.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { overIo, settledIo } from "../../fixture/settled.ts"
import { type Dev, orderKey, SHOP, startDev } from "../../fixture/shem-dev.ts"
import { printLogOnFailure } from "../../fixture/vitest-log.ts"

const ID = SHOP.fresh[2]!, KEY = orderKey(ID)
let dev: Dev, golem: Stub
/** What `shem inspect order <key> --json` showed. */
let inspected: { readonly turn: number; readonly mode: { readonly name: string } | null }

beforeAll(async () => {
  dev = await startDev({ seed: "shop" })
  inspected = JSON.parse(await dev.shemAsync(["inspect", "order", KEY, "--json"]))
  golem = await startStub(tableOf("shem-golem"), dev.url, dev.headers)
}, 180_000)
afterAll(async () => { await golem?.close(); await dev?.stop() }, 30_000)
printLogOnFailure(() => [dev])

const run = (on: { readonly url: string; readonly headers: Readonly<Record<string, string>>; readonly provider?: string }, body: Effect.Effect<void, any, any>) =>
  Effect.runPromise(body.pipe(
    Effect.provide(clientLayer({ url: on.url, types: dev.types, headers: on.headers, ...(on.provider === undefined ? {} : { provider: on.provider as never }) })
      .pipe(Layer.provideMerge(TestHost.layer()))),
    Effect.scoped) as Effect.Effect<void>)
const connection = (url: string, provider?: "golem") => ({ name: "fixture", url, types: [...dev.types], production: false, ...(provider === undefined ? {} : { provider }) })
type Rooted = { readonly root: { readonly all: (l: Locator.Locator) => ReadonlyArray<any> } }
const lines = (play: Rooted): ReadonlyArray<string> => play.root.all(Locator.tag("text")).map(Locator.textOf)
/** The detail's header row: the one with its title and its turn. */
const headOf = (play: Rooted, key: string) => [lines(play).find((l) => l.includes(`order ${key}`) && l.includes(copy.actor.asInspected)) ?? "", lines(play).find((l) => /^turn \d/.test(l)) ?? ""].join("   ")

/** The header as `inspect` gives it: the status as inspected, the turn, the mode, the revision not served. */
const assertHeader = (head: string) => {
  assert.include(head, copy.actor.asInspected)
  assert.include(head, copy.detail.turn(inspected.turn))
  assert.include(head, inspected.mode === null ? copy.detail.noMode : inspected.mode.name)
  assert.include(head, `${copy.actor.revisionNotServed} (${copy.actor.asInspected})`)
}

describe("the terminal's actor detail over shem dev (#347)", () => {
  it("a seeded order opens with its header as inspect gives it, from a deep link", () =>
    run({ url: dev.url, headers: dev.headers }, Effect.gen(function*() {
      const screen = readLink(linkOf({ connection: "fixture", screen: Screen.Actor({ type: "order", key: KEY }) })).screen
      const play = (yield* overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), screen], width: 130, height: 40, connection: connection(dev.url) }))) as unknown as Rooted & { expect: any }
      yield* settledIo()
      yield* play.expect(Locator.text(/State after turn/)).toExist()
      assertHeader(headOf(play, KEY))
      assert.isTrue(lines(play).some((l) => l.includes("[1 State]")), "the strip, State shown")
    })), 120_000)

  it("the same from the order list's Enter", () =>
    run({ url: dev.url, headers: dev.headers }, Effect.gen(function*() {
      const play = (yield* overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.ActorsOfType({ type: "order" })], width: 130, height: 40, connection: connection(dev.url) }))) as unknown as Rooted & { expect: any; pressKey: any }
      yield* settledIo()
      yield* play.expect(Locator.text(/order/)).toExist()
      // (the cursor walked to the order, by its key as the list draws it)
      for (let i = 0; i < 40 && !lines(play).some((l) => l.startsWith(" ▸") && l.includes(ID)); i++) yield* play.pressKey("j")
      yield* play.pressKey("return")
      yield* settledIo()
      yield* play.expect(Locator.text(/State after turn/)).toExist()
      assertHeader(headOf(play, KEY))
    })), 120_000)

  it("on Golem (the stub's Golem table), it asks before its first inspect, and Enter opens", () =>
    run({ url: golem.url, headers: {}, provider: "golem" }, Effect.gen(function*() {
      const play = (yield* overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "order", key: KEY })], width: 130, height: 40,
        connection: connection(golem.url, "golem") }))) as unknown as Rooted & { expect: any; pressKey: any }
      yield* settledIo()
      yield* play.expect(Locator.text(new RegExp(copy.actor.ask.head))).toExist()
      const inspects = () => golem.requests.filter((r) => r.method === "GET" && r.path.startsWith(`/order/${encodeURIComponent(KEY)}`) && !r.probe).length
      assert.strictEqual(inspects(), 0, "no inspect before Enter")
      yield* play.pressKey("return")
      yield* settledIo()
      yield* play.expect(Locator.text(/State after turn/)).toExist()
      assert.isAtLeast(inspects(), 1, "Enter inspects")
    })), 120_000)

  it.todo("a check's actor opens the same way, at its trouble (lands with #277, the checks served)")
  describe("golem revision", () => {
    it.todo("on Golem the revision and a queued update are read without an inspect, and it asks only when one is queued (lands with #261)")
  })
  describe("incident", () => {
    it.todo("o-48213 at turn 41 with attempt 42✘, its trouble line and the revision it ran (lands with #240 and #258)")
  })
})
