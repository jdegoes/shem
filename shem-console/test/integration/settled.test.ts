// Ticket 396, integration: a step's settle and a fetch that outlasts it. Over #331's real fixture, the core's client
// answered late (each fetch held 400 ms first, as a slow runner answers): a bare settle returns with the list's fetch
// in flight and the view still loading, the failure CI's macOS and arm runners showed; `settledIo` waits for the
// answer, and the view shows every actor. Ticket 410: the same through the terminal host's start, a connection from the
// project's `.shem/console.json` over the gated variant (a bearer token from the environment), the first list read late.
// Ticket 416: `overIo`'s play over the same late reads, and its guard. This file makes its other plays directly: it reads
// mid-flight on purpose (test/unit/plays-over-io.test.ts exempts it).
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Effect, Exit, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { Locator, TestHost } from "effect/ui/testing"
import { InspectActor } from "../../src/core/actor-detail.ts"
import { LoadActors } from "../../src/core/actor-list.ts"
import { ActorCounts } from "../../src/core/frame.ts"
import * as Settings from "../../src/core/settings.ts"
import * as ShemClient from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { clientLayer } from "../../src/tui/client.ts"
import { startFrom } from "../../src/tui/main.ts"
import { TuiConsole } from "../../src/tui/views.ts"
import { inFlight, overIo, settledIo } from "../fixture/settled.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { coreLayer } from "../../src/core/services.ts"

let dev: Dev, gated: Dev
beforeAll(async () => { [dev, gated] = await Promise.all([startDev(), startDev({ gated: true })]) }, 90_000)
afterAll(async () => { await Promise.all([dev?.stop(), gated?.stop()]) }, 30_000)

const late = ((input: RequestInfo | URL, init?: RequestInit) =>
  new Promise((go) => setTimeout(go, 400)).then(() => globalThis.fetch(input, init))) as typeof globalThis.fetch
const layer = () =>
  coreLayer.pipe(
    Layer.provideMerge(Settings.direct({ name: "local", url: dev.url, headers: dev.headers, types: ["counter", "cart"] })),
    Layer.provideMerge(ShemClient.httpTracked({ connection: { url: dev.url, types: ["counter", "cart"] }, base: dev.url, headers: dev.headers, fetch: late })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )

describe("a play over real I/O through overIo (#416)", () => {
  it.live("its first read waits for the late answer, and so does each step's", () =>
    Effect.gen(function*() {
      const host = yield* TestHost.TestHost
      const play = yield* overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 120, height: 30 }))
      yield* play.expect(Locator.text(/5 actors/)).toExist()
      // (R reloads the list: a late read again, which the step waits for)
      yield* play.pressKey("r", { shift: true })
      assert.deepStrictEqual(host.pending(), [], "the step waited for the reload's answer")
      yield* play.expect(Locator.text(/5 actors/)).toExist()
    }).pipe(Effect.provide(layer()), Effect.scoped))

  it.live("a read while a fetch is in flight dies naming it; the loading frame is still read, through inFlight", () =>
    Effect.gen(function*() {
      const play = yield* overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 120, height: 30 }), { first: "in-flight" })
      yield* inFlight(play).expect(Locator.text(/Loading actors/)).toExist()
      const read = yield* Effect.exit(play.expect(Locator.text(/Loading actors/)).toExist())
      assert.isTrue(Exit.isFailure(read), "the guarded read failed")
      if (Exit.isFailure(read)) assert.include(Cause.pretty(read.cause), "a read before its I/O settled")
      yield* settledIo()
      yield* play.expect(Locator.text(/5 actors/)).toExist()
    }).pipe(Effect.provide(layer()), Effect.scoped))
})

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
