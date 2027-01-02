// Ticket 561: an idle `GET /?events` sends a keep-alive, a blank line, once it has sent nothing for `EVENTS_KEEPALIVE`
// (15 s; here shortened to KEEP ms through `EventsKeepAlive`, the seam `AttachBound` is for attach), so what sits
// between a server and its reader (a proxy's 60 s, Node fetch's 300 s) does not cut a quiet stream. Covered: the
// bound itself; each provider that serves `?events` (memory and SQLite, behind `Http.handler`: Cloudflare, Effect
// Cluster and Golem answer 501); the clock restarted by each line sent, and kept by events its scope leaves out; and
// the readers, `shem events --url` and the MCP server's `events` over a real `shem serve` listener, printing no
// keep-alive as an event. (The console's readers, `src/core/client.ts` and `src/web/feeds.ts`, skip blank lines the
// same way; the console's own tests are its session's.) Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { type ChildProcess } from "node:child_process"
import { join, resolve } from "node:path"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Http, ShemProvider } from "../src/shem/index.js"
import { EVENTS_KEEPALIVE } from "../src/shem/internal/bounds.js"
import { EventsKeepAlive } from "../src/shem/internal/forms.js"
import { listening } from "../src/shem/cli/serve.js"
import { runWithChildren, type Spawn } from "./children.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const dir = tempDir(join(root, ".events-keepalive-test-"))
const KEEP = 300
// (how long a check waits for what it is owed before it fails: many intervals, for a loaded machine)
const OWED = 20_000

const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const Other = Actor.define("other", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }
})
const other = Actor.implement(Other)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }
})
const open = () => Effect.succeed(true)
type Kind = "memory" | "SQLite"
let dbs = 0
/** `Http.handler` over the provider, its keep-alive KEEP ms, in a scope closed by `close`. */
const handlerOn = async (kind: Kind) => {
  const scope = Effect.runSync(Scope.make())
  const base = kind === "memory" ? ShemProvider.memory : ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir, `k${++dbs}.db`))))
  const handle = await Effect.runPromise(Effect.gen(function* () {
    const ctx = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(other)).pipe(Layer.provideMerge(base)), scope)
    return yield* Effect.provide(Http.handler(Counter, Other, { inspection: open }), ctx).pipe(Effect.provideService(EventsKeepAlive, KEEP))
  }) as Effect.Effect<Http.Handler>)
  return { handle, close: () => Effect.runPromise(Scope.close(scope, Exit.void)) }
}
const key = (start: number) => encodeURIComponent(`arg:${JSON.stringify({ start })}`)
const next = async (handle: Http.Handler, actor: string, start: number) => {
  const r = await handle(new Request(`http://x/${actor}/${key(start)}/next`, { method: "POST" }))
  assert.equal(r.status, 200, `${actor} next: ${r.status} ${await r.clone().text()}`)
  return r.text()
}

/** A stream's chunks as they come, each with the time it came. */
const chunksOf = (body: ReadableStream<Uint8Array>) => {
  const reader = (body as ReadableStream<BufferSource>).pipeThrough(new TextDecoderStream()).getReader()
  const got: Array<{ readonly at: number; readonly text: string }> = []
  let ended = false
  const pump = (async () => { for (;;) { const c = await reader.read(); if (c.done) { ended = true; return } got.push({ at: Date.now(), text: c.value }) } })()
  pump.catch(() => undefined)
  /** Waits, judged by progress, until `test` holds of what came; fails naming `what` past OWED. */
  const until = async (what: string, test: () => boolean) => {
    const by = Date.now() + OWED
    while (!test()) {
      if (ended) assert.fail(`${what}: the stream ended first (it sent ${JSON.stringify(got.map((g) => g.text).join(""))})`)
      if (Date.now() > by) assert.fail(`${what}: not within ${OWED} ms (it sent ${JSON.stringify(got.map((g) => g.text).join(""))})`)
      await new Promise((go) => setImmediate(go))
    }
  }
  const text = () => got.map((g) => g.text).join("")
  /** The blank lines sent, with when each arrived. */
  const blanks = () => got.filter((g) => /^\n+$/.test(g.text))
  return { got, until, text, blanks, cancel: () => reader.cancel() }
}

