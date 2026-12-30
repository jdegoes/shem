// Ticket 330, system (on Bun, OpenTUI's native test renderer): the harness app's terminal view over a gated
// `shem dev`, through the terminal's own client Layer, keyboard only: a core Logic opened by name from the picker,
// driven by its core key table, closed, and another opened by name from the parameters.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import * as OpenTuiTest from "@effect/ui-opentui/testing/OpenTuiTest"
import { Effect, type Scope } from "effect"
import { clientLayer } from "../../../src/tui/main.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { HarnessTui } from "../../harness/tui.ts"

/** (the harness's views are typed loosely, over any Logic: their Requirements are the client Layer's) */
const mount = (props: unknown) => OpenTuiTest.mount(HarnessTui as any, props as any, { width: 120, height: 40 }) as Effect.Effect<OpenTuiTest.MountedApp<any, any, any>, never, Scope.Scope>
let dev: Dev
beforeAll(async () => { dev = await startDev({ gated: true }) }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

const until = (app: OpenTuiTest.MountedApp<any, any, any>, test: (f: string) => boolean, what: string) => Effect.gen(function*() {
  for (let i = 0; i < 200; i++) {
    yield* app.settle
    const frame = yield* app.render
    if (test(frame)) return frame
    yield* Effect.sleep("25 millis")
  }
  return assert.fail(`never ${what}:\n${yield* app.render}`)
})

test("the picker opens ActorList by name, j drives it, Escape closes it, and EventTail opens", async () => {
  await Effect.runPromise(Effect.gen(function*() {
    const app = yield* mount({ open: null, params: {} })
    yield* until(app, (f) => f.includes("▸ ActorList"), "the picker")
    yield* app.pressEnter
    const list = yield* until(app, (f) => f.includes("[ActorList]") && f.includes("loaded: true"), "ActorList's bare screen")
    assert.match(list, /cursor: \{"type"/)
    yield* app.pressKey("j")
    yield* app.pressEscape
    yield* until(app, (f) => f.includes("▸ ActorList"), "the picker again")
    yield* app.pressKey("j")
    yield* app.pressKey("j")
    yield* until(app, (f) => f.includes("▸ EventTail"), "the cursor on EventTail")
    yield* app.pressEnter
    yield* until(app, (f) => f.includes("[EventTail]"), "EventTail's bare screen")
    yield* app.pressKey("p")
    yield* until(app, (f) => f.includes("paused: true"), "p paused the tail")
  }).pipe(Effect.provide(clientLayer({ url: dev.url, types: ["counter", "cart"], headers: dev.headers })), Effect.scoped))
}, 60_000)

test("a Logic named in the parameters opens at once", async () => {
  const key = (JSON.parse(dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
  await Effect.runPromise(Effect.gen(function*() {
    const app = yield* mount({ open: "ActorDetail", params: { type: "cart", key } })
    const frame = yield* until(app, (f) => f.includes("[ActorDetail]") && f.includes("Success"), "ActorDetail's query")
    assert.ok(!frame.includes(dev.token!))
  }).pipe(Effect.provide(clientLayer({ url: dev.url, types: ["counter", "cart"], headers: dev.headers })), Effect.scoped))
}, 60_000)
