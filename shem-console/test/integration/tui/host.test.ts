// Ticket 336, integration: the terminal host's start (src/tui/main.ts's `startFrom`: argv, the saved files, the
// headers' descriptor) and its client Layer (src/tui/client.ts) over the real Shem client, against #331's throwaway
// `shem dev`. Rendered on TestHost (OpenTuiPlay), so it runs under Node; the real `shem console` under a pty is the
// system tier's (test/system/tui/host.frames.ts).
//
// - With no saved connection the first run opens; once one is opened it is the last, and a bare start opens it; a
//   connection by name reaches the fixture and reads its actors.
// - On the gated variant (a bearer token required, decision 916): `--token-env SHEM_TOKEN` connects, a wrong token is
//   refused (401), and the token is in no frame, no stderr line and no copied command.
// - `--read-only` turns every write off: each is refused and no request leaves; a dropped connection shows its stale
//   state (the rows kept, the connection lost) and resumes when it is back.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { createServer, request, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { ShemClient } from "../../../src/core/client.ts"
import { commandsFor } from "../../../src/core/commands.ts"
import { UsageError } from "../../../src/core/options.ts"
import { clientLayer, startFrom } from "../../../src/tui/main.ts"
import { TuiFirstRun } from "../../../src/tui/first-run.ts"
import { userFile } from "../../../src/shared/store.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { overIo, settledIo } from "../../fixture/settled.ts"

let open: Dev, gated: Dev
beforeAll(async () => { [open, gated] = await Promise.all([startDev(), startDev({ gated: true })]) }, 120_000)
afterAll(async () => { await Promise.all([open?.stop(), gated?.stop()]) }, 30_000)

const home = () => mkdtempSync(join(tmpdir(), "shem-console-host-"))
const types = (d: Dev) => d.types.join(",")
/** Mounts what a start opens: the first run, or the console over its connection's client Layer. */
const mounted = (s: ReturnType<typeof startFrom>["start"]) =>
  s._tag === "FirstRun"
    ? overIo(OpenTuiPlay.make(TuiFirstRun, { width: 120, height: 30, note: s.note, saved: s.saved }))
    : overIo(OpenTuiPlay.make(TuiConsole, { start: s.landing.start, connection: s.landing.connection, note: s.landing.note, width: 120, height: 30 }))
