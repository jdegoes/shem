// Ticket 190, system (on Bun, OpenTUI's native test renderer): deep links on the terminal, over ticket 330's harness
// (`test/harness/`, the core's Console Logic in a bare terminal view) and a gated `shem dev`. Each link lands on the
// view state and the connection it names, the same as on the web (test/system/web/core-routes.walk.ts, which opens
// the same links); a link naming no connection here opens nothing of it.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import * as OpenTuiTest from "@effect/ui-opentui/testing/OpenTuiTest"
import { Effect, type Scope } from "effect"
import { fit } from "../../../src/core/layout.ts"
import { clientLayer } from "../../../src/tui/main.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { fieldLines } from "../../harness/logics.ts"
import { HarnessTui } from "../../harness/tui.ts"
import { LINKS } from "../core-routes.ts"

const mount = (props: unknown) => OpenTuiTest.mount(HarnessTui as any, props as any, { width: 120, height: 40 }) as Effect.Effect<OpenTuiTest.MountedApp<any, any, any>, never, Scope.Scope>
let dev: Dev
beforeAll(async () => { dev = await startDev({ gated: true }) }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

for (const link of LINKS)
  test(`the link ${link.name} lands on its view state and connection`, async () => {
    await Effect.runPromise(Effect.gen(function*() {
      const app = yield* mount({ open: "Console", params: { path: link.link, names: link.names } })
      let frame = ""
      for (let i = 0; i < 100 && !frame.includes("[Console]"); i++) { yield* app.settle; frame = yield* app.render; if (!frame.includes("[Console]")) yield* Effect.sleep("25 millis") }
      // (the model's fields, as the bare view prints them, a line each)
      for (const line of fieldLines(link.expect)) assert.ok(frame.includes(fit(line, 120).trimEnd()), `${link.name}: ${line}\n${frame}`)
    }).pipe(Effect.provide(clientLayer({ url: dev.url, types: ["counter", "cart"], headers: dev.headers })), Effect.scoped))
  }, 60_000)
