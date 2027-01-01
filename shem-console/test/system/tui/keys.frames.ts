// Ticket 340, system (the real TUI on Bun, per #333): the guide's key grammar replayed over #331's fixture, each
// step's frame asserted and kept to the fit rule (frames.ts, now also: the last row is never blank). Enter in, `-`
// back and again, Tab through the panels and the agent's pane, Esc one step at a time; `c` opens New actor, the keys
// outside it do nothing and Esc closes it; letters typed into the palette never act. No single-letter key writes:
// every one of them pressed on the list and on an actor, with writes on and with writes off, and the fixture sees no
// write request (its requests counted) and no new actor. The mock's flows (console/mocks/tui/flow-keys.mjs) walk
// screens no ticket has built yet; each of their keys is in the terminal's table or named with the ticket that
// brings its view, and their step-by-step replay is #380's.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { NO_TIME } from "../../../src/core/capabilities.ts"
import * as ShemClient from "../../../src/core/client.ts"
import { coreLayer } from "../../../src/core/services.ts"
import * as Settings from "../../../src/core/settings.ts"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import type { ConnectionInfo } from "../../../src/core/domain.ts"
import { consoleKeys, type Key, type Row } from "../../../src/core/keys.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { tuiKeys } from "../../../src/tui/keys.ts"
import { mountFrames, startTuiFixture, type TuiFixture } from "./frames.ts"

let fx: TuiFixture
// (no carts: on their empty list `c` is New actor, while a counter's row has the list's write keys, ticket 200)
beforeAll(async () => { fx = await startTuiFixture({ gated: true, seed: { counters: 3, carts: 0 } }) }, 90_000)
afterAll(async () => { await fx?.stop() }, 30_000)

const sent: Array<string> = []
/** Every request's path and query, GETs too: the read-only case waits on the probe's last GET. */
const asked: Array<string> = []
// (a read-write connection's capability map, ticket 197, sends one non-GET unasked, its writes probe: a `POST /` with
// a `Trigger-At` that is no time, which every router refuses with 400 before it writes anything; on a read-write
// layer that one is not counted, and any other request still is. A read-only layer counts every non-GET: it sends
// none, the probe included, decision 985)
const probing = (input: string | URL | Request, init?: RequestInit) =>
  new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get("trigger-at") === NO_TIME
const counting = (readOnly: boolean) => ((input: string | URL | Request, init?: RequestInit) => {
  const method = init?.method ?? (input instanceof Request ? input.method : "GET")
  const url = new URL(String(input instanceof Request ? input.url : input))
  asked.push(`${method} ${url.pathname}${url.search}`)
  if (method !== "GET" && (readOnly || !probing(input, init))) sent.push(`${method} ${url.pathname}`)
  return globalThis.fetch(input, init)
}) as typeof globalThis.fetch
const layerFor = (readOnly: boolean) => clientLayer({ url: fx.dev.url, types: fx.dev.types, headers: fx.dev.headers, readOnly, fetch: counting(readOnly) })
/** Planted (decision 985): a read-only client whose map still sends the writes probe, as before the fix. */
const plantedLayer = () => coreLayer.pipe(
  Layer.provideMerge(ShemClient.httpTracked({ connection: { url: fx.dev.url, types: fx.dev.types, name: "local", readOnly: true }, base: fx.dev.url, headers: fx.dev.headers, fetch: counting(true) })),
  Layer.provideMerge(Settings.direct({ name: "local", url: fx.dev.url, headers: fx.dev.headers, types: fx.dev.types, fetch: counting(true), writes: false })),
  Layer.provideMerge(AtomRegistry.layer))
const run = <A>(readOnly: boolean, body: Effect.Effect<A, any, any>) =>
  Effect.runPromise(body.pipe(Effect.provide(layerFor(readOnly) as Layer.Layer<any>), Effect.scoped) as Effect.Effect<A>)
const local = (writes: boolean): ConnectionInfo => ({ name: "local", url: fx.dev.url, types: [...fx.dev.types], production: false, ...(writes ? {} : { writes: false }) })
const actors = () => fx.dev.types.map((t) => (JSON.parse(fx.dev.shem(["actors", t, "--json"])) as { actors: ReadonlyArray<unknown> }).actors.length)
const lines = (frame: string) => frame.split("\n")
const last = (frame: string) => lines(frame).filter((l) => l !== "").at(-1) ?? ""
/** A core key as the renderer's own key press, then the frame settled. */
const key = (f: { readonly app: any; readonly press: (k: string, m?: { readonly shift?: boolean }) => Effect.Effect<void> }, k: Key) => Effect.gen(function*() {
  if (k === "enter") yield* f.app.pressEnter
  else if (k === "escape") yield* f.app.pressEscape
  else if (k === "tab") yield* f.app.pressKey("\t")
  else { const n = tuiKeys[k]!; yield* f.press(n.key, n.shift === true ? { shift: true } : undefined) }
  yield* f.app.settle
}) as Effect.Effect<void>
const DIALOG = /shem create cart/

