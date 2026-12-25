/**
 * Ticket 117: a request sent on a keep-alive connection as the server's idle timer runs is answered, never reset; an
 * idle connection still closes. On `shem serve`'s server (`cli/serve.ts`, `listening`), its keep-alive timeout set to
 * 300 ms and its buffer to 0 so the stall that beats it is short, over one raw connection (a pooling client's own idle
 * timer would decide when it is reused).
 *
 * The shape is the one measured in Cluster's `ticket70` under load: a response, then the event loop blocked in a
 * poll-phase callback past the server's keep-alive timeout, then a request at once on the same connection. Node runs
 * the server's timer in the next timers phase, before it reads that request, and an unguarded server destroys the
 * connection with the request unread (`ECONNRESET`).
 *
 * - KA0, the control: a plain `node:http` server, unguarded, resets that request (the shape reaches the race).
 * - KA1: `listening`'s server answers it (`guardKeepAlive`).
 * - KA2: its idle connection closes, at its timeout and a turn, not before.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { readFile } from "node:fs"
import { createServer, type Server } from "node:http"
import { connect, type Socket } from "node:net"
import { Effect, Exit, Scope } from "effect"
import { listening } from "../src/shem/cli/serve.js"

/** The keep-alive timeout the checks set (ms), its buffer 0, and the stall past it. */
const KEEP = 300, STALL = 1_000
const REQUEST = "POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\n\r\n"

let failed = false
const check = async (name: string, body: () => Promise<string>) => {
  try { console.log(`ok - ${name} (${await body()})`) } catch (e) {
    failed = true
    console.log(`not ok - ${name}\n  ${(e instanceof Error ? e.message : String(e)).split("\n").slice(0, 8).join("\n  ")}`)
  }
}
const timed = (server: Server) => { server.keepAliveTimeout = KEEP; (server as { keepAliveTimeoutBuffer?: number }).keepAliveTimeoutBuffer = 0; return server }
const portOf = (server: Server) => (server.address() as { port: number }).port

/** One raw connection: each answer's status line as it comes, and how the connection ended (`reset`, or `closed`). */
const connection = (port: number) => new Promise<{ socket: Socket; next: () => Promise<string> }>((resolve, reject) => {
  const socket = connect(port, "127.0.0.1")
  const heard: Array<string> = []
  const waiters: Array<(s: string) => void> = []
  const say = (s: string) => { const w = waiters.shift(); if (w) w(s); else heard.push(s) }
  let buffer = ""
  socket.setEncoding("utf8")
  socket.on("data", (d: string) => {
    buffer += d
    for (let i = buffer.indexOf("HTTP/1.1 "); i >= 0; i = buffer.indexOf("HTTP/1.1 ")) {
      const end = buffer.indexOf("\r\n", i)
      if (end < 0) break
      say(buffer.slice(i, end)); buffer = buffer.slice(end)
    }
  })
  socket.on("error", (e: Error & { code?: string }) => say(`failed ${e.code ?? e.message}`))
  socket.on("close", () => say("closed"))
  socket.once("connect", () => resolve({ socket, next: () => heard.length > 0 ? Promise.resolve(heard.shift()!) : new Promise((r) => waiters.push(r)) }))
  socket.once("error", reject)
})
/** A request answered, then the loop blocked `STALL` ms in a poll-phase callback, then a request at once on the same
 *  connection: what it heard. */
const afterStall = async (port: number): Promise<string> => {
  const c = await connection(port)
  try {
    c.socket.write(REQUEST)
    const first = await c.next()
    assert.match(first, /^HTTP\/1\.1 200/, `the control: the first request answered ${first}`)
    await new Promise<void>((resolve) => readFile(import.meta.filename, () => {
      const s = performance.now(); while (performance.now() - s < STALL) { /* the loop blocked, as by a slow sync write */ }
      c.socket.write(REQUEST)
      resolve()
    }))
    return await c.next()
  } finally { c.socket.destroy() }
}

await check("KA0 the control: a plain server's idle timer, run after a stall past it, resets a request sent on its connection", async () => {
  const server = timed(createServer((req, res) => { req.resume(); req.on("end", () => res.end("ok")) }))
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  try {
    const got = await afterStall(portOf(server))
    assert.match(got, /^failed ECONNRESET|^closed/, `the shape did not reach the race: the request after the stall heard ${got}`)
    return got
  } finally { server.closeAllConnections(); server.close() }
})

const serving = <A>(body: (server: Server) => Promise<A>): Promise<A> => Effect.runPromise(Effect.gen(function* () {
  const scope = yield* Scope.make()
  const server = yield* Scope.provide(listening(async () => new Response("ok"), 0, "127.0.0.1", () => false, () => false), scope)
  const exit = yield* Effect.exit(Effect.promise(() => body(timed(server))))
  yield* Scope.close(scope, Exit.void)
  return yield* exit
}) as Effect.Effect<A>)

await check("KA1 shem serve's server answers a request sent on a keep-alive connection as its idle timer runs, after a stall past it: never a reset", () => serving(async (server) => {
  const got = await afterStall(portOf(server))
  assert.match(got, /^HTTP\/1\.1 200/, `the request after a ${STALL} ms stall past the ${KEEP} ms keep-alive timeout heard ${got}`)
  return got
}))

await check("KA2 shem serve's server still closes an idle keep-alive connection, at its timeout and a turn, not before", () => serving(async (server) => {
  const c = await connection(portOf(server))
  try {
    c.socket.write(REQUEST)
    assert.match(await c.next(), /^HTTP\/1\.1 200/, "the control: the request was not answered")
    const answered = performance.now()
    const ended = await Promise.race([c.next(), new Promise<string>((r) => setTimeout(() => r("open"), KEEP * 10))])
    const after = Math.round(performance.now() - answered)
    assert.equal(ended, "closed", `the idle connection ${ended === "open" ? `was still open ${after} ms after its answer` : `heard ${ended}`} (keep-alive ${KEEP} ms)`)
    assert.ok(after >= KEEP * 0.9, `the idle connection closed ${after} ms after its answer, before its ${KEEP} ms timeout`)
    return `closed ${after} ms after its answer`
  } finally { c.socket.destroy() }
}))

process.exit(failed ? 1 : 0)
