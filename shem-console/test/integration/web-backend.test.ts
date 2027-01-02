// Ticket 191, integration: the web backend (`shem console --web`'s server, src/web/server.ts) as the browser meets it,
// over two of #331's gated variants (decision 916: `shem dev --host 0.0.0.0`, each behind its own bearer token, which
// refuses a request without it), a recording model stub, a firehose, and three modules it hosts in memory: the test
// app as a connection (C1), the sample shop at v13 as the rollback preview (C20), and What-if's probe (C28).
//
// The backend's requests succeed, so it adds each connection's token; neither token nor the model's key appears in
// any response, the page or what the model is sent; two sessions on two connections stay apart; a dropped
// server-sent stream resumes from its last event; a slow reader holds the server's buffer at its bound; the hosted
// modules serve, and hold no secret. Degraded: with no job service, the job routes answer "not served".
import { createServer, type IncomingMessage } from "node:http"
import { connect } from "node:net"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { networkInterfaces, tmpdir } from "node:os"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../src/core/copy.ts"
import { type Running, start } from "../../src/web/server.ts"
import { type Firehose, startFirehose } from "../fixture/firehose.ts"
import { APP, type Dev, PACKAGE, SHOP_APP, startDev } from "../fixture/shem-dev.ts"

const PROBE = join(PACKAGE, "test", "fixture", "probe", "app.ts")
const MODEL_KEY = "sk-model-key-held-by-the-backend-0001"
const TYPES = ["counter", "cart"]
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))

interface ModelCall { readonly headers: IncomingMessage["headers"]; readonly body: string }
let a: Dev, b: Dev, hose: Firehose, web: Running, dir: string
let model: { url: string; calls: Array<ModelCall>; close: () => Promise<void> }
const saved = { token: process.env.SHEM_CONSOLE_TEST_TOKEN, key: process.env.SHEM_CONSOLE_MODEL_KEY, headers: process.env.SHEM_CONSOLE_HEADERS }

/** A model that records what it is sent, and answers with what it was sent, headers included: so a key it was given
 *  would come back, unless the backend redacts it. */
const startModel = async () => {
  const calls: Array<ModelCall> = []
  const server = createServer((req, res) => {
    let body = ""
    req.on("data", (c) => { body += c })
    req.on("end", () => {
      calls.push({ headers: req.headers, body })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ heard: body, authorization: req.headers.authorization ?? null }))
    })
  })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", () => go()))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/messages`, calls,
    close: () => new Promise<void>((go) => { server.closeAllConnections(); server.close(() => go()) })
  }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "shem-console-backend-"))
  const version = join(dir, "version")
  writeFileSync(version, "v13\n")
  ;[a, b] = await Promise.all([startDev({ gated: true }), startDev({ gated: true, seed: { counters: 1, carts: 0 } })])
  hose = await startFirehose(1000)
  model = await startModel()
  // (the secrets in the backend's own environment, as `shem console` hands them on: the hosted modules must not see
  // them. SHEM_CONSOLE_TEST_TOKEN gates the test app: a hosted copy that inherited it would refuse the backend)
  process.env.SHEM_CONSOLE_TEST_TOKEN = a.token!
  process.env.SHEM_CONSOLE_MODEL_KEY = MODEL_KEY
  process.env.SHEM_CONSOLE_HEADERS = JSON.stringify(a.headers)
  web = await start({
    url: a.url, types: TYPES, headers: a.headers, port: 0, name: "a",
    connections: [
      { name: "b", url: b.url, types: TYPES, headers: b.headers, production: true },
      { name: "hose", url: hose.url, types: ["counter"], headers: {} }
    ],
    hosted: [
      { name: "mem", app: APP },
      { name: "old", app: SHOP_APP, role: "preview", env: { SHEM_CONSOLE_SHOP_VERSION: version } },
      { name: "whatif", app: PROBE, role: "whatif" }
    ],
    model: { url: model.url, key: MODEL_KEY }
  })
}, 180_000)
afterAll(async () => {
  for (const [k, v] of [["SHEM_CONSOLE_TEST_TOKEN", saved.token], ["SHEM_CONSOLE_MODEL_KEY", saved.key], ["SHEM_CONSOLE_HEADERS", saved.headers]] as const)
    if (v === undefined) delete process.env[k]; else process.env[k] = v
  await web?.close(); await model?.close(); await hose?.close(); await a?.stop(); await b?.stop()
  rmSync(dir, { recursive: true, force: true })
}, 60_000)