// ---------------------------------------------------------------- EK1 the bound
const bound = () => {
  assert.equal(EVENTS_KEEPALIVE, 15_000, "EVENTS_KEEPALIVE is 15 s, the interval the guide and the website name")
  ok("EK1 an idle ?events sends its keep-alive after 15 s of silence (EVENTS_KEEPALIVE), inside the 15 to 30 s the ticket sets and a quarter of a proxy's 60 s")
}

// ---------------------------------------------------------------- EK2, EK3 each provider that serves ?events
const idle = async (kind: Kind, name: string) => {
  const { handle, close } = await handlerOn(kind)
  try {
    const r = await handle(new Request("http://x/?events"))
    assert.equal(r.status, 200)
    const from = Date.now()
    const s = chunksOf(r.body!)
    await s.until(`an idle ?events on ${kind}, a keep-alive`, () => s.blanks().length >= 2)
    assert.match(s.text(), /^\n+$/, `an idle ?events on ${kind} sends only blank lines`)
    // (the first is owed once the stream has been silent KEEP ms, not before)
    assert.ok(s.blanks()[0]!.at - from >= KEEP - 5, `an idle ?events on ${kind}: its first keep-alive came after ${s.blanks()[0]!.at - from} ms, before ${KEEP}`)
    await s.cancel()
  } finally { await close() }
  ok(name)
}

// ---------------------------------------------------------------- EK4 the clock: restarted by each line sent, kept by what the scope leaves out
const clock = async () => {
  const { handle, close } = await handlerOn("memory")
  try {
    const all = chunksOf((await handle(new Request("http://x/?events"))).body!)
    const others = chunksOf((await handle(new Request("http://x/?events&actor=other"))).body!)
    // (calls to counter, one after another, for as long as it takes the stream scoped to other to send two keep-alives:
    // events that scope leaves out do not count as sent)
    let calls = 0
    const by = Date.now() + OWED
    while (others.blanks().length < 2) { assert.ok(Date.now() < by, `?events&actor=other under counter's traffic sent no keep-alive within ${OWED} ms`); await next(handle, "counter", 0); calls++; await new Promise((go) => setImmediate(go)) }
    assert.match(others.text(), /^\n+$/, "?events&actor=other under counter's traffic sends only blank lines")
    // (the unscoped stream: each keep-alive comes no sooner than KEEP ms after the last line before it)
    await all.until("the unscoped stream, a keep-alive after the traffic", () => all.blanks().some((b) => b.at > all.got.filter((g) => !/^\n+$/.test(g.text)).at(-1)!.at))
    let last = -Infinity
    for (const g of all.got) {
      if (/^\n+$/.test(g.text)) assert.ok(g.at - last >= KEEP - 5, `a keep-alive ${g.at - last} ms after the line before it, under ${KEEP}: the clock did not restart`)
      last = g.at
    }
    assert.ok(all.text().split("\n").filter((l) => l !== "").length >= calls, `the unscoped stream has the ${calls} calls' events`)
    await all.cancel(); await others.cancel()
  } finally { await close() }
  ok("EK4 a keep-alive comes only once the stream has been silent the interval since its last line; a stream scoped to one actor keeps its keep-alives while another actor's events, which it leaves out, go by")
}

