// What a caller holds unread is bounded on Cloudflare as on every provider (shem/internal/bounds.ts): at most 10,000
// elements and 8,000,000 characters of JSON. The caller here is Effect code in a function object (a function served at
// `/fn/`, which calls an actor and reads its stream only when told to), so what it holds is what it has not read, and
// the actor's turn that would leave it holding more waits, before it is applied, until it reads; a whole turn is
// admitted where nothing is held; a caller that goes away releases the actor. The same checks as
// code/shem/test/held-bound.ts on memory and SQLite.
//
// Before, the Worker's port acknowledged each element as it reached it, read or not, so an attached caller that did
// not read never held the object back: CF-HB1 to CF-HB4 fail on that code (the turn is applied at once).
//
// Handshakes, not times: the function receives its commands as the elements of its call (one request, NDJSON both
// ways) and answers each once done; the actor's object says when a turn waits for room, and how many elements it has
// answered (`/peek`), answering as that changes (a long poll: it waits, in the object, until what it would say differs
// from what the test last heard, or 1 s has passed). (Polled every 10 ms over HTTP, each look a connection of its own,
// 16 of these runs at once used up the machine's ephemeral ports in TIME_WAIT: every request then failed to connect,
// EADDRNOTAVAIL, the runs failed together, and one that failed with a stream open hung in Miniflare's dispose.)
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Log, LogLevel, Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Layer, Queue, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Method, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"
const fill = (size) => "x".repeat(size)
// (\`pour\`: \`first\` elements of \`size\` characters at its start, then \`count\` more for each \`{ count, size }\` it receives)
const Tap = Actor.define("hbtapcf", { make: { name: Schema.String }, methods: {
  pour: { argument: { first: Schema.Number, size: Schema.Number }, receives: Schema.Struct({ count: Schema.Number, size: Schema.Number }), emits: Schema.String, result: Schema.Number },
  ping: { result: Schema.String } } })
