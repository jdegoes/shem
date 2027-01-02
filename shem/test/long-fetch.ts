// Shem's own long-lived requests outlive Node fetch's time limits (tickets 562 to 564). Node's global `fetch` is
// undici's, whose defaults cut an answer whose headers take 300 s and a body silent for 300 s. Shem sends what may last
// through `longFetch` (internal/fetch.ts), one dispatcher with neither limit. The checks don't wait 300 s: the seam
// test/short-fetch-limits.mjs shortens undici's global limits to LIMIT ms, in this process and in the processes it
// starts, so a request sent with undici's defaults is cut within the test, as on main before the fix, while one sent
// through `longFetch` is not. A late answer comes at LATE ms and a quiet stream stays quiet for QUIET ms, each several
// limits. Each check prints `ok - <name>`.
//
// - LF0 Node's own `fetch` honours an npm undici `Agent` as its dispatcher, as `longFetch` needs.
// - LF1 the seam: with the global limits shortened, plain `fetch` is cut on a late answer (UND_ERR_HEADERS_TIMEOUT)
//   and on a silent body (UND_ERR_BODY_TIMEOUT); `longFetch` gets both whole.
// - LF2 `longFetch` still ends when its caller aborts, and a server that closes the connection is still a failure.
// - LF3 (564) through `shem dev`'s front, a call whose answer starts late is answered.
// - LF4 (564) through `shem dev`'s front, `?events` outlives a quiet spell: an event after it still arrives.
import assert from "node:assert/strict"
import { type ChildProcess } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer, type Server, type ServerResponse } from "node:http"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { Cause, Effect, Exit, Layer, Schema } from "effect"
import { Agent, setGlobalDispatcher } from "undici"
import * as Ch from "effect/Channel"
import { Actor, Fn, Http, ShemProvider } from "../src/shem/index.js"
import { LIMITS, longFetch } from "../src/shem/internal/fetch.js"
import { longFetch as nodeFetch } from "../src/shem/node.js"
import { runWithChildren, type Spawn } from "./children.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
// (undici checks its limits on a coarse timer, about once a second, so a request over its limit is cut within about
// 1 s: LATE and QUIET are well past that)
const LIMIT = 300, LATE = 2500, QUIET = 2500
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const seam = pathToFileURL(join(root, "test", "short-fetch-limits.mjs")).href
const dir = tempDir(join(root, ".long-fetch-test-"))
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const codeOf = (e: unknown): string => String((e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message)
/** A longFetch answer, its body read whole, or a failure that says it was cut. */
const whole = (url: string) => longFetch(url).then((r) => r.text()).catch((e) => { throw new Error(`longFetch ${new URL(url).pathname} was cut: ${codeOf(e)}`) })

// this process's own requests, as a test's: undici's global limits shortened (the seam, in-process)
const short = new Agent({ headersTimeout: LIMIT, bodyTimeout: LIMIT })
setGlobalDispatcher(short)
// (the test's own reads of `shem dev` go through a dispatcher of its own without limits: only the front is judged)
const reader = new Agent({ headersTimeout: 0, bodyTimeout: 0 })
const read = (url: string, init: RequestInit = {}) => fetch(url, { ...init, dispatcher: reader } as RequestInit)

/** A server: `/late` answers at LATE ms; `/quiet` sends a line, is silent for QUIET ms, then ends; `/close` destroys
 *  the connection unanswered; `/hang` never answers. */
const listen = async (): Promise<{ url: string; server: Server }> => {
  const server = createServer((q, r) => {
    if (q.url === "/late") setTimeout(() => r.end("late"), LATE)
    else if (q.url === "/quiet") { r.writeHead(200); r.write("first\n"); setTimeout(() => r.end("last\n"), QUIET) }
    else if (q.url === "/close") q.socket.destroy()
  })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, server }
}

