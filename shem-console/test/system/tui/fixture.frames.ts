// Ticket 331, system (on Bun, OpenTUI's native test renderer): the terminal console opens on each form of the
// fixture through its own client Layer, keyboard only: the open variant, the gated one (the process holds the token),
// and the capability stub playing an older Shem with no events stream, where the list works and the tail names the
// missing route.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import * as OpenTuiTest from "@effect/ui-opentui/testing/OpenTuiTest"
import { Effect } from "effect"
import { Screen } from "../../../src/core/console.ts"
import { clientLayer } from "../../../src/tui/main.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { type Stub, startStub, tableOf } from "../../fixture/capability-stub.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"

let open: Dev, gated: Dev, stub: Stub
beforeAll(async () => {
  ;[open, gated] = await Promise.all([startDev(), startDev({ gated: true })])
  stub = await startStub(tableOf("shem-before-events"), gated.url, gated.headers)
}, 180_000)
afterAll(async () => { await stub?.close(); await open?.stop(); await gated?.stop() }, 30_000)

const walk = (url: string, headers: Readonly<Record<string, string>>, events: RegExp) => Effect.runPromise(Effect.gen(function*() {
  const app = yield* OpenTuiTest.mount(TuiConsole, { start: [Screen.Actors({})], width: 120, height: 30 }, { width: 120, height: 30 })
  const until = function*(test: (f: string) => boolean, what: string) {
    for (let i = 0; i < 300; i++) {
      yield* app.settle
      const frame = yield* app.render
      if (test(frame)) return frame
      yield* Effect.sleep("25 millis")
    }
    return assert.fail(`never ${what}:\n${yield* app.render}`)
  }
  yield* until((f) => f.includes("5 actors"), "the list")
  yield* app.pressKey(":")
  yield* app.typeText("events")
  yield* app.pressEnter
  return yield* until((f) => events.test(f), `the tail (${events})`)
}).pipe(Effect.provide(clientLayer({ url, types: ["counter", "cart"], headers })), Effect.scoped))

test("the open variant", async () => { await walk(open.url, {}, /Waiting for the first event|invoke|end/) }, 60_000)
test("the gated variant, its token held by the process", async () => {
  const frame = await walk(gated.url, gated.headers, /Waiting for the first event|invoke|end/)
  assert.ok(!frame.includes(gated.token!))
}, 60_000)
test("the stub playing an older Shem: the list works, the tail names the missing route", async () => {
  await walk(stub.url, gated.headers, /no route for this path/)
}, 60_000)
