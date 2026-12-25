/**
 * Ticket 134: `Http.provider` over a connection the server resets. A Node HTTP server serves `Http.handler` (memory
 * provider) to `Http.provider` over Node's own `fetch`. Armed, the server resets (TCP RST, `resetAndDestroy`) the next
 * request, before it reads it or answers, as a server resets a stale pooled keep-alive connection (whether `fetch`
 * reuses one is its own choice, so the next request is reset whichever connection carries it). Only that one is.
 * - RST1: an attach (`Invocation.attach`), lawful to make twice, is resent once on another connection and answers the
 *   invocation's end; the server reset one request and answered the attach once.
 * - RST2: a call with no idempotency key fails `Unavailable` (`Unconfirmed`, `ran: true`), not as a raw defect (a
 *   `TypeError`), and is not resent: the server never had it, so the next call shows its effect did not happen.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { Actor, Http, Invocation, ShemProvider } from "../src/shem/index.js"
import { unavailableIn } from "../src/shem/internal/unavailable.js"

let failed = false
const check = (name: string, body: () => Promise<void>) => body().then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e instanceof Error ? e.message : e).split("\n").join("\n  ")}`) })
const expect = (where: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${where}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }

const Counter = Actor.define("rst134", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})

// (the server's provider, kept for the whole run)
const scope = Effect.runSync(Scope.make())
const ctx = await Effect.runPromise(Layer.buildWithScope(ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(Logger.layer([]))), scope))
const handle = await Effect.runPromise(Effect.provide(Http.handler(Counter), ctx))

/** What the server saw: the requests it reset, and those it answered, by path. */
const seen = { armed: false, reset: [] as Array<string>, answered: [] as Array<string> }
const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const path = req.url ?? "/"
  if (seen.armed) { seen.armed = false; seen.reset.push(path); req.socket.resetAndDestroy(); return }
  const chunks: Array<Buffer> = []
  for await (const c of req) chunks.push(c as Buffer)
  const headers = new Headers()
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v)
  const r = await handle(new Request(`http://shem.test${path}`, { method: req.method ?? "GET", headers, ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}) }))
  const text = await r.text()
  seen.answered.push(path)
  res.writeHead(r.status, Object.fromEntries(r.headers))
  res.end(text)
})
server.keepAliveTimeout = 60_000
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
const remote = ShemProvider.remote({ actors: [Counter] }).pipe(Layer.provideMerge(Http.provider(base)))
const run = <A, E>(program: Effect.Effect<A, E, any>) =>
  Effect.runPromiseExit(program.pipe(Effect.timeout("20 seconds"), Effect.provide(remote)) as Effect.Effect<A, unknown>)

try {
  await check("RST1 an attach whose connection is reset before any answer is resent once on another, and answers its end", async () => {
    const c = Actor.client(Counter)({ start: 10 })
    // (the control: a submission answered on a connection the next request may reuse)
    const receipt = await run(c.next.submit())
    if (Exit.isFailure(receipt)) throw new Error(`the control: the submission failed: ${String(receipt.cause)}`)
    seen.armed = true; seen.reset = []; seen.answered = []
    const ended = await run(Effect.flatMap(Invocation.attach(Counter)(receipt.value), (call) => call))
    expect("the attach was reset once (the control)", seen.reset.length, 1)
    if (Exit.isFailure(ended)) throw new Error(`the attach was not resent: it ended ${String(ended.cause)}`)
    expect("the attach's end", ended.value, 11)
    expect("the server answered the attach once", seen.answered.length, 1)
  })
  await check("RST2 a call with no key whose connection is reset fails Unavailable (Unconfirmed, ran), not as a raw defect, and is not resent", async () => {
    const c = Actor.client(Counter)({ start: 20 })
    const first = await run(c.next())
    expect("the control: the first call", Exit.isSuccess(first) ? first.value : String(first.cause), 21)
    seen.armed = true; seen.reset = []; seen.answered = []
    const cut = await run(c.next())
    expect("the call was reset once (the control)", seen.reset.length, 1)
    if (Exit.isSuccess(cut)) throw new Error(`the call whose connection was reset succeeded (${cut.value}): it was resent`)
    const u = unavailableIn(cut)
    if (u === undefined) throw new Error(`a reset call died otherwise than Unavailable: ${String(cut.cause)}`)
    expect("its Unavailable", { kind: u.kind, name: u.name, reason: u.reason._tag, ran: u.ran }, { kind: "actor", name: "rst134", reason: "Unconfirmed", ran: true })
    expect("the call was not resent: the server answered nothing of it", seen.answered.length, 0)
    const next = await run(c.next())
    expect("the reset call's effect did not happen", Exit.isSuccess(next) ? next.value : String(next.cause), 22)
  })
} finally {
  server.closeAllConnections()
  await Effect.runPromise(Scope.close(scope, Exit.void))
  await new Promise<void>((done) => server.close(() => done()))
}
process.exit(failed ? 1 : 0)