/** LF0: `longFetch` gives Node's own global `fetch` (its bundled undici, not the npm package's `fetch`) an `Agent` of
 *  the npm package, core's dependency. That fetch honours it: an npm `Agent` with short limits cuts a late answer
 *  while the global dispatcher has none, and one with none gets it while the global one has short limits. */
const honoured = async () => {
  const { url, server } = await listen()
  try {
    const npm = await import("undici")
    assert.notEqual(fetch, npm.fetch, "the global fetch is Node's own, not the npm package's")
    setGlobalDispatcher(reader)
    try {
      await assert.rejects(fetch(`${url}/late`, { dispatcher: new Agent({ headersTimeout: LIMIT, bodyTimeout: LIMIT }) } as RequestInit),
        (e) => codeOf(e) === "UND_ERR_HEADERS_TIMEOUT", "Node's fetch with a short npm Agent as its dispatcher was not cut: it used its own")
    } finally { setGlobalDispatcher(short) }
    assert.equal(await (await read(`${url}/late`)).text(), "late", "Node's fetch with an npm Agent of no limits, under short global ones")
  } finally { server.close() }
  console.log(`# Node's own fetch is undici ${process.versions.undici}; the npm package's is ${(JSON.parse(readFileSync(join(root, "node_modules", "undici", "package.json"), "utf8")) as { version: string }).version}`)
  ok("LF0 Node's own fetch, not the npm package's, honours an Agent of the npm undici as its dispatcher, both ways")
}

const seamAndLongFetch = async () => {
  const { url, server } = await listen()
  try {
    await assert.rejects(fetch(`${url}/late`), (e) => codeOf(e) === "UND_ERR_HEADERS_TIMEOUT", "plain fetch, a late answer")
    await assert.rejects((await fetch(`${url}/quiet`)).text(), (e) => codeOf(e) === "UND_ERR_BODY_TIMEOUT", "plain fetch, a silent body")
    assert.equal(await whole(`${url}/late`), "late")
    assert.equal(await whole(`${url}/quiet`), "first\nlast\n")
    // (its own dispatcher's limits, which the shortened global ones do not show: none)
    assert.deepEqual(LIMITS, { headersTimeout: 0, bodyTimeout: 0 }, "longFetch's dispatcher has no limit of its own")
    ok(`LF1 with undici's limits shortened to ${LIMIT} ms, plain fetch is cut on an answer ${LATE} ms late and a body silent ${QUIET} ms; longFetch gets both whole`)

    const aborted = new AbortController()
    const hung = longFetch(`${url}/hang`, { signal: aborted.signal })
    aborted.abort()
    await assert.rejects(hung, (e) => (e as Error).name === "AbortError", "an aborted longFetch")
    await assert.rejects(longFetch(`${url}/close`), (e) => (e as Error).message === "fetch failed", "a connection closed unanswered")
    ok("LF2 longFetch ends when its caller aborts, and a server that closes the connection unanswered still fails it")
  } finally { server.closeAllConnections(); server.close() }
}

