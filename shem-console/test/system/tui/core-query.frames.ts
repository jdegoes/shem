// Ticket 199, system (on Bun, OpenTUI's native test renderer): the query language on the terminal, over ticket 330's
// harness (`test/harness/`, the core's QueryBar Logic in a bare terminal view with its field) and a gated `shem dev`,
// keyboard only: the same walk as the web's (test/system/core-query.ts): a query typed, completed with Tab, broken
// (the error's caret under its token) and fixed, and the note that it ran over one page only.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import * as OpenTuiTest from "@effect/ui-opentui/testing/OpenTuiTest"
import { Effect, type Scope } from "effect"
import { copy } from "../../../src/core/copy.ts"
import { clientLayer } from "../../../src/tui/main.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { HarnessTui } from "../../harness/tui.ts"
import { type BarFacts, QUERY_WALK } from "../core-query.ts"

const mount = (props: unknown) => OpenTuiTest.mount(HarnessTui as any, props as any, { width: 120, height: 40 }) as Effect.Effect<OpenTuiTest.MountedApp<any, any, any>, never, Scope.Scope>
let dev: Dev
beforeAll(async () => { dev = await startDev({ gated: true }) }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

/** The screen's fields, as the bare view prints them (a line each, `field: <json>`), read back from the frame. */
const screenOf = (frame: string): Partial<Record<keyof BarFacts, unknown>> => {
  const out: Record<string, unknown> = {}
  for (const line of frame.split("\n")) {
    const m = /^\s*(text|error|completion|count|where|gold|unserved|rows|placeholder): (.*?)\s*$/.exec(line)
    if (m !== null && !(m[1]! in out)) { try { out[m[1]!] = JSON.parse(m[2]!) } catch { out[m[1]!] = m[2] } }
  }
  return out
}

test("types, completes and fixes a query; the error points at its token; the one-page note is shown", async () => {
  await Effect.runPromise(Effect.gen(function*() {
    const app = yield* mount({ open: "QueryBar", params: { types: "counter,cart", limit: String(QUERY_WALK.limit) } })
    const until = (ok: (s: BarFacts) => boolean, what: string) => Effect.gen(function*() {
      for (let i = 0; i < 400; i++) {
        yield* app.settle
        const s = screenOf(yield* app.render) as unknown as BarFacts
        try { if (ok(s)) return s } catch { /* not yet */ }
        yield* Effect.sleep("25 millis")
      }
      return assert.fail(`never ${what}:\n${yield* app.render}`)
    })
    yield* until((s) => s.where === copy.query.pageOnly(QUERY_WALK.limit), "the one-page note")
    for (const step of QUERY_WALK.steps) {
      if (step.type !== undefined) yield* app.typeText(step.type)
      if (step.press === "tab") yield* app.pressKey("\t")
      if (step.press === "backspace") yield* app.pressKey("\b")
      const s = yield* until((s) => s.text === step.text, `the text ${JSON.stringify(step.text)}`)
      step.check(s)
    }
    assert.ok(!(yield* app.render).includes(dev.token!))
  }).pipe(Effect.provide(clientLayer({ url: dev.url, types: ["counter", "cart"], headers: dev.headers })), Effect.scoped))
}, 60_000)
