// Ticket 189, integration: the web backend over #331's gated variant (decision 916): `shem dev --host 0.0.0.0`
// behind a bearer token the fixture makes. The backend adds the token to what it forwards; neither the page, its URL
// after the first load, nor any response to the browser carries it; and the core's client through the backend sees
// what `shem actors` sees.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import * as ShemClient from "../../src/core/client.ts"
import { type Running, start } from "../../src/web/server.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"

let dev: Dev, web: Running
const TYPES = ["counter", "cart"]
beforeAll(async () => {
  dev = await startDev({ gated: true })
  web = await start({ url: dev.url, types: TYPES, headers: dev.headers, port: 0 })
}, 90_000)
afterAll(async () => { await web?.close(); await dev?.stop() }, 30_000)

/** Everything a response hands the browser: status line, headers, body (a stream's first 64 KiB). */
const seen = async (r: Response) => {
  let body = ""
  if (r.body !== null) {
    const reader = r.body.getReader()
    for (let n = 0; n < 65_536;) {
      const { value, done } = await Promise.race([reader.read(), new Promise<{ value: undefined; done: true }>((go) => setTimeout(() => go({ value: undefined, done: true }), 1500))])
      if (done || value === undefined) break
      body += new TextDecoder().decode(value)
      n += value.length
    }
    await reader.cancel().catch(() => {})
  }
  return `${r.status}\n${[...r.headers].map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${body}`
}

const session = async () => {
  const first = await fetch(web.url, { redirect: "manual" })
  assert.strictEqual(first.status, 303)
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!
  return { first, cookie }
}

describe("the web backend over the gated variant", () => {
  it("Shem refuses the bare request, and the backend answers with the token it holds", async () => {
    assert.oneOf((await fetch(`${dev.url}/counter?limit=1`)).status, [401, 403])
    const { cookie } = await session()
    const r = await fetch(`${web.origin}/shem/counter?limit=10`, { headers: { cookie } })
    assert.strictEqual(r.status, 200)
    assert.deepStrictEqual(((await r.json()) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key),
      (JSON.parse(await dev.shemAsync(["actors", "counter", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key))
  })

  it("no response to the browser carries the token: the page, its script, the connection, the proxied answers", async () => {
    const token = dev.token!
    const { first, cookie } = await session()
    const location = first.headers.get("location")!
    assert.notInclude(location, "secret", "the URL after the first load drops the secret")
    assert.notInclude(location, token)
    const key = (JSON.parse(await dev.shemAsync(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
    const paths = ["/", location, "/app.js", "/console/connection", "/shem/counter?limit=5", `/shem/cart/${encodeURIComponent(key)}`, "/shem/?events", "/actors/cart/x"]
    assert.notInclude(await seen(first), token, "the first load's answer carries the token")
    for (const path of paths) {
      const all = await seen(await fetch(`${web.origin}${path}`, { headers: { cookie } }))
      assert.notInclude(all, token, `${path} carries the token`)
      if (path.startsWith("/shem/") && !path.includes("events")) assert.include(all, "create:", `${path}: the answer was read (not an empty check)`)
      assert.notInclude(all.toLowerCase(), "authorization", `${path} names the authorization header`)
    }
    const page = await (await fetch(`${web.origin}/`, { headers: { cookie } })).text()
    assert.include(page, "/app.js")
  })

  it("the backend refuses a request without the session, with the wrong secret, from another origin, or not a GET", async () => {
    const { cookie } = await session()
    assert.strictEqual((await fetch(`${web.origin}/shem/counter`)).status, 401, "no cookie")
    assert.strictEqual((await fetch(`${web.origin}/?secret=nope`, { redirect: "manual" })).status, 401, "the wrong secret")
    assert.strictEqual((await fetch(`${web.origin}/shem/counter`, { headers: { cookie, origin: "http://evil.example" } })).status, 403, "a foreign Origin")
    assert.strictEqual((await fetch(`${web.origin}/shem/counter`, { headers: { cookie, "sec-fetch-site": "cross-site" } })).status, 403, "cross-site")
    // (a POST of JSON is a write, forwarded since ticket 191; one that is not JSON, as a form another page can send, is not)
    assert.strictEqual((await fetch(`${web.origin}/shem/counter`, { method: "POST", headers: { cookie, "content-type": "text/plain" }, body: "{}" })).status, 415, "a POST not of JSON")
    assert.strictEqual((await fetch(`${web.origin}/shem/counter`, { method: "PUT", headers: { cookie }, body: "{}" })).status, 405, "PUT")
  })

  it.live("the core's client through the backend lists and inspects what Shem has", () =>
    Effect.gen(function*() {
      const { cookie } = yield* Effect.promise(session)
      const client = ShemClient.make({ connection: { url: dev.url, types: TYPES }, base: `${web.origin}/shem`, headers: { cookie } })
      const page = yield* client.actors("cart", { limit: 100, after: null })
      assert.strictEqual(page.actors.length, 2)
      const d = yield* client.inspect("cart", page.actors[0]!.key)
      const inspected = yield* Effect.promise(() => dev.shemAsync(["inspect", "cart", page.actors[0]!.key, "--json"]))
      assert.deepStrictEqual({ ...d }, JSON.parse(inspected))
    }))
})