// ---------------------------------------------------------------- EK5, EK6 the readers, over a real listener
/** `Http.handler` on memory behind `shem serve`'s own Node listener, each `?events` answer's keep-alives counted. */
const served = async () => {
  const { handle, close } = await handlerOn("memory")
  const sentBlanks: Array<number> = []
  const counted = async (request: Request): Promise<Response> => {
    const r = await handle(request)
    if (!new URL(request.url).search.startsWith("?events") || r.body === null) return r
    const i = sentBlanks.push(0) - 1
    return new Response(r.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform: (c, out) => { if (c.every((b) => b === 10)) sentBlanks[i]!++; out.enqueue(c) } })), { status: r.status, headers: r.headers })
  }
  const scope = Effect.runSync(Scope.make())
  const server = await Effect.runPromise(Scope.provide(listening(counted, 0, "127.0.0.1", () => true, () => false), scope) as Effect.Effect<Server, unknown>)
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  /** Waits until the `n`th ?events answer (from 0) has sent two keep-alives. */
  const twoSent = async (what: string, n: number) => {
    const by = Date.now() + OWED
    while (!(sentBlanks.length > n && sentBlanks[n]! >= 2)) { assert.ok(Date.now() < by, `${what}: its ?events sent no two keep-alives within ${OWED} ms`); await new Promise((go) => setTimeout(go, 20)) }
  }
  return { url, handle, twoSent, close: async () => { await Effect.runPromise(Scope.close(scope, Exit.void)); await close() } }
}
const readers = async (spawn: Spawn) => {
  const s = await served()
  try {
    const cli: ChildProcess = spawn(process.execPath, [bin, "events", "--url", s.url, "--limit", "2"], { cwd: root, env: { PATH: process.env.PATH ?? "" } })
    let out = "", err = ""
    cli.stdout!.on("data", (b) => { out += b })
    cli.stderr!.on("data", (b) => { err += b })
    const code = new Promise<number>((done) => cli.on("close", (c) => done(c ?? -1)))
    await s.twoSent("shem events --url", 0)
    assert.equal(await next(s.handle, "counter", 3), "4")
    assert.equal(await code, 0, `shem events --url: exit (stderr ${err})`)
    const lines = out.replace(/\n$/, "").split("\n")
    assert.equal(lines.length, 2, `shem events --url --limit 2 printed ${JSON.stringify(out)}`)
    for (const l of lines) assert.equal((JSON.parse(l) as { actor?: string }).actor, "counter", `shem events printed ${JSON.stringify(l)}, not an event`)
    ok("EK5 shem events --url prints the events after two keep-alives and no keep-alive as an event")

    const mcp: ChildProcess = spawn(process.execPath, [bin, "mcp", "--url", s.url], { cwd: root, env: { PATH: process.env.PATH ?? "" } })
    let rest = "", mcpErr = ""
    const answers = new Map<number, (m: Record<string, unknown>) => void>()
    mcp.stdout!.on("data", (b) => {
      const ls = (rest + b).split("\n"); rest = ls.pop() ?? ""
      for (const l of ls) { try { const m = JSON.parse(l) as Record<string, unknown>; if (typeof m.id === "number") answers.get(m.id)?.(m) } catch { /* not ours */ } }
    })
    mcp.stderr!.on("data", (b) => { mcpErr += b })
    let id = 0
    const ask = (method: string, params: unknown) => { const n = ++id; const a = new Promise<Record<string, unknown>>((go) => answers.set(n, go)); mcp.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`); return a }
    assert.ok((await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "events-keepalive-test", version: "1" } })).result !== undefined, `mcp initialize (stderr ${mcpErr})`)
    mcp.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`)
    const followed = ask("tools/call", { name: "events", arguments: { wait: 30, limit: 2 } })
    await s.twoSent("the MCP server's events", 1)
    assert.equal(await next(s.handle, "counter", 7), "8")
    const result = (await followed).result as { isError?: boolean; structuredContent?: { status?: number; events?: Array<{ actor: string }>; unreachable?: string } }
    assert.ok(result?.isError !== true, `the MCP server's events: ${JSON.stringify(result)}`)
    assert.deepEqual([result.structuredContent?.status, result.structuredContent?.events?.map((e) => e.actor)], [200, ["counter", "counter"]], `the MCP server's events: ${JSON.stringify(result.structuredContent)}`)
    mcp.stdin!.end()
    ok("EK6 the MCP server's events tool answers the events after two keep-alives, none taken for an event or for a line that is no event")
  } finally { await s.close() }
}

runWithChildren(async (spawn) => {
  bound()
  await idle("memory", `EK2 an idle ?events on memory sends a blank line once silent ${KEEP} ms (the interval shortened), and only blank lines`)
  await idle("SQLite", `EK3 an idle ?events on SQLite sends a blank line once silent ${KEEP} ms, and only blank lines`)
  await clock()
  await readers(spawn)
})
