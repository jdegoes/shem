// Ticket 275, system (on Bun, OpenTUI's native test renderer): live data on the terminal, over ticket 330's harness
// (`test/harness/`, the core's LiveView Logic in a bare terminal view) and a gated `shem dev`, through the terminal's
// own client Layer: a write made from the CLI during the walk reaches the open view (its detail's turn), which says
// it follows the stream, and R reads the counts again by hand after a create made elsewhere; the same walk as the web's (test/system/web/core-live-data.walk.ts).
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import * as OpenTuiTest from "@effect/ui-opentui/testing/OpenTuiTest"
import { Effect, type Scope } from "effect"
import { copy } from "../../../src/core/copy.ts"
import { clientLayer } from "../../../src/tui/main.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { HarnessTui } from "../../harness/tui.ts"

const mount = (props: unknown) => OpenTuiTest.mount(HarnessTui as any, props as any, { width: 120, height: 40 }) as Effect.Effect<OpenTuiTest.MountedApp<any, any, any>, never, Scope.Scope>
let dev: Dev
beforeAll(async () => { dev = await startDev({ gated: true }) }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

test("a write made from the CLI during the walk reaches the open view", async () => {
  const key = (JSON.parse(dev.shem(["actors", "counter", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
  const turn = (JSON.parse(dev.shem(["inspect", "counter", key, "--json"])) as { turn: number }).turn
  await Effect.runPromise(Effect.gen(function*() {
    const app = yield* mount({ open: "LiveView", params: { type: "counter", key } })
    const until = (ok: (frame: string) => boolean, what: string) => Effect.gen(function*() {
      for (let i = 0; i < 600; i++) {
        yield* app.settle
        const frame = yield* app.render
        if (ok(frame)) return frame
        yield* Effect.sleep("50 millis")
      }
      return assert.fail(`never ${what}:\n${yield* app.render}`)
    })
    // (the bare view prints its screen a field a line: `indicator: "live"`, `turn: 2`, `counts: {"counter":3,...}`)
    const turnIs = (n: number) => (f: string) => new RegExp(`^\\s*turn: ${n}\\s*$`, "m").test(f)
    yield* until(turnIs(turn), "the detail read")
    yield* until((f) => f.includes(`indicator: ${JSON.stringify(copy.liveData.streaming)}`), "following the stream")
    const counters = Number(/"counter":(\d+)/.exec(yield* until((f) => /^\s*counts: \{/m.test(f), "the counts"))![1])
    yield* Effect.promise(() => dev.shemAsync(["call", "counter", key, "add", "by:=5"]))
    yield* until(turnIs(turn + 1), "the detail at the CLI's turn")
    // #404: a create made elsewhere puts no `init` on the stream (decision 949), so R reads again by hand; drop the
    // press when 404 lands, and the todo below becomes this walk's check
    yield* Effect.promise(() => dev.shemAsync(["create", "counter", "start:=7"]))
    yield* app.pressKey("R")
    yield* until((f) => f.includes(`"counter":${counters + 1}`), "the counts with the CLI's new counter")
    assert.ok(!(yield* app.render).includes(dev.token!))
  }).pipe(Effect.provide(clientLayer({ url: dev.url, types: ["counter", "cart"], headers: dev.headers })), Effect.scoped))
}, 90_000)

test.todo("#404: a create made from the CLI reaches the open view's counts with no R")