// ---------------------------------------------------------------- shem dev's front (ticket 564)
const shem = pathToFileURL(join(root, "dist", "src", "shem", "index.js")).href
const cli = pathToFileURL(join(root, "dist", "src", "shem", "Cli.js")).href
const appModule = `import { Effect, Layer, Schema } from "effect"
import { Actor, Call, Fn, Method, ShemProvider, Timer } from ${JSON.stringify(shem)}
import * as Cli from ${JSON.stringify(cli)}
const Slow = Fn.define("slow", { argument: { n: Schema.Number }, result: Schema.Number })
const slow = Fn.implement(Slow)(({ n }) => Effect.as(Effect.sleep(${LATE}), n + 1))
const Tick = Actor.define("tick", { make: { n: Schema.Number }, methods: { next: { result: Schema.Number } } })
const tick = Actor.implement(Tick)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.n }) },
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }
})
// (a stream silent for QUIET ms between its two elements)
const Watcher = Actor.define("watcher", { methods: { watch: { emits: Schema.Number } } })
const watcher = Actor.implement(Watcher)({
  methods: {
    watch: Method.implement(Watcher.methods.watch)({
      calls: { nap: Call.one(Timer.Sleep) },
      on: {
        start: ({ emit, request }) => [emit(1), request.nap({ millis: ${QUIET} })],
        response: { nap: ({ emit, succeed }) => [emit(2), succeed()] }
      }
    })
  }
})
export default Cli.app([Slow, Tick, Watcher], Layer.mergeAll(slow, ShemProvider.host(tick), ShemProvider.host(watcher)).pipe(Layer.provideMerge(ShemProvider.memory)))
`
const tickKey = encodeURIComponent(`arg:${JSON.stringify({ n: 41 })}`)
interface Dev { readonly child: ChildProcess; readonly url: string; readonly err: () => string }
/** The app's package folder, written. */
const appPackage = () => {
  const pkg = join(dir, "app")
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(pkg, "app.mjs"), appModule)
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ type: "module", shem: { app: "app.mjs" } }))
  return pkg
}
const devIn = async (spawn: Spawn): Promise<Dev> => {
  const pkg = appPackage()
  const ports = join(dir, "ports.json")
  const child = spawn(process.execPath, [bin, "dev", "--port", "0", "--ports-file", ports, "--json"], {
    cwd: pkg, env: { PATH: process.env.PATH ?? "", NODE_OPTIONS: `--import ${seam}`, SHEM_TEST_FETCH_LIMIT_MS: String(LIMIT) }
  })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  let exited = false
  child.on("close", () => { exited = true })
  // (its start object, then its ports file naming the same URL: the front listening)
  while (!out.includes("\n")) { if (exited) throw new Error(`dev did not start: ${err}`); await sleep(25) }
  const url = (JSON.parse(out.split("\n")[0]!) as { url: string }).url
  for (;;) { try { if ((JSON.parse(readFileSync(ports, "utf8")) as { url: string }).url === url) break } catch {} if (exited) throw new Error(`dev ended: ${err}`); await sleep(25) }
  return { child, url, err: () => err }
}

const throughTheFront = async (spawn: Spawn) => {
  const dev = await devIn(spawn)
  const late = await read(`${dev.url}/fn/slow`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ n: 1 }) })
    .catch((e) => { throw new Error(`a call answered ${LATE} ms late, through the front, was cut: ${codeOf(e)}`) })
  assert.deepEqual([late.status, await late.text()], [200, "2"], `a call answered ${LATE} ms late, through the front (dev's stderr: ${dev.err().slice(-400)})`)
  ok(`LF3 through shem dev's front, with undici's limits shortened to ${LIMIT} ms there, a call whose answer starts ${LATE} ms late is answered`)

  // (`shem serve` answers `?events` at once, its headers and no body, then is silent until an event: quiet for QUIET ms
  // from then, no call made, then one call, whose delivery the stream must still carry)
  const events = await read(`${dev.url}/?events`)
  assert.equal(events.status, 200, `?events through the front: ${events.status} (dev's stderr: ${dev.err().slice(-400)})`)
  const lines = events.body!.pipeThrough(new TextDecoderStream()).getReader()
  await sleep(QUIET)
  const next = await read(`${dev.url}/tick/${tickKey}/next`, { method: "POST" })
  assert.deepEqual([next.status, await next.text()], [200, "42"], "the call after the quiet")
  let text = ""
  while (!text.includes(`"actor":"tick"`)) {
    const got = await lines.read().catch((e) => { throw new Error(`?events through the front ended after a quiet ${QUIET} ms: ${codeOf(e)} (after ${JSON.stringify(text.slice(-200))}; dev's stderr: ${dev.err().slice(-400)})`) })
    if (got.done) throw new Error(`?events through the front ended after a quiet ${QUIET} ms (after ${JSON.stringify(text.slice(-200))})`)
    text += got.value
  }
  await lines.cancel()
  ok(`LF4 through shem dev's front, ?events outlives ${QUIET} ms of quiet (undici's limits ${LIMIT} ms there): the next call's delivery arrives on it`)
}

