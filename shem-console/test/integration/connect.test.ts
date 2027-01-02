// Ticket 197, integration: Connect against real servers. A read-only token's role (`web-288`) on #331's gated
// variant, behind a router that verifies writes with another token (as `Http.verified` does, played by the stub);
// the "old Shem" error (`web-216`) against #331's capability stub playing an older Shem; and, through the web
// backend (`shem console --web`'s server), a module loaded in memory as a connection (C1), a URL saved in the user's
// file with its token's variable and never its token, and the map of each, marked "probed" (degraded until #253).
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { probe, ProbeResult, roleOf, stateOf } from "../../src/core/capabilities.ts"
import { connectInit, specOf, blankForm } from "../../src/core/connect.ts"
import { connectScreen } from "../../src/core/connect-screen.ts"
import { copy } from "../../src/core/copy.ts"
import { Listing } from "../../src/core/project.ts"
import { type Running, start } from "../../src/web/server.ts"
import { startStub, type Stub, type Table, tableOf } from "../fixture/capability-stub.ts"
import { APP, type Dev, startDev } from "../fixture/shem-dev.ts"

let gated: Dev, open: Dev, reader: Stub, older: Stub, web: Running, home: string
const TOKEN_ENV = "SHEM_CONSOLE_CONNECT_TEST_TOKEN"

/** #331's SQLite table, its writes behind a verifier that refuses the reader's token (401), as a router behind
 *  `Http.verified` of the operator's token answers; and `GET /?calls`, which this Shem serves, forwarded. */
const readerTable = (): Table => {
  const t = tableOf("shem-sqlite")
  return {
    ...t, id: "shem-sqlite-reader",
    routes: [
      { name: "calls", method: "GET", match: "^/\\?calls(&.*)?$", answer: "forward" },
      ...t.routes.filter((r) => r.method === "GET"),
      { name: "writes", method: "POST", match: "^/.*$", answer: { status: 401, body: { error: "the bearer token is refused" } } }
    ]
  }
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "shem-console-connect-"))
  ;[gated, open] = await Promise.all([startDev({ gated: true }), startDev()])
  ;[reader, older] = await Promise.all([startStub(readerTable(), gated.url), startStub(tableOf("shem-before-events"), open.url)])
  web = await start({
    url: open.url, types: open.types, headers: {}, port: 0, name: "local",
    settings: { env: { SHEM_CONSOLE_HOME: home, [TOKEN_ENV]: gated.token! }, cwd: home }
  })
}, 180_000)
afterAll(async () => {
  await Promise.all([web?.close(), reader?.close(), older?.close(), gated?.stop(), open?.stop()])
  if (home !== undefined) rmSync(home, { recursive: true, force: true })
}, 60_000)

const run = <A>(e: Effect.Effect<A>) => Effect.runPromise(e)
const pane = (name: string, result: ProbeResult) => {
  const listing = Schema.decodeUnknownSync(Listing)({
    connections: [{ name, kind: "url", url: "https://x.example", module: null, types: [], production: false, writes: true, colour: "clay", tokenEnv: null, lastUsed: null, source: "user" }],
    notes: [], firstRun: false, saved: [name], userPath: null, projectPath: null
  })
  return connectScreen({ current: name }, connectInit(name), AsyncResult.success(listing), AsyncResult.success(result)).pane
}

describe("a read-only token's role (web-288)", () => {
  it("on the gated variant, a token that reads but whose writes are refused is a reader's, and Connect says so", async () => {
    const result = await run(probe({ url: reader.url, headers: gated.headers, types: gated.types }))
    assert.strictEqual(result._tag, "Probed")
    if (result._tag !== "Probed") return
    assert.deepStrictEqual([stateOf(result.map, "list"), stateOf(result.map, "inspect"), stateOf(result.map, "writes")], ["on", "on", "off"])
    assert.strictEqual(roleOf(result.map), "reader")
    const p = pane("staging", result)
    assert.isTrue(p._tag === "Map" && p.reader && p.writes[0] === copy.connect.reader, "the token's role, and that writes cannot be turned on")
    // (the same server with the token's writes reaching it: a writer's)
    const writer = await run(probe({ url: gated.url, headers: gated.headers, types: gated.types }))
    assert.isTrue(writer._tag === "Probed" && roleOf(writer.map) === "writer")
  })

  it("without its token the gated variant refuses the connect at its first request, and says which", async () => {
    const result = await run(probe({ url: gated.url, headers: {}, types: gated.types }))
    assert.isTrue(result._tag === "Failed" && result.failure.kind === "token-refused" && result.failure.status === 401 && result.failure.route === "GET /counter?limit=1")
    const p = pane("staging", result)
    assert.isTrue(p._tag === "Failed" && p.hint === copy.connect.failed["token-refused"].hint)
  })
})

