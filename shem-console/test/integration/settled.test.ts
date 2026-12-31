// Ticket 396, integration: a step's settle and a fetch that outlasts it. Over #331's real fixture, the core's client
// answered late (each fetch held 400 ms first, as a slow runner answers): a bare settle returns with the list's fetch
// in flight and the view still loading, the failure CI's macOS and arm runners showed; `settledIo` waits for the
// answer, and the view shows every actor. Ticket 410: the same through the terminal host's start, a connection from the
// project's `.shem/console.json` over the gated variant (a bearer token from the environment), the first list read late.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { Locator, TestHost } from "effect/ui/testing"
import { InspectActor } from "../../src/core/actor-detail.ts"
import { LoadActors } from "../../src/core/actor-list.ts"
import { ActorCounts } from "../../src/core/frame.ts"
import * as ShemClient from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { clientLayer } from "../../src/tui/client.ts"
import { startFrom } from "../../src/tui/main.ts"
import { TuiConsole } from "../../src/tui/views.ts"
import { settledIo } from "../fixture/settled.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { coreLayer } from "../../src/core/services.ts"

let dev: Dev, gated: Dev
beforeAll(async () => { [dev, gated] = await Promise.all([startDev(), startDev({ gated: true })]) }, 90_000)
afterAll(async () => { await Promise.all([dev?.stop(), gated?.stop()]) }, 30_000)

const late = ((input: RequestInfo | URL, init?: RequestInit) =>
  new Promise((go) => setTimeout(go, 400)).then(() => globalThis.fetch(input, init))) as typeof globalThis.fetch
const layer = () =>
  coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection: { url: dev.url, types: ["counter", "cart"] }, base: dev.url, headers: dev.headers, fetch: late })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )

describe("a fetch that outlasts settle's grace", () => {
  it.live("a bare settle returns with it in flight; settledIo waits for its answer", () =>
    Effect.gen(function*() {
      const host = yield* TestHost.TestHost
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 120, height: 30 })
      yield* TestHost.settle
      assert.isAbove(host.pending().length, 0, "the late fetch is still in flight after a bare settle")
      assert.match(play.root.text(), /Loading actors/)
      yield* settledIo()
      assert.deepStrictEqual(host.pending(), [])
      yield* play.expect(Locator.text(/5 actors/)).toExist()
    }).pipe(Effect.provide(layer()), Effect.scoped))

  it.live("through the host's start, a connection from the project's file: settledIo waits for the first list read (#410)", () => {
    const home = mkdtempSync(join(tmpdir(), "shem-console-settled-"))
    mkdirSync(join(home, ".shem"), { recursive: true })
    writeFileSync(join(home, ".shem", "console.json"), JSON.stringify({ connections: [{ name: "prod", url: gated.url, types: gated.types, tokenEnv: "SHEM_TOKEN" }] }))
    const { start } = startFrom(["--connection", "prod"], { SHEM_CONSOLE_HOME: join(home, "user"), SHEM_TOKEN: gated.token! }, home)
    if (start._tag !== "Open") throw new Error(`the project's connection did not open: ${start._tag}`)
    return Effect.gen(function*() {
      const host = yield* TestHost.TestHost
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: start.landing.start, connection: start.landing.connection, width: 140, height: 40 })
      yield* TestHost.settle
      assert.isAbove(host.pending().length, 0, "the first list read is still in flight after a bare settle")
      assert.match(play.root.text(), /Loading actors/)
      yield* settledIo()
      assert.deepStrictEqual(host.pending(), [])
      yield* play.expect(Locator.text(/5 actors/)).toExist()
    }).pipe(
      Effect.provide(clientLayer({ ...start.opened, fetch: late }).pipe(Layer.provideMerge(TestHost.layer()))),
      Effect.scoped,
      Effect.ensuring(Effect.sync(() => rmSync(home, { recursive: true, force: true })))
    )
  })
})
