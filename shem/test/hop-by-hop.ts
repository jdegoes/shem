/**
 * Ticket 509: `listening` (`cli/serve.ts`, the front of `shem serve` and `shem dev`) drops the hop-by-hop headers
 * (RFC 9110 7.6.1) both ways: a response's `Connection`, the headers it names, `Keep-Alive`, `Transfer-Encoding`, `TE`,
 * `Trailer`, `Upgrade` and `Proxy-*` are not written, and a request's are not handed to the handler. Probed as the
 * ticket's probe does (`hop-probe.ts`: `connection: close` through Node's default agent, three reads at once, twice).
 *
 * - HB0, the control: a plain `node:http` server writing a fetched response's headers as they are (another server's
 *   `connection: keep-alive`) fails the probe: its second round is answered 400 on reused sockets.
 * - HB1: `listening`, its handler answering with those headers, passes it: every read 200, `connection: close`, no
 *   socket reused, no hop's header.
 * - HB2: the handler is handed none of a request's hop-by-hop headers, and the rest as sent.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import { Effect, Exit, Scope } from "effect"
import { listening } from "../src/shem/cli/serve.js"
import { probe, read, wrongIn } from "./hop-probe.js"

let failed = false
const check = async (name: string, body: () => Promise<string>) => {
  try { console.log(`ok - ${name} (${await body()})`) } catch (e) {
    failed = true
    console.log(`not ok - ${name}\n  ${(e instanceof Error ? e.message : String(e)).split("\n").slice(0, 10).join("\n  ")}`)
  }
}
/** The headers a response fetched from another Node server carries, with a header its `Connection` names. */
const FETCHED = { "content-type": "text/plain", connection: "keep-alive, x-named", "keep-alive": "timeout=5", "x-named": "1", "transfer-encoding": "chunked", "proxy-x": "1", trailer: "x-t", "x-kept": "1" }
const PATHS = ["/a", "/b", "/c"]
const urlOf = (server: Server) => `http://127.0.0.1:${(server.address() as { port: number }).port}`
/** `listening` around `handle`, on a free port, for `body`. */
const front = async <A>(handle: (request: Request) => Promise<Response>, body: (url: string) => Promise<A>): Promise<A> => {
  const scope = Effect.runSync(Scope.make())
  try {
    const server = await Effect.runPromise(Scope.provide(listening(handle, 0, "127.0.0.1", () => true, () => false), scope) as Effect.Effect<Server, unknown>)
    return await body(urlOf(server))
  } finally { await Effect.runPromise(Scope.close(scope, Exit.void)) }
}

await check("HB0 the control: a plain node:http server writing a fetched response's headers as they are fails the probe (its second round 400, on reused sockets)", async () => {
  const server = createServer((_req, res) => { const { "transfer-encoding": _te, ...rest } = FETCHED; void _te; res.writeHead(200, rest); res.end("ok") })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
  try {
    const reads = await probe(urlOf(server), PATHS)
    const wrong = wrongIn(reads, ["x-named"])
    assert.ok(reads.slice(3).some((r) => r.status === 400 && r.reused), `the probe did not reach the failure: ${JSON.stringify(reads.map((r) => [r.status, r.connection, r.reused]))}`)
    return `${wrong.length} of ${reads.length} reads wrong`
  } finally { server.closeAllConnections(); await new Promise<void>((go) => server.close(() => go())) }
})

await check("HB1 listening writes no hop-by-hop header of its handler's response: a connection: close request is answered close, and no socket is reused", () =>
  front(async () => new Response("ok", { headers: FETCHED }), async (url) => {
    const reads = await probe(url, PATHS)
    const wrong = wrongIn(reads, ["x-named"])
    assert.deepEqual(wrong, [], wrong.join("\n"))
    assert.ok(reads.every((r) => r.headers["x-kept"] === "1"), "an end-to-end header was dropped")
    return `${reads.length} reads, each 200 and closed`
  }))

await check("HB2 listening hands its handler none of a request's hop-by-hop headers, and the rest as sent", async () => {
  let seen: Record<string, string> = {}
  return front(async (request) => { seen = Object.fromEntries(request.headers); return new Response("ok") }, async (url) => {
    const r = await read(url, "/", { connection: "close, x-named", "x-named": "1", "keep-alive": "timeout=1", te: "trailers", "proxy-authorization": "p", upgrade: "h2c", "x-kept": "1" })
    assert.equal(r.status, 200)
    const hops = Object.keys(seen).filter((h) => /^(connection|keep-alive|transfer-encoding|te|trailer|upgrade|proxy-.*|x-named)$/.test(h))
    assert.deepEqual(hops, [], `the handler was handed ${hops.join(", ")}`)
    assert.equal(seen["x-kept"], "1", "an end-to-end header was not handed on")
    return "none handed on"
  })
})

process.exit(failed ? 1 : 0)
