// Ticket 344, integration: the terminal's Overview over the real Shem client (the TUI's own client Layer) against
// #331's throwaway `shem dev` SQLite app (no Golem). The degraded form first: the headline and the By type rows
// match `shem actors` on the seed, and the status, checks and version cards say they are not served. A card whose
// source fails says so alone, the others staying. Golem past 10 000 agents (its 501 with `instead`) and Cluster's
// form are played by #331's capability stub. The gains land as the named `describe` blocks at the end.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { startStub, type Stub, type Table, tableOf } from "../../fixture/capability-stub.ts"
import { overIo, settledIo } from "../../fixture/settled.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"

const O = copy.overview
/** shem-sqlite whose listing fails: the By type card's source, alone. */
const listFails: Table = (() => {
  const sqlite = tableOf("shem-sqlite")
  const list = sqlite.routes.find((r) => r.name === "list")!
  return { ...sqlite, id: "shem-sqlite-list-fails", routes: [{ ...list, answer: { status: 500, body: { error: "the store is not answering" } } }, ...sqlite.routes.filter((r) => r !== list)] }
})()

let dev: Dev, golem: Stub, cluster: Stub, failing: Stub
beforeAll(async () => {
  dev = await startDev()
  ;[golem, cluster, failing] = await Promise.all([
    startStub(tableOf("shem-golem-past-cap"), dev.url, dev.headers),
    startStub(tableOf("shem-cluster"), dev.url, dev.headers),
    startStub(listFails, dev.url, dev.headers)
  ])
}, 180_000)
afterAll(async () => {
  await Promise.all([golem?.close(), cluster?.close(), failing?.close()])
  await dev?.stop()
}, 60_000)

const run = (url: string, body: Effect.Effect<void, any, any>) =>
  Effect.runPromise(body.pipe(Effect.provide(clientLayer({ url, types: dev.types, headers: dev.headers }).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped) as Effect.Effect<void>)
const open = (name: string, url: string) =>
  overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Overview()], connection: { name, url, types: [...dev.types], production: false }, width: 140, height: 60 }))
/** Overview's lines as drawn, its wrapped notes read as one. */
const said = (play: any): string =>
  play.root.all(Locator.tag("text")).filter((n: any) => String(n.props?.id ?? "").startsWith("overview-")).map((n: any) => Locator.textOf(n)).join("\n").replace(/\s+/g, " ")
const typeRow = (play: any, type: string): string | undefined => {
  const [n] = play.root.all(Locator.tag("text")).filter((x: any) => x.props?.id === `overview-type-${type}`)
  return n === undefined ? undefined : Locator.textOf(n).replace(/\s+/g, " ").trim().replace(/^▸ /, "")
}
const countOf = (type: string) => (JSON.parse(dev.shem(["actors", type, "--json"])) as { actors: ReadonlyArray<unknown> }).actors.length

describe("the terminal's Overview over shem dev (#344)", () => {
  it("the degraded form: the headline and By type match shem actors; status, checks and version say not served", async () => {
    await run(dev.url, Effect.gen(function*() {
      const play = yield* open("local", dev.url)
      yield* settledIo()
      let total = 0
      for (const type of dev.types) {
        const n = countOf(type)
        total += n
        assert.strictEqual(typeRow(play, type), `${type} ${n}`, type)
      }
      const text = said(play)
      assert.include(text, `${total} actors on local`)
      for (const note of [O.status.notServed, O.checks.notServed, O.version.notServed, O.defects.none]) assert.include(text, note)
      // (shem dev is on loopback: Restart is offered, with its command)
      assert.include(text, `shem restart --url ${dev.url}`)
    }))
  }, 120_000)

  it("a card whose source fails says so alone: the listing refused, the other cards stay", async () => {
    await run(failing.url, Effect.gen(function*() {
      const play = yield* open("failing", failing.url)
      yield* settledIo()
      const text = said(play)
      assert.match(text, /The actors could not be counted: .*the store is not answering/)
      for (const type of dev.types) assert.strictEqual(typeRow(play, type), `${type} ${copy.none}`, type)
      for (const note of [O.status.notServed, O.checks.notServed, O.version.notServed, O.defects.none]) assert.include(text, note)
      assert.include(text, `${copy.none} actors on failing`)
    }))
  }, 120_000)

  it("Golem past 10 000 agents: its 501 with instead is said in the card, and no count is a guess", async () => {
    await run(golem.url, Effect.gen(function*() {
      const play = yield* open("golem", golem.url)
      yield* settledIo()
      const text = said(play)
      assert.include(text, "the component has more agents than a listing reads (10000)")
      assert.include(text, "instead: golem agent list")
      for (const type of dev.types) assert.strictEqual(typeRow(play, type), `${type} ${copy.none}`, type)
      assert.include(text, `${copy.none} actors on golem`)
      // Golem serves no events stream (its router's 501, ticket 221), so
      // the defects card says it is not heard rather than "no defect"
      assert.include(text, O.defects.lost(""))
      assert.notInclude(text, O.defects.none)
    }))
  }, 120_000)

  it("Cluster's form: the listing served, so the counts are shem actors'; its history refusal touches no card", async () => {
    await run(cluster.url, Effect.gen(function*() {
      const play = yield* open("cluster", cluster.url)
      yield* settledIo()
      for (const type of dev.types) assert.strictEqual(typeRow(play, type), `${type} ${countOf(type)}`, type)
      const text = said(play)
      for (const note of [O.status.notServed, O.checks.notServed, O.version.notServed]) assert.include(text, note)
    }))
  }, 120_000)
})

describe("recent defects (lands with #240 and #258)", () => {
  it.todo("the incident's 23 defects after v14, from the turn journal, each with its code revision")
})

describe("check cards (lands with #277)", () => {
  it.todo("a card per firing check, its query line a focus stop, each failing alone, with Explain")
})
