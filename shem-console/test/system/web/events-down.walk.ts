// Ticket 574, web: behind #331's capability stub, Shem's `GET /?events` answers a 502 (a proxy's) or a 503 (a
// server's) while every other route is the real app's. The stream is down, not Shem's no: the header's connection chip
// reads `◌ reconnecting` while the backend asks it again (ticket 559's states), not `● connected`, though the list's
// reads answer. (The tries running out, `✗ lost` with what the 5xx said, is test/unit/events-down.test.ts's.)
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { type Route, startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { scaled, type Servers, startServers, startWalk } from "./walk.ts"

let servers: Servers
const stubs: Array<Stub> = [], webs: Array<WebConsole> = []
const behind: Record<number, WebConsole> = {}
beforeAll(async () => {
  servers = await startServers({ gated: true })
  const base = tableOf("shem-sqlite")
  for (const status of [502, 503]) {
    const routes: ReadonlyArray<Route> = [
      { name: `events-${status}`, method: "GET", match: "^/\\?events(&.*)?$", answer: { status, body: { error: `upstream ${status}` } } },
      ...base.routes
    ]
    const stub = await startStub({ ...base, id: `events-down-${status}`, routes }, servers.dev.url, servers.dev.headers)
    stubs.push(stub)
    const web = await startWebConsole({ url: stub.url, token: servers.dev.token })
    webs.push(web)
    behind[status] = web
  }
}, scaled(180_000))
afterAll(async () => {
  for (const w of webs) await w.stop()
  for (const s of stubs) await s.close()
  await servers?.stop()
}, scaled(60_000))

describe("an events stream answered 5xx (ticket 574)", () => {
  for (const status of [502, 503]) {
    it(`a ${status}: the chip reads reconnecting, not connected, while the list's reads answer`, async () => {
      const w = await startWalk({ servers: { dev: servers.dev, web: behind[status]!, stop: async () => {} } })
      try {
        const chip = w.page.locator("header .connection")
        const seen: Array<string> = []
        for (let i = 0; i < 50; i++) {
          const text = (await chip.textContent())?.trim() ?? ""
          if (seen.at(-1) !== text) seen.push(text)
          if (text.startsWith(copy.connection.reconnecting)) break
          await w.page.waitForTimeout(100)
        }
        // (the list's reads may answer before the stream's 5xx does: connected first is right; it must not stay so)
        assert.isTrue(seen.at(-1)!.startsWith(copy.connection.reconnecting), `the chip read ${JSON.stringify(seen)}`)
      } finally { await w.close() }
    }, scaled(60_000))
  }
})
