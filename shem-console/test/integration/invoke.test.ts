// Ticket 461, integration: Invoke on an existing actor over a module served in memory (`shem serve --memory`, as the
// web backend hosts one, src/web/hosted.ts), through the web backend and the real Shem client. The capability map's
// probe sees the method list (`GET /<actor>?methods`, ticket 459) on; the client's list is the route's, decoded; and
// on the web the form made from it sends the call, whose answer Shem's own inspect agrees with, checked against the
// result schema. Behind the capability stub, a Shem that answers `?methods` with its listing (as one before ticket
// 459 does) keeps decision 967's note on `c`, and Invoke stays closed: what decides is the answer, not the provider.
// Cloudflare local is test/integration/invoke-cloudflare.test.ts, its own suite with its own server.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { probe, stateOf } from "../../src/core/capabilities.ts"
import * as ShemClient from "../../src/core/client.ts"
import { type ConsoleModel, Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import type { ConnectionInfo } from "../../src/core/domain.ts"
import { coreLayer } from "../../src/core/services.ts"
import { host, type Hosted } from "../../src/web/hosted.ts"
import { type Running, start } from "../../src/web/server.ts"
import { settingsLayerAt } from "../../src/web/settings-client.ts"
import { WebConsole } from "../../src/web/views.ts"
import { startStub, type Stub, tableOf } from "../fixture/capability-stub.ts"
import { overIo, settledIo } from "../fixture/settled.ts"
import { APP } from "../fixture/shem-dev.ts"

let memory: Hosted, web: Running, stub: Stub, stubWeb: Running, key: string
beforeAll(async () => {
  memory = await host({ name: "memory", app: APP }, [])
  const made = await fetch(`${memory.held.url}/counter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start: 7 }) })
  key = (await made.json() as { key: string }).key
  web = await start({ url: memory.held.url, types: memory.held.types, headers: {}, port: 0, provider: "memory" })
  // (a Shem from before ticket 459: `?methods` is a query it does not read, so it answers its listing)
  const base = tableOf("shem-sqlite")
  const listing = await (await fetch(`${memory.held.url}/counter?limit=50`)).json()
  stub = await startStub({ ...base, id: "invoke-before-methods", routes: [
    { name: "methods-unserved", method: "GET", match: "^/[^/?]+\\?methods$", answer: { status: 200, body: listing as never } },
    ...base.routes
  ] }, memory.held.url, {})
  stubWeb = await start({ url: stub.url, types: memory.held.types, headers: {}, port: 0, name: "older" })
}, 180_000)
afterAll(async () => {
  await Promise.all([web?.close(), stubWeb?.close()])
  await stub?.close()
  await memory?.stop()
}, 60_000)

/** A browser's session on `w`: its cookie, and the connections the page is told of. */
const session = async (w: Running) => {
  const first = await fetch(w.url, { redirect: "manual" })
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!
  const listed = await (await fetch(`${w.origin}/console/connections`, { headers: { cookie } })).json() as ReadonlyArray<ConnectionInfo>
  return { cookie, listed }
}
/** The page's client through the backend, and the core's Commands and Queries over it. */
const through = (w: Running) => Layer.unwrap(Effect.promise(async () => {
  const { cookie, listed } = await session(w)
  const connection = listed[0]!
  return coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection, base: `${w.origin}/connections/${encodeURIComponent(connection.name)}/shem`, headers: { cookie } })),
    Layer.provideMerge(settingsLayerAt({ base: w.origin, headers: { cookie } })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer()))
}))
const connectionOf = (w: Running) => Effect.promise(() => session(w)).pipe(Effect.map((s) => s.listed[0]!))
const stateOfCounter = () => Effect.promise(async () => (await (await fetch(`${memory.held.url}/counter/${encodeURIComponent(key)}`)).json() as { state: unknown }).state)

describe("Invoke over a module in memory (#461)", () => {
  it.live("the probe sees the method list; the client's list is the route's, in its definition's order", () =>
    Effect.gen(function*() {
      const r = yield* probe({ url: memory.held.url, headers: {}, types: memory.held.types })
      assert.isTrue(r._tag === "Probed" && stateOf(r.map, "methods") === "on", JSON.stringify(r))
      const list = yield* ShemClient.make({ connection: { url: memory.held.url, types: memory.held.types }, base: memory.held.url }).methods("counter")
      const served = yield* Effect.promise(async () => (await fetch(`${memory.held.url}/counter?methods`)).json())
      assert.deepStrictEqual(list, served as never, "decoded as served")
      assert.deepStrictEqual(list.methods.map((m) => m.name), ["add"])
      const cart = yield* ShemClient.make({ connection: { url: memory.held.url, types: memory.held.types }, base: memory.held.url }).methods("cart")
      assert.deepStrictEqual(cart.methods.map((m) => m.name), ["put"])
    }))

  it.live("on the web: c on the actor opens its form (one method), and the call it sends answers as Shem keeps it", () =>
    Effect.gen(function*() {
      const connection = yield* connectionOf(web)
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "counter", key })], connection, width: 180, height: 40 }))
      yield* play.expect(Locator.text(/turn/)).toExist()
      const before = (yield* stateOfCounter()) as number
      yield* play.press("c")
      yield* settledIo()
      yield* play.expect(Locator.attr("data-key", ".by")).toExist()
      yield* play.fire(Locator.attr("data-key", ".by"), "input", { value: "5" })
      yield* play.click(Locator.attr("data-part", "review"))
      yield* play.expect(Locator.attr("data-part", "command")).toHaveText(new RegExp(`^shem call counter .+ add '\\{"by":5\\}'`))
      yield* play.click(Locator.attr("data-part", "run"))
      yield* settledIo()
      yield* play.expect(Locator.attr("data-part", "check")).toHaveText(copy.invoke.check.result)
      const after = yield* stateOfCounter()
      assert.strictEqual(after, before + 5, "Shem's own inspect agrees")
      assert.include(play.root.all(Locator.attr("data-part", "answers")).map((n: any) => Locator.textOf(n)).join(""), copy.dialogFrame.done(String(before + 5)))
    }).pipe(Effect.provide(through(web)), Effect.scoped))

  it.live("a Shem that answers ?methods with its listing: the probe says absent, and c keeps decision 967's note", () =>
    Effect.gen(function*() {
      const r = yield* probe({ url: stub.url, headers: {}, types: memory.held.types })
      assert.isTrue(r._tag === "Probed" && stateOf(r.map, "methods") === "absent", JSON.stringify(r))
      const connection = yield* connectionOf(stubWeb)
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "counter", key })], connection, width: 180, height: 40 }))
      yield* play.expect(Locator.text(/turn/)).toExist()
      yield* play.press("c")
      yield* settledIo()
      yield* play.expect(Locator.text(copy.writes.noMethodsOn(1))).toExist()
      assert.isNull((play.root.model() as ConsoleModel).invoke ?? null, "Invoke stays closed")
      assert.isTrue(stub.requests.some((q) => q.method === "GET" && q.path.endsWith("?methods")), "it asked")
    }).pipe(Effect.provide(through(stubWeb)), Effect.scoped))
})
