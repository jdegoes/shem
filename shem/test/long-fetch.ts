// Shem's own long-lived requests outlive Node fetch's time limits (tickets 562 to 564). Node's global `fetch` is
// undici's, whose defaults cut an answer whose headers take 300 s and a body silent for 300 s. Shem sends what may last
// through `longFetch` (internal/fetch.ts), one dispatcher with neither limit. The checks don't wait 300 s: the seam
// test/short-fetch-limits.mjs shortens undici's global limits to LIMIT ms, in this process and in the processes it
// starts, so a request sent with undici's defaults is cut within the test, as on main before the fix, while one sent
// through `longFetch` is not. A late answer comes at LATE ms and a quiet stream stays quiet for QUIET ms, each several
// limits. Each check prints `ok - <name>`.
//
// - LF1 the seam: with the global limits shortened, plain `fetch` is cut on a late answer (UND_ERR_HEADERS_TIMEOUT)
//   and on a silent body (UND_ERR_BODY_TIMEOUT); `longFetch` gets both whole.
// - LF2 `longFetch` still ends when its caller aborts, and a server that closes the connection is still a failure.
// - LF3 (564) through `shem dev`'s front, a call whose answer starts late is answered.
// - LF4 (564) through `shem dev`'s front, `?events` outlives a quiet spell: an event after it still arrives.
import assert from "node:assert/strict"
import { type ChildProcess } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { Agent, setGlobalDispatcher } from "undici"
import { LIMITS, longFetch } from "../src/shem/internal/fetch.js"
import { runWithChildren, type Spawn } from "./children.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const LIMIT = 300, LATE = 1200, QUIET = 1200
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const seam = pathToFileURL(join(root, "test", "short-fetch-limits.mjs")).href
const dir = tempDir(join(root, ".long-fetch-test-"))
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const codeOf = (e: unknown): string => String((e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message)
/** A longFetch answer, its body read whole, or a failure that says it was cut. */
const whole = (url: string) => longFetch(url).then((r) => r.text()).catch((e) => { throw new Error(`longFetch ${new URL(url).pathname} was cut: ${codeOf(e)}`) })

// this process's own requests, as a test's: undici's global limits shortened (the seam, in-process)
setGlobalDispatcher(new Agent({ headersTimeout: LIMIT, bodyTimeout: LIMIT }))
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
import { Actor, Fn, ShemProvider } from ${JSON.stringify(shem)}
import * as Cli from ${JSON.stringify(cli)}
const Slow = Fn.define("slow", { argument: { n: Schema.Number }, result: Schema.Number })
const slow = Fn.implement(Slow)(({ n }) => Effect.as(Effect.sleep(${LATE}), n + 1))
const Tick = Actor.define("tick", { make: { n: Schema.Number }, methods: { next: { result: Schema.Number } } })
const tick = Actor.implement(Tick)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.n }) },
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }
})
export default Cli.app([Slow, Tick], Layer.mergeAll(slow, ShemProvider.host(tick)).pipe(Layer.provideMerge(ShemProvider.memory)))
`
const tickKey = encodeURIComponent(`arg:${JSON.stringify({ n: 41 })}`)
interface Dev { readonly child: ChildProcess; readonly url: string; readonly err: () => string }
const devIn = async (spawn: Spawn): Promise<Dev> => {
  const pkg = join(dir, "app")
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(pkg, "app.mjs"), appModule)
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ type: "module", shem: { app: "app.mjs" } }))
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

  // (an idle `?events` sends nothing, its headers included, until its first event: its answer starts late, and then its
  // body is silent, each past the front's shortened limits. Quiet for QUIET ms, no call made; then one call, whose
  // delivery the stream must still carry)
  const answer = read(`${dev.url}/?events`)
  answer.catch(() => undefined)
  await sleep(QUIET)
  const next = await read(`${dev.url}/tick/${tickKey}/next`, { method: "POST" })
  assert.deepEqual([next.status, await next.text()], [200, "42"], "the call after the quiet")
  const events = await answer
  assert.equal(events.status, 200, `?events through the front, after a quiet ${QUIET} ms: ${events.status} (dev's stderr: ${dev.err().slice(-400)})`)
  const lines = events.body!.pipeThrough(new TextDecoderStream()).getReader()
  let text = ""
  while (!text.includes(`"actor":"tick"`)) {
    const got = await lines.read().catch((e) => { throw new Error(`?events through the front ended after a quiet ${QUIET} ms: ${codeOf(e)} (after ${JSON.stringify(text.slice(-200))}; dev's stderr: ${dev.err().slice(-400)})`) })
    if (got.done) throw new Error(`?events through the front ended after a quiet ${QUIET} ms (after ${JSON.stringify(text.slice(-200))})`)
    text += got.value
  }
  await lines.cancel()
  ok(`LF4 through shem dev's front, ?events outlives ${QUIET} ms of quiet (undici's limits ${LIMIT} ms there): the next call's delivery arrives on it`)
}

runWithChildren(async (spawn) => {
  await seamAndLongFetch()
  await throughTheFront(spawn)
})
