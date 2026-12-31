// Ticket 202, under `npm run properties` (the "golem actor detail" tier, test/tiers.mjs): the actor detail (C12) on a
// real Golem server. The server is a throwaway one of code/shem-golem's harness (scripts/golem-server.mjs --deploy,
// through test/golem/vitest.mjs), with shem-golem's app deployed; its router is at `$SHEM_GOLEM_HTTP/shem`. A counter
// is made through the router (one `next`, a new agent), and its detail opened through the real Shem client:
//
// - the ask comes first, and no request for that agent reaches the router until the person opens it (an inspect of a
//   Golem agent is not a read only: Golem applies a queued update first, decision 514, which shem-golem's own suite
//   proves; this tier shows the console holds it back on a real server, not only on the stub's table);
// - once opened, the header is what the router's own inspect of that agent answers: its turn, its mode, readable.
//
// The integration tier plays the same ask on #331's capability stub (test/integration/actor-detail.test.ts), which
// stands in for the console's handling of the answer's shape only.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import * as ShemClient from "../../src/core/client.ts"
import { copy } from "../../src/core/copy.ts"
import { coreLayer } from "../../src/core/services.ts"
import * as Settings from "../../src/core/settings.ts"
import { WebActorDetail } from "../../src/web/views.ts"
import { overIo } from "../fixture/settled.ts"

const http = process.env.SHEM_GOLEM_HTTP
if (http === undefined) throw new Error("SHEM_GOLEM_HTTP is not set: the golem tier runs only under code/shem-golem's harness (test/golem/vitest.mjs)")
const base = `${http.replace(/\/+$/, "")}/shem`
/** The router's inspection token (code/shem-golem/src/main.ts). */
const headers = { authorization: "Bearer shem-inspect-test" }
const types = ["counter"]
const key = `arg:${JSON.stringify({ start: 202_000 + (Date.now() % 1000) })}`
const path = `/shem/counter/${encodeURIComponent(key)}`

type Root = { readonly all: (l: Locator.Locator) => ReadonlyArray<any> }
const text = (root: Root, attr: string, value: string) => { const [n] = root.all(Locator.attr(attr, value)); return n === undefined ? undefined : Locator.textOf(n) }
const until = <A>(look: () => A, ok: (a: A) => boolean, what: string) => Effect.gen(function*() {
  for (const end = Date.now() + 120_000; ;) {
    const r = look()
    if (ok(r)) return r
    if (Date.now() > end) return yield* Effect.die(new Error(`never ${what}: ${JSON.stringify(r).slice(0, 2000)}`))
    yield* Effect.sleep("100 millis")
  }
})

describe("the actor detail on a Golem server", () => {
  const seen: Array<string> = []
  const fetchSeen = ((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    seen.push(u.pathname + u.search)
    return globalThis.fetch(input, init)
  }) as typeof globalThis.fetch

  it.live("asks first and sends no inspect until opened; then the header is the router's inspect", () =>
    Effect.gen(function*() {
      const made = yield* Effect.promise(() => fetch(`${base}/counter/${encodeURIComponent(key)}/next`, { method: "POST", signal: AbortSignal.timeout(120_000) }))
      assert.strictEqual(made.status, 200, yield* Effect.promise(() => made.text()))
      const play = yield* overIo(HtmlPlay.make(WebActorDetail, { type: "counter", key, active: true, rows: 40, width: 180, opensAtTrouble: true, provider: "golem", url: base }), { ms: 120_000 })
      const root = play.root as Root
      assert.lengthOf(root.all(Locator.attr("role", "dialog")), 1, "the ask")
      assert.include(Locator.textOf(root.all(Locator.attr("role", "dialog"))[0]), copy.actor.ask.head)
      assert.deepStrictEqual(seen.filter((p) => p.startsWith(path)), [], "no request for the agent before it is opened")
      yield* (play as unknown as { press: (k: string) => Effect.Effect<void> }).press("Enter")
      const turn = yield* until(() => text(root, "data-fact", "turn"), (t) => t !== undefined, "the header after Open")
      const inspected = yield* Effect.promise(async () =>
        await (await fetch(`${base}/counter/${encodeURIComponent(key)}`, { headers, signal: AbortSignal.timeout(120_000) })).json() as { turn: number; readable: boolean; mode: { name: string } | null })
      assert.include(turn!, inspected.turn === 0 ? copy.actor.noTurn : copy.detail.turn(inspected.turn))
      assert.include(text(root, "data-fact", "mode")!, inspected.mode === null ? copy.detail.noMode : inspected.mode.name)
      assert.isTrue(inspected.readable)
      assert.isAtLeast(seen.filter((p) => p === path).length, 1, "the inspect, once opened")
    }).pipe(Effect.provide(Layer.suspend(() => coreLayer.pipe(
      Layer.provideMerge(ShemClient.httpTracked({ connection: { url: base, types, name: "golem" }, base, headers, fetch: fetchSeen })),
      // (the header's pinned notes, ticket 197: this host holds its one connection and reads no files)
      Layer.provideMerge(Settings.direct({ name: "golem", url: base, headers, types })),
      Layer.provideMerge(AtomRegistry.layer),
      Layer.provideMerge(TestHost.layer())))), Effect.scoped), 600_000)
})