const tap = Actor.implement(Tap)({
  methods: {
    pour: Method.implement(Tap.methods.pour)({
      on: {
        start: ({ argument, emit }) => Array.from({ length: argument.first }, () => emit(fill(argument.size))),
        received: ({ element, emit }) => Array.from({ length: element.count }, () => emit(fill(element.size)))
      }
    }),
    ping: ({ succeed }) => [succeed("pong")]
  }
})
// (the caller: opens a pour, then reads it or sends it elements as each command it receives says, answering each with
// "done"; the end of its commands closes it)
const Command = Schema.Struct({ op: Schema.String, n: Schema.Number, count: Schema.Number, size: Schema.Number })
const Drive = Fn.define("hbdrivecf", { argument: { name: Schema.String, first: Schema.Number, size: Schema.Number }, receives: Command, emits: Schema.String, result: Schema.String })
const drive = Fn.implement(Drive)(({ name, first, size }) => Ch.fromTransform((commands, scope) => Effect.gen(function* () {
  const input = yield* Queue.unbounded()
  const pour = yield* Ch.toTransform(Actor.client(Tap)({ name }).pour({ first, size }))(Queue.take(input), scope)
  return Effect.gen(function* () {
    const c = yield* commands
    if (c.op === "read") for (let i = 0; i < c.n; i++) yield* pour
    else if (c.op === "send") yield* Queue.offer(input, { count: c.count, size: c.size })
    return "done"
  })
}))).pipe(Layer.provide(ShemProvider.remote({ actors: [Tap] })))
const hosted = host({ actors: [tap], functions: drive })
export class ShemActor extends hosted.ShemActor {
  async fetch(request) {
    if (new URL(request.url).pathname === "/peek") {
      // (\`after\`: what the test last heard; answered once what it would say differs, or after \`wait\` ms)
      const { after, wait = 0 } = await request.json()
      const look = () => { const counts = [...this.elementCounts.values()]; return { waiting: this.awaitingRoom.size, answered: counts.reduce((a, c) => Math.max(a, c.n), 0), held: counts.reduce((a, c) => a + c.held, 0) } }
      const until = Date.now() + wait
      let now = look()
      while (after !== undefined && JSON.stringify(now) === after && Date.now() < until) { await new Promise((r) => setTimeout(r, 5)); now = look() }
      return Response.json(now)
    }
    return super.fetch(request)
  }
}
const objectOf = (name) => { const id = Actor.idFor(Tap)({ name }); return { name: id.actor + "/" + id.key, key: id.key } }
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname.startsWith("/key/")) return new Response(objectOf(decodeURIComponent(url.pathname.slice("/key/".length))).key)
    if (url.pathname.startsWith("/peek/")) {
      const object = objectOf(decodeURIComponent(url.pathname.slice("/peek/".length))).name
      return env.SHEM.get(env.SHEM.idFromName(object)).fetch("https://shem/peek", { method: "POST", body: await request.text() })
    }
    // (the call's caller going away: Miniflare's server does not notice a disconnect while a handler runs, so the
    // function's route is given a request whose signal aborts at the caller's "close" line, or with its own request's, as the runtime aborts a
    // deployed Worker's request's signal when its client goes; see test/ticket4-abort.mjs)
    if (url.pathname === "/drive") {
      const ac = new AbortController()
      const decoder = new TextDecoder()
      const { readable, writable } = new TransformStream({ transform: (chunk, c) => { if (decoder.decode(chunk).includes('"op":"close"')) ac.abort(); else c.enqueue(chunk) } })
      request.body.pipeTo(writable).catch(() => {})
      return hosted.worker.fetch(new Request("https://shem/fn/hbdrivecf", { method: "POST", body: readable, headers: request.headers, signal: AbortSignal.any([ac.signal, request.signal]), duplex: "half" }), env, ctx)
    }
    return hosted.worker.fetch(request, env, ctx)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-hb-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }, ...(process.env.HB_DEBUG ? { log: new Log(LogLevel.DEBUG) } : {})
})
let failed = false
/** What each check opened that is still open, closed as the check ends, passed or failed: each request aborted, its
 *  body ended, its answer cancelled. (Miniflare's dispose closes its dispatcher, which waits for every request still in
 *  flight: a check that failed with a stream open, its runtime gone, left the test waiting for ever.) */
const opened = new Set()
const closeOpened = () => { for (const close of opened) { try { close() } catch {} } opened.clear() }
/** `p`, failing with `what` once `ms` have passed: every wait here ends, and a hang reads as a failure. */
const within = (ms, what, p) => {
  let timer
  return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: not within ${ms / 1000} s`)), ms) })]).finally(() => clearTimeout(timer))
}
/** Miniflare disposed, within 60 s (a failure, not a hang, should it never finish). */
const teardown = async () => {
  closeOpened()
  try { await within(60_000, "Miniflare's dispose", mf.dispose()) } catch (e) { failed = true; console.log(`not ok - teardown\n  ${e?.message ?? e}`) }
}
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 30).join("\n  ")}`) }
  finally { closeOpened() }
}
const post = async (path, body = "{}", ms = 60_000) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
  return { status: r.status, text: await r.text() }
}
/** What the actor's object answers \`/peek\`: at once, or (\`after\`, what was last heard) once that has changed, or
 *  \`wait\` ms have passed. */
const peek = async (name, after, wait = 1_000) => JSON.parse((await post(`/peek/${encodeURIComponent(name)}`, JSON.stringify(after === undefined ? {} : { after: JSON.stringify(after), wait }))).text)
/** Wait until the actor's object says \`ok\` of what it answers \`/peek\` (a handshake on its state: each answer comes
 *  as it changes; within 30 s). */
const until = async (name, ok, what) => {
  const deadline = Date.now() + 30_000
  let p = await peek(name)
  for (;;) {
    if (ok(p)) return p
    if (Date.now() > deadline) throw new Error(`${what}: never (last ${JSON.stringify(p)})`)
    p = await peek(name, p)
  }
}
/** A pour opened by one function call, its commands the call's request body (NDJSON) and each answered with a line;
 *  started with its first read. */
