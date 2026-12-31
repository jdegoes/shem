// Ticket 198, `npm run golem` (test/golem/run.mjs; decision 1021: expected to fail until tickets 106 and 109): Overview
// on a real Golem server past 10 000 agents. The server is a throwaway one of code/shem-golem's harness (scripts/golem-server.mjs --deploy, through
// test/golem/vitest.mjs), with shem-golem's app deployed; its router is at `$SHEM_GOLEM_HTTP/shem`. The test makes
// counters through the router (`POST /counter/<key>/next`, each a new agent) until the component holds more agents
// than one listing reads (FIND_PAGES * FIND_COUNT, 10 000; src/shem-golem.ts), checks the router itself then answers
// `GET /counter` with 501 and `instead`, and opens Overview on it through the real Shem client: the types card says
// the provider's error and its `instead`, no count is a guess, and there is no Restart card (not on loopback, so no
// serve or dev). The integration tier plays the same answer with #331's capability stub (test/integration/overview.test.ts).
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { appendFileSync } from "node:fs"
import * as ShemClient from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import { coreLayer } from "../../src/core/services.ts"
import { direct } from "../../src/core/settings.ts"
import { WebConsole } from "../../src/web/views.ts"
import { overIo, settledIo } from "../fixture/settled.ts"

const http = process.env.SHEM_GOLEM_HTTP
if (http === undefined) throw new Error("SHEM_GOLEM_HTTP is not set: the golem tier runs only under code/shem-golem's harness (test/golem/vitest.mjs)")
const base = `${http.replace(/\/+$/, "")}/shem`
/** The router's inspection token (code/shem-golem/src/main.ts). */
const headers = { authorization: "Bearer shem-inspect-test" }
/** What one listing reads (code/shem-golem/src/shem-golem.ts: FIND_PAGES * FIND_COUNT), and one counter past it. */
const CAP = 10_000, MAKE = CAP + 1, AT_ONCE = 24
const types = ["counter"]

/** A progress line for the harness's hang deadline (its progress file, and `#` on stdout). */
const progress = (what: string) => {
  process.stdout.write(`# ${what}\n`)
  const file = process.env.SHEM_GOLEM_PROGRESS
  if (file !== undefined) try { appendFileSync(file, `${Date.now()} console-golem progress ${what}\n`) } catch { /* (the harness's file gone) */ }
}
const listing = () => fetch(`${base}/counter?limit=1`, { headers, signal: AbortSignal.timeout(600_000) })
  .then(async (r) => ({ status: r.status, body: await r.text() }))
/** Makes counters `from` to `to` - 1 through the router, AT_ONCE at a time, each a new agent. */
const make = async (run: number, from: number, to: number) => {
  let next = from, made = 0
  const one = async (): Promise<void> => {
    for (let i = next++; i < to; i = next++) {
      const key = `arg:${JSON.stringify({ start: run * 100_000 + i })}`
      const r = await fetch(`${base}/counter/${encodeURIComponent(key)}/next`, { method: "POST", signal: AbortSignal.timeout(120_000) })
      if (r.status !== 200) throw new Error(`counter ${key}: ${r.status} ${(await r.text()).slice(0, 200)}`)
      await r.arrayBuffer().catch(() => undefined)
      if (++made % 500 === 0) progress(`made ${from + made} of ${to} counters`)
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, one))
}

type Root = { readonly all: (l: Locator.Locator) => ReadonlyArray<any> }
const cardText = (root: Root, id: string) => { const [n] = root.all(Locator.attr("data-card", id)); return n === undefined ? undefined : Locator.textOf(n) }
const typeCount = (root: Root, type: string) => { const [n] = root.all(Locator.attr("data-type", type)); return n === undefined ? undefined : Locator.textOf(n) }

describe("Overview on a Golem server past 10 000 agents", () => {
  it.live("the router answers 501 with instead, and Overview says it in the types card, with no count guessed", () =>
    Effect.gen(function*() {
      const run = Date.now() % 100_000
      // (below the bound the router lists: the 501 that follows is the bound's)
      const before = yield* Effect.promise(listing)
      assert.strictEqual(before.status, 200, before.body)
      yield* Effect.promise(() => make(run, 0, MAKE))
      progress(`made ${MAKE} counters`)
      const past = yield* Effect.promise(listing)
      assert.strictEqual(past.status, 501, past.body)
      const body = JSON.parse(past.body) as { error: string; unsupported: string; instead: string }
      assert.deepStrictEqual(body, { error: `the component has more agents than a listing reads (${CAP})`, unsupported: "actors", instead: "golem agent list" })
      progress("the router answers 501 past the bound")

      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Overview()], connection: { name: "golem", url: base, types, production: false }, width: 180, height: 50 }), { ms: 600_000 })
      yield* settledIo(600_000)
      const text = cardText(play.root, "types")!
      assert.include(text, body.error)
      assert.include(text, `instead: ${body.instead}`)
      for (const type of types) assert.strictEqual(typeCount(play.root, type), `${type}${copy.none}`)
      // (not on loopback, so no serve or dev: no Restart card)
      assert.isUndefined(cardText(play.root, "restart"))
      progress("Overview says the 501 and its instead")
    }).pipe(Effect.provide(Layer.suspend(() => coreLayer.pipe(
      Layer.provideMerge(ShemClient.httpTracked({ connection: { url: base, types, name: "golem" }, base, headers })),
      // (Connect's settings, ticket 197: this one connection, held here)
      Layer.provideMerge(direct({ url: base, headers, types, name: "golem" })),
      Layer.provideMerge(AtomRegistry.layer),
      Layer.provideMerge(TestHost.layer())))), Effect.scoped), 3_600_000)
})
