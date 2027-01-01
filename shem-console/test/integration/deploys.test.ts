// Ticket 225, integration: Deploys through the real Shem client and the web backend, against #331's throwaway
// `shem dev` SQLite app with the sample shop (test/fixture/shem-dev.ts). The screen's "no deployments" matches
// SQLite's own answer (`shem deployments sqlite` refuses it as having none), rollback is not offered, and the screen
// sends no request for deployments (Shem serves no route for them, decision 1141). Lands with #429: a Cloudflare
// connection whose Worker has two deployments, listed newest first with the rollback note.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { execFile } from "node:child_process"
import { join } from "node:path"
import { AtomRegistry } from "effect/reactivity"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import * as ShemClient from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import type { ConnectionInfo } from "../../src/core/domain.ts"
import { coreLayer } from "../../src/core/services.ts"
import { type Running, start } from "../../src/web/server.ts"
import { settingsLayerAt } from "../../src/web/settings-client.ts"
import { WebConsole } from "../../src/web/views.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { overIo, settledIo } from "../fixture/settled.ts"

let shop: Dev, web: Running
beforeAll(async () => {
  shop = await startDev({ seed: "shop" })
  // (shem dev runs on SQLite, its provider as the connection names it)
  web = await start({ url: shop.url, types: shop.types, headers: shop.headers, port: 0, provider: "sqlite" })
}, 180_000)
afterAll(async () => {
  await web?.close()
  await shop?.stop()
}, 60_000)

/** What the page asks of the backend, by method and path, while the test runs. */
const asked: Array<string> = []
const recording = ((input: RequestInfo | URL, init?: RequestInit) => {
  asked.push(`${init?.method ?? "GET"} ${new URL(String(input instanceof Request ? input.url : input)).pathname}`)
  return fetch(input, init)
}) as typeof fetch

const session = async () => {
  const first = await fetch(web.url, { redirect: "manual" })
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!
  const listed = await (await fetch(`${web.origin}/console/connections`, { headers: { cookie } })).json() as ReadonlyArray<ConnectionInfo>
  return { cookie, connection: listed[0]! }
}
const through = Layer.unwrap(Effect.promise(async () => {
  const { cookie, connection } = await session()
  return coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection, base: `${web.origin}/connections/${encodeURIComponent(connection.name)}/shem`, headers: { cookie }, fetch: recording })),
    Layer.provideMerge(settingsLayerAt({ base: web.origin, headers: { cookie } })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer()))
}))
const connectionOf = () => Effect.promise(session).pipe(Effect.map((s) => s.connection))

/** SQLite's own answer: `shem deployments sqlite` (the installed shem's), which refuses it as having none to list. */
const SHEM_BIN = join(import.meta.dirname, "..", "..", "node_modules", "shem", "bin", "shem.mjs")
const sqliteSays = () => Effect.promise(() => new Promise<{ readonly code: number; readonly out: string }>((done) =>
  execFile(process.execPath, [SHEM_BIN, "deployments", "sqlite", "--json"], { cwd: shop.dir, encoding: "utf8" }, (e, out, err) =>
    done({ code: e === null ? 0 : typeof e.code === "number" ? e.code : -1, out: `${out}${err}` }))))

describe("Deploys over shem dev (SQLite) and the web backend", () => {
  it.live("no deployments, as SQLite has none; rollback is not offered; no request asks for deployments", () =>
    Effect.gen(function*() {
      const connection = yield* connectionOf()
      assert.strictEqual(connection.provider, "sqlite")
      const said = yield* sqliteSays()
      assert.strictEqual(said.code, 2, `shem deployments sqlite lists none: it refuses (${said.out})`)
      assert.match(said.out, /has no deployments to list/)
      asked.length = 0
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Deploys({})], connection, width: 180, height: 50 }))
      yield* settledIo()
      // (the drawn state, read before asserting on it)
      const region = play.root.all(Locator.attr("aria-label", copy.deploys.title)).map((n: any) => Locator.textOf(n)).join("\n")
      assert.include(region, copy.deploys.none("SQLite"))
      assert.include(region, "Not on SQLite.")
      yield* play.expect(HtmlLocator.role("grid", { name: copy.deploys.title })).toBeAbsent()
      yield* play.expect(HtmlLocator.role("button", { name: /roll ?back/i })).toBeAbsent()
      assert.deepStrictEqual(asked.filter((a) => /deploy/i.test(a)), [], "nothing asks for deployments")
      assert.deepStrictEqual(asked.filter((a) => !a.startsWith("GET ")), [], "and nothing but GETs")
    }).pipe(Effect.provide(through), Effect.scoped), 120_000)
})