const open = async (name, first, size) => {
  const encoder = new TextEncoder()
  let feed
  const gone = new AbortController()
  const body = new ReadableStream({ start: (c) => { feed = c } })
  feed.enqueue(encoder.encode(JSON.stringify({ argument: { name, first, size } }) + "\n"))
  const response = await mf.dispatchFetch("http://shem/drive", { method: "POST", body, duplex: "half", headers: { "content-type": "application/x-ndjson" }, signal: AbortSignal.any([AbortSignal.timeout(120_000), gone.signal]) })
  assert.equal(response.status, 200)
  const reader = response.body.getReader()
  opened.add(() => { try { feed.close() } catch {} void reader.cancel().catch(() => {}); gone.abort() })
  const decoder = new TextDecoder()
  let buffer = ""
  const line = async () => {
    for (;;) {
      const i = buffer.indexOf("\n")
      if (i >= 0) { const l = buffer.slice(0, i); buffer = buffer.slice(i + 1); return JSON.parse(l) }
      const { value, done } = await reader.read()
      if (done) throw new Error(`the call ended: ${buffer}`)
      buffer += decoder.decode(value, { stream: true })
    }
  }
  const cmd = async (c) => {
    feed.enqueue(encoder.encode(JSON.stringify({ element: { n: 0, count: 0, size: 0, ...c } }) + "\n"))
    assert.deepEqual(await line(), { element: "done" })
  }
  const s = {
    read: (n = 1) => cmd({ op: "read", n }),
    send: (count, size) => cmd({ op: "send", count, size }),
    close: async () => { feed.enqueue(encoder.encode(JSON.stringify({ element: { op: "close", n: 0, count: 0, size: 0 } }) + "\n")); await reader.cancel().catch(() => {}); gone.abort() },
    answer: Promise.resolve()
  }
  await s.read()
  return s
}
const waits = (name, answered, what) => until(name, (p) => p.waiting > 0, `${what}: the turn waits for room`).then((p) => assert.equal(p.answered, answered, `${what}: applied while it should wait`))
const applied = (name, answered, what) => until(name, (p) => p.waiting === 0 && p.answered === answered, `${what}: the turn is applied`)
const saved = console.error
try {
  if (!process.env.HB_DEBUG) console.error = () => {}
  await check("CF-HB1 an actor's turn waits while its caller holds 10,000 elements unread, and is applied once the caller reads (a turn of 2 once there is room for both)", async () => {
    const s = await open("bound", 10_001, 1)
    await applied("bound", 10_001, "the first turn")
    await s.send(1, 1)
    await waits("bound", 10_001, "a turn that would leave its caller holding 10,001")
    const key = (await post("/key/bound")).text
    assert.equal((await post(`/hbtapcf/${encodeURIComponent(key)}/ping`, "")).text, '"pong"', "the actor's other messages go on meanwhile")
    await s.read()
    await applied("bound", 10_002, "once its caller reads one")
    await s.send(2, 1)
    await s.read()
    await waits("bound", 10_002, "a turn of 2 while its caller holds 9,999")
    await s.read()
    await applied("bound", 10_004, "once there is room for both")
    await s.close(); await s.answer
  })
  await check("CF-HB2 a whole turn, and a single element, is admitted where nothing is held", async () => {
    const s = await open("whole", 12_001, 1)
    await applied("whole", 12_001, "a turn of 12,001")
    await s.send(1, 1)
    await s.read(2_000)
    await waits("whole", 12_001, "the next, while its caller holds 10,000")
    await s.read()
    await applied("whole", 12_002, "at 9,999")
    await s.close(); await s.answer
    const big = await open("big", 2, 9_000_000)
    await applied("big", 2, "a turn of 18,000,000 characters")
    await big.send(1, 1)
    await waits("big", 2, "the next, while an element longer than 8,000,000 characters is held")
    await big.read()
    await applied("big", 3, "once it is read")
    await big.close(); await big.answer
  })
  await check("CF-HB3 the 8,000,000-character bound", async () => {
    const s = await open("chars", 2, 5_000_000)
    await s.send(1, 2_999_990)
    await applied("chars", 3, "5,000,002 + 2,999,992 characters")
    await s.send(1, 7)
    await waits("chars", 3, "a turn past 8,000,000 characters by 3")
    await s.read()
    await applied("chars", 4, "once its caller reads")
    await s.close(); await s.answer
  })
  await check("CF-HB4 a caller that goes away releases the actor at once", async () => {
    const s = await open("away", 10_001, 1)
    await s.send(1, 1)
    await waits("away", 10_001, "the turn")
    await s.close(); await s.answer
    await until("away", (p) => p.waiting === 0 && p.held === 0, "the actor let go of once its caller went away")
    const t = await open("away", 3, 1)
    await t.read(2)
    await t.send(1, 1)
    await t.read()
    await t.close(); await t.answer
  })
  // (a client over the Worker's HTTP route: `Http.handler` takes an element from the call only as the answer's body is
  // read, and the Worker's port acknowledges only what it took, so a client that does not read holds the actor back;
  // before, the handler took every element as it came, and the turn was applied at once)
  await check("CF-HB5 a client over HTTP that does not read holds the actor's turn back, and lets it go on as it reads", async () => {
    const key = (await post("/key/http")).text
    const encoder = new TextEncoder()
    let feed
    const body = new ReadableStream({ start: (c) => { feed = c } })
    feed.enqueue(encoder.encode(JSON.stringify({ argument: { first: 40, size: 1_000_000 } }) + "\n"))
    const gone = new AbortController()
    const response = await mf.dispatchFetch(`http://shem/hbtapcf/${encodeURIComponent(key)}/pour`, { method: "POST", body, duplex: "half", headers: { "content-type": "application/x-ndjson" }, signal: AbortSignal.any([AbortSignal.timeout(120_000), gone.signal]) })
    assert.equal(response.status, 200)
    // (its body locked at once, though read only below: Miniflare's \`dispatchFetch\` wraps undici's response in one of
    // its own and drops it, and undici cancels the body of a response it finds garbage-collected unless the body is
    // locked, which closed the connection, so the Worker heard its client disconnect and let the actor go: a failure
    // whenever a garbage collection came while the client was not reading, about 1 run in 6 under load)
    const reader = response.body.getReader()
    opened.add(() => { try { feed.close() } catch {} void reader.cancel().catch(() => {}); gone.abort() })
    await applied("http", 40, "a turn of 40,000,000 characters, whole")
    // (the Worker has taken all it will take: what its object holds for it does not change for a second)
    for (let p = await peek("http"); ;) { const q = await peek("http", p); if (q.held === p.held) break; p = q }
    feed.enqueue(encoder.encode(JSON.stringify({ element: { count: 1, size: 1 } }) + "\n"))
    const p = await until("http", (q) => q.waiting > 0 || q.answered === 41, "the turn waits, or is applied")
    assert.ok(p.waiting > 0, `the turn waits while the client reads nothing (held ${p.held})`)
    // (the client reads, until it has the turn's element, the one of 1 character: so the turn has been applied)
    const decoder = new TextDecoder()
    for (let tail = ""; ;) {
      const { value, done } = await reader.read()
      if (done) throw new Error(`the answer ended before the turn's element: ${tail.slice(-200)}`)
      tail = (tail + decoder.decode(value, { stream: true })).slice(-64)
      if (tail.includes('{"element":"x"}')) break
    }
    await applied("http", 41, "once the client reads")
    await reader.cancel().catch(() => {})
    try { feed.close() } catch {}
  })
} finally { console.error = saved; await teardown(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
