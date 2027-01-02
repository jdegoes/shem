// Ticket 575, web: behind #331's capability stub, the events stream's request is sent bytes that are not HTTP
// (`garbled`, ticket 560), so the stream is lost at once, while every other route is the real app's. The list's reads
// answer after that; they say Shem answers, not that the stream is heard. So the header's chip reads `✗ lost` with the
// stream's reason, and still does after `R` has the list read again and answered, not `● connected`. (CI run
// 53240096095 saw 560's header-status walk time out on "the chip read: ● connected", after list reads answered.)
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { linkOf } from "../../../src/core/routes.ts"
import { Screen } from "../../../src/core/screen.ts"
import { type Route, startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { scaled, type Servers, startServers, startWalk } from "./walk.ts"

let servers: Servers, stub: Stub, web: WebConsole
beforeAll(async () => {
  servers = await startServers({ gated: true })
  const base = tableOf("shem-sqlite")
  const routes: ReadonlyArray<Route> = [{ name: "events", method: "GET", match: "^/\\?events(&.*)?$", answer: "garbled" }, ...base.routes]
  stub = await startStub({ ...base, id: "events-lost-first", routes }, servers.dev.url, servers.dev.headers)
  web = await startWebConsole(servers.dev, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "stub", url: stub.url, types: ["counter", "cart"], provider: "sqlite" }]) }
  })
}, scaled(180_000))
afterAll(async () => {
  await web?.stop()
  await stub?.close()
  await servers?.stop()
}, scaled(60_000))

const LOST = `${copy.connection.lost}: `
/** What the stub was asked, in order, for a failure's message. */
const asked = () => stub.requests.map((r) => `${r.route} ${r.method} ${r.path}${r.probe ? " (probe)" : ""}`).join(", ")

describe("an events stream lost before the list's reads answer (ticket 575)", () => {
  it("the chip reads lost, and still does once the list has been read again and answered", async () => {
    const w = await startWalk({ servers: { dev: servers.dev, web, stop: async () => {} } })
    try {
      const chip = w.page.locator("header .connection")
      const seen: Array<string> = []
      const read = async () => { const text = (await chip.textContent())?.trim() ?? ""; if (seen.at(-1) !== text) seen.push(text); return text }
      await w.page.goto(`${web.origin}${linkOf({ connection: "stub", screen: Screen.Actors({}) })}`)
      // (lost once the stream's garbled answer is read, and the list's first reads have answered)
      const lists = () => stub.requests.filter((r) => r.route === "list" && !r.probe).length
      for (let i = 0; i < 300 && !((await read()).startsWith(LOST) && lists() > 0); i++) await w.page.waitForTimeout(50)
      assert.isTrue(seen.at(-1)!.startsWith(LOST) && lists() > 0, `the chip read ${JSON.stringify(seen)}; the stub saw: ${asked()}`)
      // (the list read again, after the loss, and answered: it must not make the chip connected)
      const before = lists()
      const streams = () => stub.requests.filter((r) => r.route === "events" && !r.probe).length
      const streamsBefore = streams()
      const pressed = Date.now()
      await w.page.keyboard.press("R")
      for (let i = 0; i < 200 && lists() === before; i++) await w.page.waitForTimeout(50)
      assert.isAbove(lists(), before, `R read the list again; the stub saw: ${asked()}`)
      // (and R asked the spent stream again, once: garbled again, so lost again, with the new try's reason)
      for (let i = 0; i < 200 && streams() === streamsBefore; i++) await w.page.waitForTimeout(50)
      assert.strictEqual(streams(), streamsBefore + 1, `R asked the stream again, once; the stub saw: ${asked()}`)
      await w.page.waitForTimeout(1_000)
      const after = await read()
      assert.isTrue(after.startsWith(LOST), `after a list read answered at ${stub.requests.filter((r) => r.route === "list" && r.at >= pressed).map((r) => r.at - pressed).join(", ")} ms, the chip read ${JSON.stringify(seen)}; the stub saw: ${asked()}`)
    } finally { await w.close() }
  }, scaled(60_000))
})