// ---------------------------------------------------------------- the CLI's --url requests (ticket 562)
/** `shem serve` of the app, on its own (undici's limits are the CLI's to hit, not the server's). */
const serveIn = async (spawn: Spawn): Promise<Dev> => {
  const pkg = appPackage()
  const ports = join(dir, "serve-ports.json")
  const child = spawn(process.execPath, [bin, "serve", "--port", "0", "--ports-file", ports, "--app", join(pkg, "app.mjs")], { cwd: pkg, env: { PATH: process.env.PATH ?? "" } })
  let err = ""
  child.stderr!.on("data", (b) => { err += b })
  let exited = false
  child.on("close", () => { exited = true })
  for (;;) { try { const { url } = JSON.parse(readFileSync(ports, "utf8")) as { url: string }; if (url) return { child, url, err: () => err } } catch {} if (exited) throw new Error(`serve ended: ${err}`); await sleep(25) }
}
/** bin/shem.mjs with undici's limits shortened to LIMIT ms in it (the seam), to its end. */
const shemRun = (spawn: Spawn, args: ReadonlyArray<string>) => new Promise<{ code: number; out: string; err: string }>((done) => {
  const child = spawn(process.execPath, [bin, ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", NODE_OPTIONS: `--import ${seam}`, SHEM_TEST_FETCH_LIMIT_MS: String(LIMIT) } })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  child.stdin!.end()
  child.on("close", (code) => done({ code: code ?? -1, out, err }))
})

const theCli = async (spawn: Spawn) => {
  const serve = await serveIn(spawn)
  const late = await shemRun(spawn, ["call", "fn/slow", JSON.stringify({ n: 1 }), "--url", serve.url])
  assert.deepEqual([late.code, late.out.trim()], [0, "2"], `shem call --url, answered ${LATE} ms late (stderr ${JSON.stringify(late.err.slice(-300))})`)
  ok(`LF5 with undici's limits shortened to ${LIMIT} ms in the CLI, shem call --url on a call whose answer starts ${LATE} ms late prints its result`)

  serve.child.kill("SIGTERM")

  // (`?events` as a quiet application serves it: its headers at once, then nothing until an event. The server is the
  // test's, so the quiet spell starts when the CLI's request has arrived, whatever its start-up took)
  let arrived: (r: ServerResponse) => void = () => undefined
  const events = createServer((q, r) => {
    if (!q.url!.includes("events")) { r.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "no route" })); return }
    r.writeHead(200, { "content-type": "application/x-ndjson" })
    r.flushHeaders()
    arrived(r)
  })
  await new Promise<void>((go) => events.listen(0, "127.0.0.1", go))
  const at = `http://127.0.0.1:${(events.address() as { port: number }).port}`
  const next = () => new Promise<ServerResponse>((go) => { arrived = go })
  try {
    const opened = next()
    const got = shemRun(spawn, ["events", "--limit", "1", "--url", at])
    const r = await opened
    await sleep(QUIET)
    r.write(`${JSON.stringify({ at: new Date().toISOString(), actor: "tick", key: "", wire: "invoke", method: "next" })}\n`)
    const done = await got
    assert.equal(done.code, 0, `shem events --url after a quiet ${QUIET} ms: exit ${done.code} (stderr ${JSON.stringify(done.err.slice(-300))})`)
    assert.match(done.out, /"actor":"tick"/, "the event after the quiet")
    ok(`LF6 with undici's limits shortened to ${LIMIT} ms in the CLI, shem events --url outlives ${QUIET} ms of quiet and prints the next event`)

    // (a server that closes the connection: still lost, exit 3)
    const again = next()
    const lost = shemRun(spawn, ["events", "--url", at])
    ;(await again).socket!.destroy()
    const gone = await lost
    assert.equal(gone.code, 3, `shem events --url, its connection closed: exit ${gone.code} (stderr ${JSON.stringify(gone.err.slice(-300))})`)
    assert.match(gone.err, /was lost/, "reported lost")
    ok("LF7 shem events --url whose server closes the connection while it waits is still reported lost (exit 3)")
  } finally { events.closeAllConnections(); events.close() }
}