const session = async () => {
  const first = await fetch(web.url, { redirect: "manual" })
  assert.strictEqual(first.status, 303)
  return { first, cookie: first.headers.get("set-cookie")!.split(";")[0]! }
}
const get = async (path: string, cookie: string, more: Record<string, string> = {}) => fetch(`${web.origin}${path}`, { headers: { cookie, ...more } })
// (each POST on a connection of its own, closed after it, as the fixture's (ticket 398): the web server closes a
// pooled connection idle past its keep-alive, and a POST written as it closes is lost and not sent again; its reads
// (`/console/settings/test`, `/console/whatif`) are POSTs by the console's API, ticket 624)
const post = async (path: string, cookie: string, body: unknown) =>
  fetch(`${web.origin}${path}`, { method: "POST", headers: { cookie, "content-type": "application/json", connection: "close" }, body: JSON.stringify(body) })
/** `shem actors`' keys, without blocking the event loop: this file's fetches pool their connections (ticket 498). */
const keysOf = async (dev: Dev, type: string) => (JSON.parse(await dev.shemAsync(["actors", type, "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((x) => x.key)

/** Everything a response hands the browser: status line, headers, body (a stream's first 64 KiB, or 1.5 s of it). */
const seen = async (r: Response) => {
  let body = ""
  if (r.body !== null) {
    const reader = r.body.getReader()
    for (let n = 0; n < 65_536;) {
      const { value, done } = await Promise.race([reader.read(), sleep(1500).then(() => ({ value: undefined, done: true as const }))])
      if (done || value === undefined) break
      body += new TextDecoder().decode(value)
      n += value.length
    }
    await reader.cancel().catch(() => {})
  }
  return `${r.status}\n${[...r.headers].map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${body}`
}

/** A server-sent stream read as frames: each `{id, event, data}` as it comes. */
const frames = (r: Response) => {
  const got: Array<{ id: string | undefined; event: string; data: string }> = []
  const reader = r.body!.getReader()
  let text = ""
  const done = (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true as const }))
      if (done) return
      text += new TextDecoder().decode(value)
      for (let at = text.indexOf("\n\n"); at >= 0; at = text.indexOf("\n\n")) {
        const block = text.slice(0, at)
        text = text.slice(at + 2)
        const field = (name: string) => block.split("\n").find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2)
        const data = field("data")
        if (data !== undefined || field("event") !== undefined) got.push({ id: field("id"), event: field("event") ?? "message", data: data ?? "" })
      }
    }
  })()
  return { got, stop: async () => { await reader.cancel().catch(() => {}); await done } }
}

/** Calls `dev`'s first counter every half second until `until` holds (a tail gives no signal that it listens). */
const feedUntil = async (dev: Dev, until: () => boolean, label: string) => {
  const key = (await keysOf(dev, "counter"))[0]!
  for (const end = Date.now() + 30_000; !until(); await sleep(500)) {
    if (Date.now() > end) throw new Error(`${label}: never came`)
    await dev.post(`/counter/${encodeURIComponent(key)}/add`, { by: 1 })
  }
}

