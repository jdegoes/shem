/**
 * Ticket 117: a runner's HTTP port answers a request sent on a keep-alive connection as its idle timer runs, never a
 * reset (`guardKeepAlive`, shem's `internal/keep-alive.ts`; core's `test/keep-alive.ts` states the law on `shem serve`'s
 * server, with its timeout shortened, and that an idle connection still closes).
 *
 * The shape measured in `ticket70` under the suite's load: an attach sent on a pooled connection 16 s after that
 * connection's previous answer, the server's keep-alive timer (Node's 5 s and its 1 s buffer) destroying the
 * connection 5 ms later, in the timers phase, the attach unread, and the caller hearing `ECONNRESET`. Here: one raw
 * connection to a runner's HTTP port, a request answered, then the event loop blocked in a poll-phase callback past
 * that timeout, then a request at once on the same connection. The runner's port must answer it.
 *
 * - KAC1. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { readFile, rmSync } from "node:fs"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

/** Node's keep-alive timeout and its buffer (5 s and 1 s, as the runner's port keeps them), and a margin past both. */
const STALL = 5_000 + 1_000 + 1_000
const REQUEST = "GET /kac/none HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"

const dir = tempDir(join(tmpdir(), "shem-cluster-keep-alive-"))
const base = await portBlock(20)
const Probe = Actor.define("kac", { methods: { get: { result: Schema.Number } } })
const probe = Actor.implement(Probe)({ methods: { get: ({ succeed }) => [succeed(1)] } })

let failed = false
const check = async (name: string, body: () => Promise<string>) => {
  try { console.log(`ok - ${name} (${await body()})`) } catch (e) {
    failed = true
    console.log(`not ok - ${name}\n  ${(e instanceof Error ? e.message : String(e)).split("\n").slice(0, 8).join("\n  ")}`)
  }
}

/** One raw connection: each answer's status line as it comes, and how it ended (`failed <code>`, or `closed`). */
const connection = (port: number) => new Promise<{ write: (s: string) => void; next: () => Promise<string>; end: () => void }>((resolve, reject) => {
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
  socket.once("connect", () => resolve({ write: (s) => socket.write(s), next: () => heard.length > 0 ? Promise.resolve(heard.shift()!) : new Promise((r) => waiters.push(r)), end: () => socket.destroy() }))
  socket.once("error", reject)
})

await check("KAC1 a runner's HTTP port answers a request sent on a keep-alive connection as its idle timer runs, after a stall past it: never a reset", () => Effect.runPromise(Effect.gen(function* () {
  const scope = yield* Scope.make()
  const http = base + 1
  yield* Layer.buildWithScope(ShemCluster.host({ actors: [probe], sqlite: join(dir, "kac1.db"), runner: { port: base }, http: { port: http } }) as never, scope)
  const exit = yield* Effect.exit(Effect.promise(async () => {
    const c = await connection(http)
    try {
      c.write(REQUEST)
      const first = await c.next()
      assert.match(first, /^HTTP\/1\.1 \d{3}/, `the control: the first request heard ${first}`)
      await new Promise<void>((resolve) => readFile(import.meta.filename, () => {
        const s = performance.now(); while (performance.now() - s < STALL) { /* the loop blocked, as by a slow sync write */ }
        c.write(REQUEST)
        resolve()
      }))
      const second = await c.next()
      assert.match(second, /^HTTP\/1\.1 \d{3}/, `the request after a ${STALL} ms stall heard ${second}, not an answer`)
      return `${first}; after a ${STALL} ms stall, ${second}`
    } finally { c.end() }
  }))
  yield* Scope.close(scope, Exit.void)
  return yield* exit
}) as Effect.Effect<string>))

rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