// ---------------------------------------------------------------- Http.provider's calls (ticket 563)
// (the definitions the served app implements, and a client of them in this process, whose global limits are the
// seam's, LIMIT ms)
const SlowDef = Fn.define("slow", { argument: { n: Schema.Number }, result: Schema.Number })
const WatcherDef = Actor.define("watcher", { methods: { watch: { emits: Schema.Number } } })
const clientOf = (url: string) => ShemProvider.remote({ actors: [WatcherDef], functions: [SlowDef] }).pipe(Layer.provideMerge(Http.provider(url, { fetch: nodeFetch })))
const viaProvider = <A, E>(url: string, e: Effect.Effect<A, E, any>) => Effect.runPromiseExit(Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(clientOf(url))
  return yield* Effect.provide(e, ctx)
})) as Effect.Effect<A, E>)

const theProvider = async (spawn: Spawn) => {
  const serve = await serveIn(spawn)
  const late = await viaProvider(serve.url, Fn.client(SlowDef)({ n: 1 }))
  assert.ok(Exit.isSuccess(late) && late.value === 2, `Http.provider with longFetch, a call answered ${LATE} ms late: ${Exit.isSuccess(late) ? late.value : Cause.pretty(late.cause).split("\n")[0]}`)
  ok(`LF8 with undici's limits shortened to ${LIMIT} ms, an Http.provider call with shem/node's longFetch whose answer starts ${LATE} ms late gets its result`)

  const quiet = await viaProvider(serve.url, Ch.runCollect(Actor.client(WatcherDef)().watch()))
  assert.ok(Exit.isSuccess(quiet) && JSON.stringify(quiet.value) === "[1,2]", `Http.provider, a stream silent ${QUIET} ms: ${Exit.isSuccess(quiet) ? JSON.stringify(quiet.value) : Cause.pretty(quiet.cause).split("\n")[0]}`)
  ok(`LF9 with undici's limits shortened to ${LIMIT} ms, an Http.provider call with shem/node's longFetch whose stream is silent ${QUIET} ms between elements hears both, then its end`)

  const timed = await viaProvider(serve.url, Effect.timeout(Fn.client(SlowDef)({ n: 1 }), "500 millis"))
  assert.ok(Exit.isFailure(timed) && Cause.pretty(timed.cause).includes("Timeout"), `the caller's timeout: ${Exit.isSuccess(timed) ? "it answered" : Cause.pretty(timed.cause).split("\n")[0]}`)
  serve.child.kill("SIGTERM")
  // (a server that closes every connection unanswered)
  const closing = createServer((q) => { q.socket.destroy() })
  await new Promise<void>((go) => closing.listen(0, "127.0.0.1", go))
  try {
    const lost = await viaProvider(`http://127.0.0.1:${(closing.address() as { port: number }).port}`, Fn.client(SlowDef)({ n: 1 }))
    assert.ok(Exit.isFailure(lost) && Cause.pretty(lost.cause).includes("Unavailable"), `a closed connection: ${Exit.isSuccess(lost) ? "it answered" : Cause.pretty(lost.cause).split("\n")[0]}`)
  } finally { closing.close() }
  ok("LF10 an Http.provider call still ends at its caller's timeout, and a connection closed unanswered is still Unavailable")
}

runWithChildren(async (spawn) => {
  await honoured()
  await seamAndLongFetch()
  await throughTheFront(spawn)
  await theCli(spawn)
  await theProvider(spawn)
})