describe("the web backend: tokens held, sessions apart", () => {
  it("each connection refuses the bare request, and the backend's requests succeed: it adds each one's token", async () => {
    for (const dev of [a, b]) assert.oneOf((await fetch(`${dev.url}/counter?limit=1`)).status, [401, 403])
    const { cookie } = await session()
    for (const [name, dev] of [["a", a], ["b", b]] as const) {
      const r = await get(`/connections/${name}/shem/counter?limit=50`, cookie)
      assert.strictEqual(r.status, 200, name)
      assert.deepStrictEqual(((await r.json()) as { actors: ReadonlyArray<{ key: string }> }).actors.map((x) => x.key), await keysOf(dev, "counter"), name)
    }
    // (the first connection is also /shem, the page of one connection)
    assert.strictEqual((await get("/shem/cart?limit=5", cookie)).status, 200)
    // (a write goes through too, with the token: ticket 190's writes, refused on the web until this backend)
    const made = await post("/connections/b/shem/counter", cookie, { start: 7 })
    assert.strictEqual(made.status, 200)
    const { key } = await made.json() as { key: string }
    assert.include(await keysOf(b, "counter"), key)
    assert.notInclude(await keysOf(a, "counter"), key, "and only to the connection it named")
  })

  it("two sessions on two connections stay apart: each lands, lists and follows its own", async () => {
    const one = await session(), two = await session()
    const connections = await (await get("/console/connections", one.cookie)).json() as ReadonlyArray<{ name: string; role: string; production: boolean }>
    assert.deepStrictEqual(connections.map((c) => `${c.name} ${c.role} ${c.production}`), ["a connection false", "b connection true", "hose connection false", "mem connection false", "old preview false"])
    const ca = await (await get("/console/connection?connection=a", one.cookie)).json() as { name: string; url: string }
    const cb = await (await get("/console/connection?connection=b", two.cookie)).json() as { name: string; url: string }
    assert.deepStrictEqual([ca.name, ca.url, cb.name, cb.url], ["a", a.url, "b", b.url])
    // (a call on a reaches a's stream only)
    const sa = frames(await get("/connections/a/events", one.cookie)), sb = frames(await get("/connections/b/events", two.cookie))
    try {
      await feedUntil(a, () => sa.got.some((f) => f.event === "message"), "a's event on a's stream")
      await sleep(500)
      const aKeys = new Set(await keysOf(a, "counter"))
      assert.isTrue(sa.got.filter((f) => f.event === "message").every((f) => aKeys.has((JSON.parse(f.data) as { key: string }).key)))
      assert.deepStrictEqual(sb.got.filter((f) => f.event === "message"), [], "b's stream saw none of a's calls")
    } finally { await sa.stop(); await sb.stop() }
    assert.strictEqual((await get("/connections/nowhere/shem/counter", one.cookie)).status, 404)
  })

  it("neither token nor the model's key appears in any response, the page, or what the model is sent", async () => {
    const secrets = [a.token!, b.token!, MODEL_KEY]
    const { first, cookie } = await session()
    const location = first.headers.get("location")!
    assert.notInclude(location, "secret")
    const cart = (await keysOf(a, "cart"))[0]!
    const answers = [await seen(first)]
    for (const path of ["/", location, "/app.js", "/console.css", "/console/connections", "/console/connection?connection=b", "/shem/counter?limit=5",
      `/connections/a/shem/cart/${encodeURIComponent(cart)}`, "/connections/b/shem/counter", "/connections/a/events", "/shem/?events",
      "/connections/nowhere/shem/x", "/console/jobs"]) answers.push(await seen(await get(path, cookie)))
    // (the model proxy: the page's request carries the secrets, as if pasted; the model hears them redacted, and its
    // answer, which echoes what it heard and the key it was sent, comes back redacted)
    const asked = await post("/console/model", cookie, { messages: [{ role: "user", content: `the tokens are ${a.token} and Bearer ${b.token}, the key ${MODEL_KEY}` }] })
    assert.strictEqual(asked.status, 200)
    answers.push(await seen(asked))
    const call = model.calls.at(-1)!
    assert.strictEqual(call.headers.authorization, `Bearer ${MODEL_KEY}`, "the backend adds the key on the way to the model")
    for (const s of [a.token!, b.token!]) assert.notInclude(JSON.stringify(call), s, "the model hears no Shem token")
    assert.notInclude(call.body, MODEL_KEY, "nor its own key in the body")
    assert.include(call.body, "[redacted]", "it heard the request, redacted (not an empty check)")
    for (const all of answers) {
      for (const s of secrets) assert.notInclude(all, s, all.slice(0, 200))
      assert.notInclude(all.toLowerCase(), "authorization: bearer", all.slice(0, 200))
    }
    assert.include(answers.at(-1)!, "[redacted]", "the model's answer came back, redacted")
    assert.include(answers.join("\n"), "create:", "the proxied answers were read (not an empty check)")
  })

  it("the session: a per-session HttpOnly, SameSite=Strict cookie for the secret, which leaves the URL", async () => {
    const { first, cookie } = await session()
    const set = first.headers.get("set-cookie")!
    assert.match(set, /^shem_console_[0-9a-f]{8}=[^;]+; HttpOnly; SameSite=Strict; Path=\//)
    assert.strictEqual(new URL(first.headers.get("location")!, web.origin).searchParams.get("secret"), null)
    assert.strictEqual(cookie.split("=").slice(1).join("="), new URL(web.url).searchParams.get("secret"), "the cookie holds the session's secret, no token")
  })

  it("refuses a request without the session, with the wrong secret, from another origin or host, or not a GET or a JSON POST", async () => {
    const { cookie } = await session()
    const raw = (headers: Record<string, string>, method = "GET", body?: string) => new Promise<number>((go, fail) => {
      // (a raw request, so the Host header is the one given: fetch sets its own)
      const s = connect(web.port, "127.0.0.1", () => {
        s.write(`${method} /shem/counter HTTP/1.1\r\n${Object.entries({ connection: "close", ...headers }).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n${body === undefined ? "" : `content-length: ${Buffer.byteLength(body)}\r\n`}\r\n${body ?? ""}`)
      })
      let text = ""
      s.on("data", (d) => { text += d })
      s.on("end", () => go(Number(text.split(" ")[1])))
      s.on("error", fail)
    })
    const host = `127.0.0.1:${web.port}`
    assert.strictEqual(await raw({ host }), 401, "no cookie")
    assert.strictEqual((await fetch(`${web.origin}/?secret=nope`, { redirect: "manual" })).status, 401, "the wrong secret")
    assert.strictEqual(await raw({ host, cookie: `${cookie.split("=")[0]}=nope` }), 401, "the wrong session")
    assert.strictEqual(await raw({ host: `evil.example:${web.port}`, cookie }), 403, "another Host (DNS rebinding)")
    assert.strictEqual(await raw({ host, cookie, origin: "http://evil.example" }), 403, "a foreign Origin")
    assert.strictEqual(await raw({ host, cookie, origin: `http://127.0.0.1:${web.port + 1}` }), 403, "another local port's page")
    assert.strictEqual(await raw({ host, cookie, "sec-fetch-site": "cross-site" }), 403, "cross-site")
    assert.strictEqual(await raw({ host, cookie }, "PUT", "{}"), 405, "PUT")
    assert.strictEqual(await raw({ host, cookie, "content-type": "text/plain" }, "POST", "{}"), 415, "a POST that is not JSON (a form a page can send)")
    assert.strictEqual(await raw({ host, cookie, "content-type": "application/json" }, "POST", "x".repeat((1 << 20) + 10)).catch(() => 413), 413, "over 1 MiB")
    assert.strictEqual(await raw({ host: `localhost:${web.port}`, cookie }), 200, "localhost is this server")
    // (it listens on loopback only: another of this machine's addresses does not answer)
    const outside = Object.values(networkInterfaces()).flat().find((i) => i !== undefined && i.family === "IPv4" && !i.internal)
    if (outside !== undefined) {
      const reached = await fetch(`http://${outside.address}:${web.port}/`, { signal: AbortSignal.timeout(3000) }).then(() => true, () => false)
      assert.isFalse(reached, `not on ${outside.address}`)
    }
  })
})

describe("the web backend: live views", () => {
  it("a dropped server-sent stream resumes from its last event: none missed, none twice", async () => {
    const { cookie } = await session()
    const first = frames(await get("/connections/a/events", cookie))
    const messages = (s: typeof first) => s.got.filter((f) => f.event === "message")
    await feedUntil(a, () => messages(first).length >= 2, "the first events")
    await first.stop()
    const last = messages(first).at(-1)!.id!
    const [epoch, n] = last.split(".")
    // (missed while dropped: more calls, before it comes back)
    const key = (await keysOf(a, "counter"))[0]!
    for (let i = 0; i < 3; i++) await a.post(`/counter/${encodeURIComponent(key)}/add`, { by: 1 })
    await sleep(300)
    const again = frames(await get("/connections/a/events", cookie, { "last-event-id": last }))
    try {
      await feedUntil(a, () => messages(again).length >= 6, "the missed events")
      const ids = messages(again).map((f) => f.id!)
      assert.deepStrictEqual(again.got.filter((f) => f.event === "gap"), [], "nothing it missed was lost")
      assert.strictEqual(ids[0], `${epoch}.${Number(n) + 1}`, "it starts right after its last")
      assert.deepStrictEqual(ids, ids.map((_, i) => `${epoch}.${Number(n) + 1 + i}`), "in order, none missed, none twice")
      const seenBefore = new Set(messages(first).map((f) => f.data))
      assert.isFalse(messages(again).some((f) => seenBefore.has(f.data)), "none it had already seen")
    } finally { await again.stop() }
    // (an id from before a restart, or another feed, is told as a gap)
    const stale = frames(await get("/connections/a/events", cookie, { "last-event-id": "0.1" }))
    for (const end = Date.now() + 5000; stale.got.length === 0 && Date.now() < end;) await sleep(50)
    await stale.stop()
    assert.strictEqual(stale.got[0]?.event, "gap")
  })

  it("a slow reader holds the server's buffer at its bound, then is told what it missed as a gap", async () => {
    // (a backend of its own over the firehose, its ring shrunk: a reader that never reads falls behind it)
    const RING = 200
    const slow = await start({ url: hose.url, types: ["counter"], headers: {}, port: 0, feeds: { ring: RING } })
    try {
      const cookie = (await fetch(slow.url, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0]!
      const socket = connect(slow.port, "127.0.0.1")
      await new Promise<void>((go) => socket.once("connect", () => go()))
      socket.write(`GET /connections/local/events HTTP/1.1\r\nhost: 127.0.0.1:${slow.port}\r\ncookie: ${cookie}\r\n\r\n`)
      socket.pause()
      const reader = () => slow.feeds().flatMap((f) => f.readers)[0]
      let worst = { buffered: 0, highWaterMark: 0, kept: 0 }
      for (const end = Date.now() + 60_000; ; await sleep(100)) {
        const r = reader(), kept = slow.feeds()[0]?.kept ?? 0
        if (r !== undefined) worst = { buffered: Math.max(worst.buffered, r.buffered), highWaterMark: r.highWaterMark, kept: Math.max(worst.kept, kept) }
        if (r !== undefined && r.maxBehind >= RING * 2) break
        if (Date.now() > end) throw new Error(`the reader never fell behind: ${JSON.stringify(slow.feeds())}`)
      }
      assert.isAtMost(worst.kept, RING, "the feed keeps its ring, no more")
      // (one frame past the high-water mark at most: a frame is a few hundred bytes)
      assert.isAtMost(worst.buffered, worst.highWaterMark + 2048, "the reader's socket buffer stays at its bound")
      assert.isAbove(worst.buffered, 0, "it did fill: a real slow reader")
      // (it reads again: it is told it missed what is no longer kept, then goes on)
      let text = ""
      socket.on("data", (d) => { text += d })
      socket.resume()
      for (const end = Date.now() + 20_000; !text.includes("event: gap") && Date.now() < end;) await sleep(50)
      socket.destroy()
      assert.include(text, "event: gap")
      assert.isAtLeast(reader()?.gaps ?? 1, 1)
    } finally { await slow.close() }
  })
})

describe("the web backend: modules it hosts", () => {
  it("a module hosted in memory serves as a connection (C1)", async () => {
    const { cookie } = await session()
    const mem = web.hosted.find((h) => h.spec.name === "mem")!
    process.kill(mem.pid, 0)
    const made = await post("/connections/mem/shem/counter", cookie, { start: 40 })
    assert.strictEqual(made.status, 200, "it serves, ungated: it holds no SHEM_CONSOLE_TEST_TOKEN")
    const { key } = await made.json() as { key: string }
    const added = await post(`/connections/mem/shem/counter/${encodeURIComponent(key)}/add`, cookie, { by: 2 })
    assert.strictEqual(await added.json(), 42)
    const listed = await (await get("/connections/mem/shem/counter", cookie)).json() as { actors: ReadonlyArray<{ key: string }> }
    assert.deepStrictEqual(listed.actors.map((x) => x.key), [key])
    assert.notInclude(await keysOf(a, "counter"), key, "in memory, not on a connection's store")
  })

  it("an older module loads for the rollback preview (C20): its own code answers", async () => {
    const { cookie } = await session()
    const made = await post("/connections/old/shem/order", cookie, { id: "o-preview" })
    assert.strictEqual(made.status, 200)
    const { key } = await made.json() as { key: string }
    const added = await post(`/connections/old/shem/order/${encodeURIComponent(key)}/add`, cookie, { sku: "sku-1", qty: 1, price: "19.99" })
    // (v13 writes a total as a decimal string; v14 and later as cents)
    assert.strictEqual(await added.json(), "19.99")
    const old = web.hosted.find((h) => h.spec.name === "old")!
    assert.strictEqual(old.spec.role, "preview")
  })

  it("What-if's module host runs one turn, in a process that holds no token and no key (C28)", async () => {
    const { cookie } = await session()
    const turn = await post("/console/whatif", cookie, { type: "probe", argument: { label: "what-if" }, method: "bump", input: { by: 3 } })
    assert.strictEqual(turn.status, 200)
    const t = await turn.json() as { key: string; status: number; answer: unknown; turn: number; state: unknown }
    assert.deepStrictEqual({ status: t.status, answer: t.answer, turn: t.turn, state: t.state }, { status: 200, answer: 3, turn: 2, state: { label: "what-if", n: 3 } })
    const env = await (await post("/console/whatif", cookie, { type: "probe", argument: { label: "env" }, method: "env", input: {} })).json() as { answer: string }
    const vars = JSON.parse(env.answer) as Record<string, string>
    assert.property(vars, "PATH", "the module's environment was read (not an empty check)")
    for (const s of [a.token!, b.token!, MODEL_KEY, "[redacted]"]) assert.notInclude(env.answer, s)
    for (const name of ["SHEM_CONSOLE_HEADERS", "SHEM_CONSOLE_MODEL_KEY", "SHEM_CONSOLE_TEST_TOKEN", "SHEM_CONSOLE_CONNECTIONS"]) assert.notProperty(vars, name)
    // (it delivers to no connection, and is not listed as one)
    assert.notInclude((await (await get("/console/connections", cookie)).json() as ReadonlyArray<{ name: string }>).map((c) => c.name), "whatif")
    assert.strictEqual((await post("/console/whatif", cookie, { type: "nope", method: "x" })).status, 400)
  })

  it("the hosted modules stop with the backend", async () => {
    const other = await start({ url: a.url, types: TYPES, headers: a.headers, port: 0, hosted: [{ name: "mem2", app: APP }] })
    const pid = other.hosted[0]!.pid
    process.kill(pid, 0)
    await other.close()
    for (const end = Date.now() + 10_000; Date.now() < end; await sleep(100)) { try { process.kill(pid, 0) } catch { return } }
    assert.fail(`hosted ${pid} outlived its backend`)
  })
})

describe("degraded: no job service (#266)", () => {
  it("the job routes answer not served", async () => {
    const { cookie } = await session()
    for (const path of ["/console/jobs", "/console/jobs/j-1"]) {
      const r = await get(path, cookie)
      assert.strictEqual(r.status, 501, path)
      assert.deepStrictEqual(await r.json(), { error: copy.web.backend.notServed(copy.web.backend.served.jobs) })
    }
  })
})

// (the gain, with #266's job service: a job on another saved connection reaches this session)
describe("job watch", () => { it.todo("a job on another saved connection reaches this session (lands with #266)") })