test("the key grammar over the fixture: in, back, previous, panels, the agent's pane, a dialog and the palette", async () => {
  await run(false, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 140, height: 40, start: [Screen.ActorsOfType({ type: "counter" })], connection: local(true) })
    const list = yield* f.until((s) => s.includes("3 actors") && s.includes("connected"), "the counters")
    assert.match(last(list), /local · events \w+ · journal [^·]+ · writes on · /, `the command line's facts:\n${list}`)
    yield* key(f, "enter")
    yield* f.until((s) => s.includes("State after turn") && s.includes("││"), "a counter beside its list")
    yield* key(f, "tab")
    yield* f.until((s) => lines(s)[1]!.includes("j k move"), "Tab: the list has the keys")
    yield* key(f, "a")
    yield* f.until((s) => s.includes(copy.tui.frame.agentKeys[0]![1]), "a: the agent's pane")
    yield* key(f, "escape")
    const closed = yield* f.until((s) => !s.includes(copy.tui.frame.agentKeys[0]![1]), "Esc: the pane closed")
    assert.ok(closed.includes("State after turn"), "one Esc: the pane, not the actor")
    yield* key(f, "escape")
    yield* f.until((s) => !s.includes("State after turn"), "Esc: back to the list")
    yield* key(f, "-")
    yield* f.until((s) => s.includes("State after turn"), "-: the actor again")
    yield* key(f, "-")
    yield* f.until((s) => !s.includes("State after turn"), "- again: the list")
    yield* key(f, "c")
    // (ticket 461: the fixture serves its method list, so `c` on a row opens Invoke on it, not New actor; Esc closes it)
    const invoke = copy.invoke.title("counter", ["k"]).replace(/ k$/, "")
    const method = yield* f.until((s) => s.includes(invoke), "c on a row: Invoke, from Shem's method list")
    assert.ok(!DIALOG.test(method), `not New actor on a row:\n${method}`)
    yield* key(f, "escape")
    yield* f.until((s) => !s.includes(invoke), "Esc: Invoke closed")
  }))
  await run(false, Effect.gen(function*() {
    const f = yield* mountFrames({ width: 140, height: 40, start: [Screen.ActorsOfType({ type: "cart" })], connection: local(true) })
    yield* f.until((s) => s.includes("No live actors yet") && s.includes("connected"), "no carts")
    yield* key(f, "c")
    const dialog = yield* f.until((s) => DIALOG.test(s), "c with no row: New actor")
    assert.ok(dialog.includes(copy.dialogs.title.create("cart")), `the dialog's title:\n${dialog}`)
    for (const k of ["a", "j", "o", "-", "r", ":"] as const) yield* key(f, k)
    const still = yield* f.frame
    assert.ok(DIALOG.test(still) && !still.includes(copy.tui.frame.agentKeys[0]![1]), `keys outside the dialog do nothing:\n${still}`)
    yield* key(f, "escape")
    yield* f.until((s) => !DIALOG.test(s), "Esc: the dialog closed")
    yield* key(f, ":")
    yield* f.type("caxr")
    const typed = yield* f.frame
    assert.ok(!DIALOG.test(typed) && last(typed).includes(":caxr"), `letters typed into the palette never act:\n${typed}`)
    yield* key(f, "escape")
    yield* f.until((s) => !last(s).includes(":caxr"), "Esc: the palette closed")
  }))
  assert.deepStrictEqual(sent, [], "no write left")
}, 90_000)

/** Every single-letter key the terminal binds anywhere (the frame's, the writes', the host's, each view's). */
const letters = [...new Set((Object.values(consoleKeys) as ReadonlyArray<ReadonlyArray<Row<unknown>>>).flat().filter((r) => r.host !== "web").map((r) => r.key)
  .filter((k) => /^[A-Za-z]$/.test(k) && k !== "q"))]

