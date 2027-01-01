// Ticket 508, planted: a test that blocks its event loop between fetches, the way the fixture's sync `dev.shem`
// does on a slow machine. Each case fetches, calls the blocking `dev.shem`, holds the loop 6 s more (past the
// server's 5 s keep-alive, so it cannot see the server close the idle connection), and fetches again at once. On a
// pooled connection that second fetch goes out on a socket the server has closed, `read ECONNRESET` (ticket 498's
// failure). The project's setup file (test/fixture/no-keep-alive.ts) puts every fetch on a connection of its own, so
// there is none to go stale. These calls are the hazard itself: keep them as they are.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { type Running, start } from "../../src/web/server.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"

let dev: Dev, web: Running
beforeAll(async () => {
  dev = await startDev()
  web = await start({ url: dev.url, types: dev.types, headers: dev.headers, port: 0 })
}, 90_000)
afterAll(async () => { await web?.close(); await dev?.stop() }, 30_000)

/** The event loop held, as a slow `shem` CLI holds it. */
const hold = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

describe("a fetch after the event loop was held past the server's keep-alive", () => {
  it("to shem dev, in a process of its own, answers", async () => {
    assert.strictEqual((await fetch(`${dev.url}/counter?limit=1`, { headers: dev.headers })).status, 200)
    dev.shem(["actors", "counter", "--json"])
    hold(6000)
    assert.strictEqual((await fetch(`${dev.url}/counter?limit=1`, { headers: dev.headers })).status, 200)
  }, 60_000)

  it("to the web backend, in this process, answers", async () => {
    const first = await fetch(web.url, { redirect: "manual" })
    assert.strictEqual(first.status, 303)
    const cookie = first.headers.get("set-cookie")!.split(";")[0]!
    assert.strictEqual((await fetch(`${web.origin}/shem/counter?limit=1`, { headers: { cookie } })).status, 200)
    dev.shem(["actors", "counter", "--json"])
    hold(6000)
    assert.strictEqual((await fetch(`${web.origin}/shem/counter?limit=1`, { headers: { cookie } })).status, 200)
  }, 60_000)
})