describe("the old Shem error (web-216)", () => {
  it("an older Shem, before the events stream: the routes it lacks are named, and Connect warns before opening it", async () => {
    const result = await run(probe({ url: older.url, headers: {}, types: open.types }))
    assert.strictEqual(result._tag, "Probed")
    if (result._tag !== "Probed") return
    assert.deepStrictEqual([stateOf(result.map, "list"), stateOf(result.map, "events"), stateOf(result.map, "history")], ["on", "absent", "absent"])
    const p = pane("old", result)
    assert.strictEqual(p._tag, "Older")
    assert.isTrue(p._tag === "Older" && p.what.includes(copy.connect.capability.events) && p.title === copy.connect.older.title)
  })
})

// ---------------------------------------------------------------- through the web backend

const session = async () => {
  const first = await fetch(web.url, { redirect: "manual" })
  assert.strictEqual(first.status, 303)
  return first.headers.get("set-cookie")!.split(";")[0]!
}
const get = (path: string, cookie: string) => fetch(`${web.origin}${path}`, { headers: { cookie } })
// (each POST on a connection of its own, closed after it, as the fixture's (ticket 398): the web server closes a
// pooled connection idle past its keep-alive, and a POST written as it closes is lost and not sent again; its reads
// (`/console/settings/test`, `/console/whatif`) are POSTs by the console's API, ticket 624)
const post = (path: string, cookie: string, body: unknown) =>
  fetch(`${web.origin}${path}`, { method: "POST", headers: { cookie, "content-type": "application/json", connection: "close" }, body: JSON.stringify(body) })
const decodeProbe = Schema.decodeUnknownSync(ProbeResult)

describe("Connect through the web backend", () => {
  it("a module loaded in memory is a connection (C1): added, listed as memory, probed, and served", async () => {
    const cookie = await session()
    const spec = specOf({ ...blankForm, kind: "memory", module: APP, name: "draft" })
    const tested = decodeProbe(await (await post("/console/settings/test", cookie, { spec })).json())
    assert.isTrue(tested._tag === "Probed" && stateOf(tested.map, "list") === "on", "tested: hosted, asked and stopped")
    const added = await post("/console/settings/add", cookie, { spec })
    assert.strictEqual(added.status, 200)
    const listing = Schema.decodeUnknownSync(Listing)(await added.json())
    const draft = listing.connections.find((c) => c.name === "draft")!
    assert.deepStrictEqual([draft.kind, draft.source, draft.module], ["memory", "hosted", APP])
    const map = decodeProbe(await (await get("/console/settings/probe?connection=draft", cookie)).json())
    assert.isTrue(map._tag === "Probed" && map.map.source === "probed")
    const p = pane("draft", map)
    assert.isTrue(p._tag === "Map" && p.source === copy.connect.probed && p.probedWhy === copy.connect.probedWhy, "degraded: marked probed")
    // (the tab that switches to it reads its actors through the backend, as from any connection)
    assert.strictEqual((await get("/connections/draft/shem/counter?limit=5", cookie)).status, 200)
    const names = (await (await get("/console/connections", cookie)).json() as ReadonlyArray<{ name: string }>).map((c) => c.name)
    assert.includeMembers(names, ["local", "draft"])
    // (a second of the name is refused, and nothing is saved for a module)
    assert.strictEqual((await post("/console/settings/add", cookie, { spec })).status, 409)
  })

  it("a URL added is saved in the user's file with its token's variable, never the token; the backend reads it", async () => {
    const cookie = await session()
    const spec = specOf({ ...blankForm, url: gated.url, types: "counter cart", tokenEnv: TOKEN_ENV, name: "staging" })
    const tested = decodeProbe(await (await post("/console/settings/test", cookie, { spec })).json())
    assert.isTrue(tested._tag === "Probed" && stateOf(tested.map, "inspect") === "on", "the backend added the token from its variable")
    assert.strictEqual((await post("/console/settings/add", cookie, { spec })).status, 200)
    const file = readFileSync(join(home, "console.json"), "utf8")
    assert.include(file, TOKEN_ENV)
    assert.notInclude(file, gated.token!, "no token in the file")
    const listing = Schema.decodeUnknownSync(Listing)(await (await get("/console/settings", cookie)).json())
    const staging = listing.connections.find((c) => c.name === "staging")!
    assert.deepStrictEqual([staging.source, staging.tokenEnv, staging.writes, listing.firstRun], ["user", TOKEN_ENV, false, false])
    // (switched to, the backend holds it with the token read now, and reads its actors)
    const r = await get("/connections/staging/shem/counter?limit=5", cookie)
    assert.strictEqual(r.status, 200)
    assert.notInclude(JSON.stringify(listing), gated.token!)
  })

  it("a variable that is not set is said, by name, and nothing is asked", async () => {
    const cookie = await session()
    const spec = specOf({ ...blankForm, url: gated.url, types: "counter", tokenEnv: "SHEM_CONSOLE_UNSET_TOKEN", name: "unset" })
    const tested = decodeProbe(await (await post("/console/settings/test", cookie, { spec })).json())
    assert.isTrue(tested._tag === "Failed" && tested.failure.message === copy.web.backend.connect.noToken("SHEM_CONSOLE_UNSET_TOKEN"))
    assert.strictEqual((await post("/console/settings/test", cookie, { spec: { name: "" } })).status, 400)
  })
})