const withLayer = (s: ReturnType<typeof startFrom>["start"]) => (self: Effect.Effect<any, any, any>): Effect.Effect<void> =>
  self.pipe(Effect.provide((s._tag === "Open" ? clientLayer(s.opened) : Layer.empty as never).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped) as Effect.Effect<void>

describe("the terminal's start, over the fixture", () => {
  it.live("no saved connection: the first run; once one is opened, a bare start opens it and reads its actors", () => {
    const dir = home()
    const env = { SHEM_CONSOLE_HOME: dir }
    const first = startFrom([], env, dir).start
    assert.strictEqual(first._tag, "FirstRun")
    return Effect.gen(function*() {
      const play = yield* mounted(first)
      yield* play.expect(Locator.text(/not connected/)).toExist()
      yield* play.expect(Locator.text(/No connection yet/)).toExist()
    }).pipe(withLayer(first), Effect.andThen(() => {
      const byUrl = startFrom(["--url", open.url, "--types", types(open), "--name", "fixture"], env, dir).start
      assert.strictEqual(byUrl._tag, "Open")
      assert.strictEqual(statSync(userFile(env)).mode & 0o777, 0o600)
      const again = startFrom([], env, dir).start
      assert.strictEqual(again._tag === "Open" ? again.opened.name : again._tag, "fixture", "the last connection")
      const named = startFrom(["--connection", "fixture"], env, dir).start
      assert.strictEqual(named._tag === "Open" ? named.opened.url : named._tag, open.url)
      return Effect.gen(function*() {
        const play = yield* mounted(named)
        yield* settledIo()
        yield* play.expect(Locator.text(/5 actors/)).toExist()
        yield* play.expect(Locator.text(/fixture › Actors/)).toExist()
        yield* play.expect(Locator.text(/connected/)).toExist()
      }).pipe(withLayer(named))
    }), Effect.ensuring(Effect.sync(() => rmSync(dir, { recursive: true, force: true }))))
  })
})

describe("the gated variant: a bearer token required", () => {
  it.live("--token-env SHEM_TOKEN connects; the token is in no frame, saved file or copied command", () => {
    const dir = home()
    const env = { SHEM_CONSOLE_HOME: dir, SHEM_TOKEN: gated.token! }
    const s = startFrom(["--url", gated.url, "--types", types(gated), "--token-env", "SHEM_TOKEN"], env, dir).start
    const seen: Array<string> = []
    return Effect.gen(function*() {
      const play = yield* mounted(s)
      yield* settledIo()
      yield* play.expect(Locator.text(/5 actors/)).toExist()
      seen.push(play.root.text())
      yield* play.pressKey("return")
      yield* settledIo()
      yield* play.expect(Locator.text(/turn \d+/)).toExist()
      seen.push(play.root.text())
    }).pipe(withLayer(s), Effect.andThen(Effect.sync(() => {
      const saved = readFileSync(userFile(env), "utf8")
      assert.include(saved, "SHEM_TOKEN", "the variable's name is saved")
      if (s._tag !== "Open") throw new Error("not opened")
      const printed = commandsFor(s.landing.start[0], { url: s.opened.url, types: s.opened.types })
      for (const text of [...seen, saved, ...printed]) assert.notInclude(text, gated.token!)
    })), Effect.ensuring(Effect.sync(() => rmSync(dir, { recursive: true, force: true }))))
  })

  it.live("a wrong token is refused with 401, shown on the list", () => {
    const dir = home()
    const env = { SHEM_CONSOLE_HOME: dir, SHEM_TOKEN: "not-the-token" }
    const s = startFrom(["--url", gated.url, "--types", types(gated), "--token-env", "SHEM_TOKEN"], env, dir).start
    return Effect.gen(function*() {
      const play = yield* mounted(s)
      yield* settledIo()
      yield* play.expect(Locator.text(/✘|refused|401|unauthori/i)).toExist()
      assert.notMatch(play.root.text(), /5 actors/)
      const client = yield* ShemClient
      const refused = yield* client.actors(gated.types[0]!, { limit: 1, after: null }).pipe(Effect.flip)
      assert.strictEqual(refused.status, 401)
      assert.strictEqual(refused.kind, "refused")
    }).pipe(withLayer(s), Effect.ensuring(Effect.sync(() => rmSync(dir, { recursive: true, force: true }))))
  })

  it("--token-env naming an unset variable is a usage mistake, and nothing is saved", () => {
    const dir = home()
    try {
      assert.throws(() => startFrom(["--url", gated.url, "--token-env", "SHEM_TOKEN"], { SHEM_CONSOLE_HOME: dir }, dir), UsageError, "SHEM_TOKEN")
      assert.throws(() => statSync(userFile({ SHEM_CONSOLE_HOME: dir })))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

/** A message's headers less the hop-by-hop ones (RFC 9110 7.6.1), which a proxy does not pass on: each side of it
 *  keeps or closes its own connection. (Passed on, a request's `connection: close`, which every fetch here sends,
 *  ticket 508, reached Shem, whose answer then said keep-alive; the next request on that socket was a 400.) */
const endToEnd = (headers: import("node:http").IncomingHttpHeaders) =>
  Object.fromEntries(Object.entries(headers).filter(([k]) => !["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer"].includes(k)))

/** A loopback proxy to `target` that can be cut (`drop`: its connections closed, new ones refused) and restored, on
 *  one port. */
const proxyTo = async (target: string) => {
  const to = new URL(target)
  let server: Server | undefined
  const sockets = new Set<import("node:net").Socket>()
  const listen = (port: number) => new Promise<number>((done) => {
    server = createServer((req, res) => {
      const up = request({ host: to.hostname, port: to.port, path: req.url, method: req.method, headers: endToEnd(req.headers) }, (r) => {
        res.writeHead(r.statusCode ?? 502, endToEnd(r.headers))
        // (the headers passed on at once, as Shem sends them (serve.ts): a stream with nothing to say yet is answered)
        res.flushHeaders()
        r.pipe(res)
      })
      up.on("error", () => res.destroy())
      req.pipe(up)
    })
    server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)) })
    server.listen(port, "127.0.0.1", () => done((server!.address() as { port: number }).port))
  })
  const port = await listen(0)
  return {
    url: `http://127.0.0.1:${port}`,
    drop: () => new Promise<void>((done) => { for (const s of sockets) s.destroy(); server!.close(() => done()) }),
    restore: () => listen(port).then(() => undefined),
    close: () => new Promise<void>((done) => { for (const s of sockets) s.destroy(); server?.close(() => done()) ?? done() })
  }
}

describe("writes off, and a dropped connection", () => {
  it.live("--read-only: every write is refused and no request leaves", () => {
    const dir = home()
    const s = startFrom(["--url", open.url, "--types", types(open), "--read-only"], { SHEM_CONSOLE_HOME: dir }, dir).start
    let sent = 0
    const counting = ((input: RequestInfo | URL, init?: RequestInit) => { if ((init?.method ?? "GET") !== "GET") sent++; return fetch(input, init) }) as typeof fetch
    return Effect.gen(function*() {
      if (s._tag !== "Open") throw new Error("not opened")
      assert.isFalse(s.landing.connection.writes)
      const client = yield* ShemClient
      const writes = [
        client.create("cart", { owner: "x" }),
        client.call("cart", "create:x", "add", { sku: "a", qty: 1 }),
        client.submit("cart", "create:x", "add", { sku: "a", qty: 1 }),
        client.cancel({ actor: { actor: "cart", key: "create:x" }, method: "add", handle: "h" } as never),
        client.cancelTimer({ actor: { actor: "cart", key: "create:x" }, method: "add", timer: "t" } as never)
      ]
      for (const w of writes) {
        const e = yield* Effect.flip(w)
        assert.strictEqual(e.kind, "refused")
        assert.match(e.message, /read-only/)
      }
      assert.strictEqual(sent, 0)
      const play = yield* mounted(s)
      yield* settledIo()
      yield* play.expect(Locator.text(/5 actors/)).toExist()
      yield* play.expect(Locator.text(/writes off/)).toExist()
    }).pipe(
      Effect.provide(clientLayer({ ...(s as { opened: Parameters<typeof clientLayer>[0] }).opened, fetch: counting }).pipe(Layer.provideMerge(TestHost.layer()))),
      Effect.scoped, Effect.ensuring(Effect.sync(() => rmSync(dir, { recursive: true, force: true }))))
  })

  it.live("a dropped connection shows the stale state, the rows kept, and resumes on refresh once it is back", () =>
    Effect.gen(function*() {
      const proxy = yield* Effect.promise(() => proxyTo(open.url))
      const dir = home()
      const s = startFrom(["--url", proxy.url, "--types", types(open)], { SHEM_CONSOLE_HOME: dir }, dir).start
      yield* Effect.gen(function*() {
        const play = yield* mounted(s)
        yield* settledIo()
        yield* play.expect(Locator.text(/5 actors/)).toExist()
        yield* play.expect(Locator.text(/● connected/)).toExist()
        yield* Effect.promise(() => proxy.drop())
        yield* play.pressKey("r", { shift: true })
        yield* settledIo()
        yield* play.expect(Locator.text(/lost/)).toExist()
        yield* play.expect(Locator.text(/5 actors/)).toExist()
        yield* play.expect(Locator.text(/create:/)).toExist()
        yield* Effect.promise(() => proxy.restore())
        yield* play.pressKey("r", { shift: true })
        yield* settledIo()
        yield* play.expect(Locator.text(/● connected/)).toExist()
        yield* play.expect(Locator.text(/lost/)).toBeAbsent()
      }).pipe(withLayer(s), Effect.ensuring(Effect.promise(() => proxy.close())), Effect.ensuring(Effect.sync(() => rmSync(dir, { recursive: true, force: true }))))
    }))
})
