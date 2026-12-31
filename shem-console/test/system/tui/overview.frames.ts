// Ticket 344, system (the real TUI on Bun, per #333): the terminal's Overview over #331's fixture, each frame kept
// to the fit rule as it is captured (frames.ts). Overview at 80×24 (one scrolling view: `j` to its last stop scrolls
// the headline away) and at 140 columns; its loading state (a server that holds the listing), its empty state (a
// fixture with no actors) and the degraded cards; Golem past 10 000 agents and Cluster's form through #331's
// capability stub.
import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, test } from "bun:test"
import { Effect } from "effect"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { mountFrames, startTuiFixture, type TuiFixture } from "./frames.ts"

const O = copy.overview
let fx: TuiFixture, empty: TuiFixture, golem: Stub, cluster: Stub, held: Server, heldUrl: string
beforeAll(async () => {
  ;[fx, empty] = await Promise.all([startTuiFixture(), startTuiFixture({ gated: true, seed: { counters: 0, carts: 0 } })])
  ;[golem, cluster] = await Promise.all([startStub(tableOf("shem-golem-past-cap"), fx.dev.url, fx.dev.headers), startStub(tableOf("shem-cluster"), fx.dev.url, fx.dev.headers)])
  // (a server that holds every request unanswered: the cards' loading state, as long as the test looks)
  held = createServer(() => undefined)
  await new Promise<void>((go) => held.listen(0, "127.0.0.1", () => go()))
  heldUrl = `http://127.0.0.1:${(held.address() as AddressInfo).port}`
}, 120_000)
afterAll(async () => {
  held?.closeAllConnections()
  await Promise.all([golem?.close(), cluster?.close(), new Promise((go) => held === undefined ? go(undefined) : held.close(() => go(undefined)))])
  await Promise.all([fx?.stop(), empty?.stop()])
}, 60_000)

/** The fixture's connection as the host's start gives it (its name, URL and types). */
const localOf = (f: TuiFixture) => ({ name: "local", url: f.dev.url, types: [...f.dev.types], production: false })
const over = (name: string, url: string) => ({
  layer: clientLayer({ url, types: fx.dev.types, headers: fx.dev.headers }),
  connection: { name, url, types: [...fx.dev.types], production: false }
})
const run = <A>(layer: unknown, body: Effect.Effect<A, any, any>) =>
  Effect.runPromise(body.pipe(Effect.provide(layer as never), Effect.scoped) as Effect.Effect<A>)
/** The frame's text read as one line: Overview's wrapped notes whole. */
const flat = (frame: string) => frame.replace(/[│┌┐└┘─]/g, " ").replace(/\s+/g, " ")
const counts = () => fx.dev.types.map((t) => [t, (JSON.parse(fx.dev.shem(["actors", t, "--json"])) as { actors: ReadonlyArray<unknown> }).actors.length] as const)

test("at 80×24: the headline and By type from shem actors, one scrolling view, j to Restart scrolls the headline away", async () => {
  const { first, last, back } = await run(fx.layer, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 80, height: 24, start: [Screen.Actors({}), Screen.Overview()], connection: localOf(fx) })
    const first = yield* f.until((s) => s.includes("5 actors on local") && s.includes("connected"), "the counts")
    for (let i = 0; i < 6; i++) yield* f.press("j")
    const last = yield* f.until((s) => s.includes(`▸ ${copy.tui.overview.restartKey}`), "Restart focused")
    for (let i = 0; i < 6; i++) yield* f.press("k")
    const back = yield* f.until((s) => s.includes("5 actors on local"), "the headline again")
    return { first, last, back }
  }))
  for (const [type, n] of counts()) assert.match(first, new RegExp(`▸? *${type}\\s+${n}\\b`), `${type} ${n}:\n${first}`)
  assert.match(first, /▸ counter/, "the first type has the focus")
  assert.ok(first.includes("j k move") && first.includes("enter open"), `Overview's keys in the header:\n${first}`)
  assert.ok(!last.includes("5 actors on local"), `scrolled:\n${last}`)
  assert.ok(flat(last).includes(`shem restart --url ${fx.dev.url}`), "Restart's command")
  // (ticket 426: more below says so, on the panel's last row; at the view's end, Version and Restart whole, no cue)
  const foot = (frame: string) => frame.split("\n").filter((l) => l.startsWith("│")).at(-1) ?? ""
  assert.ok(foot(first).includes(copy.tui.overview.moreBelow), `the cue at the foot:\n${first}`)
  assert.ok(!last.includes(copy.tui.overview.moreBelow) && flat(last).includes("Version"), `the end, Version shown:\n${last}`)
  assert.match(back, /▸ counter/)
}, 60_000)

test("at 140 columns: every card in one view, the degraded ones saying they are not served", async () => {
  const frame = await run(fx.layer, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 140, height: 50, start: [Screen.Actors({}), Screen.Overview()], connection: localOf(fx) })
    return yield* f.until((s) => s.includes("5 actors on local") && s.includes("connected"), "the counts")
  }))
  const text = flat(frame)
  for (const note of [O.status.notServed, O.checks.notServed, O.version.notServed, O.defects.none]) assert.ok(text.includes(note), `${note}:\n${frame}`)
  for (const title of [O.types.title, O.status.title, O.checks.title, O.defects.title, O.version.title, O.restart.title]) assert.ok(frame.includes(`─ ${title} `), title)
  assert.ok(!frame.includes("││"), "one panel: Overview is not split")
}, 60_000)

test("loading: a server that has not answered, each card still drawn, no count guessed", async () => {
  const { layer, connection } = over("held", heldUrl)
  const frame = await run(layer, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 120, height: 40, start: [Screen.Actors({}), Screen.Overview()], connection })
    return yield* f.until((s) => s.includes(O.types.loading), "Counting actors")
  }))
  assert.ok(frame.includes(`${copy.none} actors on held`), `no count guessed:\n${frame}`)
  assert.match(frame, /▸ counter\s+…/)
  assert.ok(flat(frame).includes(O.checks.notServed))
}, 60_000)

test("empty: no actors yet, with the call that makes one", async () => {
  const frame = await run(empty.layer, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 120, height: 40, start: [Screen.Actors({}), Screen.Overview()], connection: localOf(empty) })
    return yield* f.until((s) => s.includes("0 actors on local") && s.includes("connected"), "no actors")
  }))
  assert.ok(flat(frame).includes("No actors yet. Call one: shem call counter"), frame)
  assert.match(frame, /▸ counter\s+0/)
}, 60_000)

test("Golem past 10 000 agents, through the capability stub: its 501 with instead in the card, every count —", async () => {
  const { layer, connection } = over("golem", golem.url)
  const frame = await run(layer, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 140, height: 50, start: [Screen.Actors({}), Screen.Overview()], connection })
    return yield* f.until((s) => s.includes("instead: golem agent list"), "the provider's answer")
  }))
  assert.ok(flat(frame).includes("the component has more agents than a listing reads (10000)"))
  for (const type of fx.dev.types) assert.match(frame, new RegExp(`${type}\\s+${copy.none}`), type)
  assert.ok(frame.includes(`${copy.none} actors on golem`))
}, 60_000)

test("Cluster's form, through the capability stub: its listing served, the counts shem actors'", async () => {
  const { layer, connection } = over("cluster", cluster.url)
  const frame = await run(layer, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 140, height: 50, start: [Screen.Actors({}), Screen.Overview()], connection })
    return yield* f.until((s) => s.includes("5 actors on cluster"), "the counts")
  }))
  for (const [type, n] of counts()) assert.match(frame, new RegExp(`${type}\\s+${n}\\b`), type)
}, 60_000)