for (const writes of [true, false]) {
  test(`no single-letter key writes (writes ${writes ? "on" : "off"}): each pressed on the list and on an actor, and the fixture sees no write`, async () => {
    sent.length = 0
    const before = actors()
    const counter = (JSON.parse(fx.dev.shem(["actors", "counter", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
    const starts = [[Screen.ActorsOfType({ type: "counter" })], [Screen.ActorsOfType({ type: "cart" })], [Screen.ActorsOfType({ type: "counter" }), Screen.Actor({ type: "counter", key: counter })]]
    for (const start of starts) {
      await run(!writes, Effect.gen(function*() {
        const f = yield* mountFrames({ width: 120, height: 30, start, connection: local(writes) })
        yield* f.until((s) => s.includes("connected"), "the screen")
        for (const k of letters) {
          yield* key(f, k as Key)
          const frame = yield* f.frame
          if (DIALOG.test(frame)) yield* key(f, "escape")
          if (k === "a") yield* key(f, "escape")
        }
        const end = yield* f.frame
        if (!writes) assert.ok(/writes are off for local/.test(end) || end.includes(copy.frame.writesOff), `the lock and the reason:\n${end}`)
      }))
    }
    assert.deepStrictEqual(sent, [], `no write request: ${letters.join(" ")}`)
    assert.deepStrictEqual(actors(), before, "no new actor")
  }, 120_000)
}

/** A read-only frame mounted over `layer`, left until its capability map's last GET (`/?events`, asked after
 *  `/?calls`) has gone and a writes probe would have followed; the non-GETs it sent. */
const readOnlyFrame = async (layer: Layer.Layer<any>) => {
  sent.length = 0
  asked.length = 0
  await Effect.runPromise(Effect.gen(function*() {
    const f = yield* mountFrames({ width: 120, height: 30, start: [Screen.ActorsOfType({ type: "counter" })], connection: local(false) })
    yield* f.until((s) => s.includes("connected"), "the screen")
    const probed = () => {
      const calls = asked.findIndex((a) => a.startsWith("GET /?calls"))
      return calls >= 0 && asked.slice(calls).some((a) => a.startsWith("GET /?events"))
    }
    for (let i = 0; i < 300 && !probed(); i++) yield* Effect.sleep("50 millis")
    assert.ok(probed(), `the map was probed: ${asked.join(", ")}`)
    // (the writes probe, where it is sent, follows the events GET at once)
    yield* Effect.sleep("1 second")
  }).pipe(Effect.provide(layer), Effect.scoped) as Effect.Effect<void>)
  return [...sent]
}

test("a read-only frame sends no request but GETs, its capability map's included (decision 985)", async () => {
  assert.deepStrictEqual(await readOnlyFrame(layerFor(true) as Layer.Layer<any>), [], "no non-GET from a read-only console")
}, 60_000)

test("planted: a read-only frame whose map still probes writes is caught (decision 985)", async () => {
  assert.deepStrictEqual(await readOnlyFrame(plantedLayer() as Layer.Layer<any>), ["POST /"], "the check sees the probe's POST")
}, 60_000)

// (the mock's flows: each key they press is the terminal's today, typed text, a palette word, or named here with the
// ticket that brings the view it acts in)
const LATER: Readonly<Record<string, string>> = {
  "?": "#374 (the keys overlay)", "/": "#345 (the query bar)", v: "#348 (the State tab's views)", i: "#358 (What-if)",
  d: "#348 (diffs)", E: "#362 (Export)", "*": "#345 (bulk)", s: "#367 (a job's rows)", "3": "#347 (the detail's tabs)", "4": "#347", "5": "#347",
  "6": "#347", "7": "#347", "8": "#347", $: "#366 (the job dialog's count)", "]": "#349 (turns)", "[": "#349 (turns)", space: "#345 (marks)"
}
// (the mocks live beside code/, in this repository only: the Linux container and jdegoes/shem have code/ alone, so
// there the check is skipped, saying why; macOS and CI over this repository run it)
const MOCKS = join(import.meta.dir, "..", "..", "..", "..", "..", "console", "mocks", "tui")
if (!existsSync(MOCKS)) console.log(`# the mock's flows are not here (${MOCKS}): their key check is skipped`)
test.skipIf(!existsSync(MOCKS))("the mock's flows: every key is the terminal's, typed, a palette word, or named with its ticket", () => {
  const here = MOCKS
  const require = createRequire(join(here, "flow-keys.mjs"))
  ;(globalThis as any).window = globalThis
  ;(globalThis as any).SHEM_FIXTURE = require(join(here, "..", "fixture.js"))
  require(join(here, "engine.js")); require(join(here, "frames.js"))
  const flows = (globalThis as any).ShemTui.flows as ReadonlyArray<{ readonly id: string; readonly steps: ReadonlyArray<readonly [string, string]> }>
  const bound = new Set<string>([...(Object.values(consoleKeys) as ReadonlyArray<ReadonlyArray<Row<unknown>>>).flat().filter((r) => r.host !== "web").map((r) => r.key), "esc"])
  const unknown: Array<string> = []
  let pressed = 0
  for (const fl of flows) for (const [, keys] of fl.steps) for (const raw of String(keys ?? "").split(/\s+/).filter(Boolean)) {
    const tok = raw.replace(/^\d+×/, "")
    pressed++
    // (a token of more than one character the terminal has no key for is text typed into a field: a palette word, a
    // query, the agent's question, a typed confirmation)
    if (bound.has(tok) || tok in LATER || tok.length > 1) continue
    unknown.push(`${fl.id}: ${tok}`)
  }
  assert.ok(pressed > 100, `the flows press ${pressed} keys`)
  assert.deepStrictEqual(unknown, [], "a key in a flow that the terminal neither binds nor names")
})
test.todo("the mock's flows replayed step by step over the sample shop, each step's frame asserted: #380, with the screens they walk")
