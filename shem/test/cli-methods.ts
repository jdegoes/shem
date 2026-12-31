// The method list (ticket 459) on a real `shem dev` SQLite application the test starts (test/cli-app-actors.ts, its
// store in this test's folder): the route `GET /<actor>?methods`, `shem methods <actor> --url`, and the `methods` tool
// of `shem mcp --url`, each answering the module's definitions' methods (`methodsBody`, as `shem list <actor> --json`
// prints them) with no actor made or changed; then the command against routers that refuse it (inspection off, 403;
// a Shem from before the method list, 200 with a listing; another 405) and against nothing listening. Every process
// started is stopped at the end (test/children.ts), and each wait is on the process's own output, not on time.
// Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import type { ChildProcess } from "node:child_process"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { Effect, Layer, Scope } from "effect"
import { Http, ShemProvider } from "../src/shem/index.js"
import { describeActor, methodsBody } from "../src/shem/internal/openapi.js"
import { jsonSignatureText } from "../src/shem/cli/list.js"
import { capturedPromise as run, type Captured } from "./cli-capture.js"
import { runWithChildren, type Spawn } from "./children.js"
import { Counter, Ticker } from "./cli-app-actors.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("cli-methods")

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const actorsApp = join(root, "dist", "test", "cli-app-actors.js")
const dir = tempDir(join(root, ".cli-methods-test-"))
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const env = { PATH: process.env.PATH ?? "", SHEM_ACTORS_DB: join(dir, "dev.db") }

const expect = (got: Captured, want: { code: number; out?: ReadonlyArray<string>; err?: RegExp }, what: string) => {
  assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
  if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
  if (want.err !== undefined) assert.match(got.err.join("\n"), want.err, `${what}: stderr`)
}
/** A process's output, and a latch per wait: `until(test)` resolves once what it wrote passes `test`, or rejects
 *  when it ends first. */
const watched = (child: ChildProcess) => {
  let out = "", err = "", ended = false
  const waiters: Array<() => void> = []
  const wake = () => { for (const w of waiters.splice(0)) w() }
  child.stdout!.on("data", (b) => { out += b; wake() })
  child.stderr!.on("data", (b) => { err += b; wake() })
  const done = new Promise<number>((go) => child.on("close", (code, signal) => { ended = true; wake(); go(code ?? (signal === null ? -1 : 128)) }))
  const until = (what: string, test: () => boolean): Promise<void> => new Promise((go, stop) => {
    const look = () => { if (test()) go(); else if (ended) stop(new Error(`${what}: the process ended first (stderr ${err})`)); else waiters.push(look) }
    look()
  })
  return { out: () => out, err: () => err, until, done }
}
/** bin/shem.mjs in a process of its own, to its end. */
const shem = async (spawn: Spawn, args: ReadonlyArray<string>): Promise<Captured> => {
  const child = spawn(process.execPath, [bin, ...args], { cwd: root, env })
  child.stdin!.end()
  const w = watched(child)
  const code = await w.done
  return { code, out: lines(w.out()), err: lines(w.err()) }
}

/** A `shem mcp` process and an MCP client's side of it (JSON-RPC lines on its stdin and stdout). */
const mcpSession = async (spawn: Spawn, args: ReadonlyArray<string>) => {
  const child = spawn(process.execPath, [bin, "mcp", ...args], { cwd: root, env })
  const w = watched(child)
  let next = 1
  const answers = () => lines(w.out()).flatMap((l) => { try { return [JSON.parse(l) as { id?: number; result?: any; error?: unknown }] } catch { return [] } })
  const request = async (method: string, params?: unknown) => {
    const id = next++
    child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) })}\n`)
    await w.until(`${method}'s answer`, () => answers().some((a) => a.id === id))
    return answers().find((a) => a.id === id)!
  }
  const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "cli-methods-test", version: "1" } })
  assert.ok(init.result !== undefined, JSON.stringify(init))
  child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`)
  return { request, close: () => { child.stdin!.end(); return w.done } }
}

/** A router answering every request with `answer` (a Shem router without inspection, an older Shem, another server). */
const serving = async (answer: (request: Request) => Promise<Response>): Promise<{ url: string; server: Server }> => {
  const server = createServer(async (req, res) => {
    const r = await answer(new Request(`http://x${req.url}`, { method: req.method, headers: req.headers as Record<string, string> }))
    res.writeHead(r.status, Object.fromEntries(r.headers))
    res.end(await r.text())
  })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server }
}

const main = async (spawn: Spawn) => {
  // ---------------------------------------------------------------- shem dev on SQLite, its URL from its start line
  const ports = join(dir, "ports.json")
  const dev = spawn(process.execPath, [bin, "dev", "--app", actorsApp, "--port", "0", "--ports-file", ports, "--json"], { cwd: root, env })
  const devOut = watched(dev)
  await devOut.until("dev's start line", () => devOut.out().includes("\n"))
  const url = (JSON.parse(lines(devOut.out())[0]!) as { url: string }).url.replace("0.0.0.0", "127.0.0.1")

  // ---------------------------------------------------------------- MT1 the route
  const before = await (await fetch(`${url}/counter`)).json()
  for (const d of [Counter, Ticker]) {
    const r = await fetch(`${url}/${d.name}?methods`)
    assert.deepEqual([r.status, r.headers.get("cache-control")], [200, "no-store"], `GET /${d.name}?methods`)
    const body = await r.json() as { methods: unknown }
    assert.deepEqual(body, methodsBody(d as never), d.name)
    assert.deepEqual(body.methods, describeActor(d as never).methods, `${d.name}: as list --json prints its methods`)
    const listed = await run(["list", d.name, "--json", "--app", actorsApp])
    assert.deepEqual((JSON.parse(listed.out.join("\n")) as { methods: unknown }).methods, body.methods, `${d.name}: shem list ${d.name} --json`)
  }
  assert.equal((await fetch(`${url}/nosuch?methods`)).status, 404)
  ok("MT1 on shem dev over SQLite, GET /<actor>?methods answers 200 (no-store) with the module's definitions' methods, as shem list <actor> --json prints them, for each actor type; an unknown type is 404")

  // ---------------------------------------------------------------- MT2 the command
  const text = methodsBody(Counter as never).methods.map((m) => `${m.name}${jsonSignatureText(m)}`)
  expect(await shem(spawn, ["methods", "counter", "--url", url]), { code: 0, out: text, err: /^$/ }, "shem methods counter --url")
  assert.deepEqual(text, ["next -> number"], "the counter's one method, as list writes it")
  const json = await shem(spawn, ["methods", "counter", "--json", "--url", url])
  expect(json, { code: 0 }, "--json")
  assert.deepEqual(JSON.parse(json.out.join("\n")), methodsBody(Counter as never))
  expect(await shem(spawn, ["methods", "nosuch", "--url", url]), { code: 2, err: /no actor \\"nosuch\\"/ }, "an unknown type over --url")
  expect(await shem(spawn, ["methods", "nosuch", "--url", url, "--app", actorsApp]), { code: 2, err: /the application has: counter, ticker/ }, "with the module: what it has")
  expect(await shem(spawn, ["methods", "fn/greet", "--url", url]), { code: 2, err: /fn\/greet is a function/ }, "a function")
  expect(await shem(spawn, ["methods", "--url", url]), { code: 2 }, "no actor")
  ok("MT2 shem methods counter --url prints a line per method (name and signature, as list writes it), exit 0; --json the route's body; an unknown type exits 2 (with the module, naming what it has), a function or no actor exits 2")

  // ---------------------------------------------------------------- MT3 the MCP tool
  const session = await mcpSession(spawn, ["--url", url])
  const tools = (await session.request("tools/list")).result.tools as ReadonlyArray<{ name: string; annotations?: { readOnlyHint?: boolean } }>
  const tool = tools.find((t) => t.name === "methods")
  assert.ok(tool !== undefined, `tools: ${tools.map((t) => t.name).join(", ")}`)
  assert.equal(tool.annotations?.readOnlyHint, true, "read-only")
  const called = (await session.request("tools/call", { name: "methods", arguments: { actor: "counter" } })).result
  assert.equal(called.isError, false, JSON.stringify(called))
  assert.deepEqual(called.structuredContent, { status: 200, ...methodsBody(Counter as never) })
  assert.deepEqual(JSON.parse(called.content[0].text), called.structuredContent, "the text content is the structured content")
  const missing = (await session.request("tools/call", { name: "methods", arguments: { actor: "nosuch" } })).result
  assert.deepEqual([missing.isError, missing.structuredContent.status], [true, 404], JSON.stringify(missing))
  const fn = (await session.request("tools/call", { name: "methods", arguments: { actor: "fn/greet" } })).result
  assert.deepEqual([fn.isError, fn.structuredContent.status], [true, 400], JSON.stringify(fn))
  assert.equal(await session.close(), 0)
  ok("MT3 shem mcp --url offers the methods tool, read-only; it answers {status: 200, actor, methods} as the route does; an unknown type is a tool error with status 404, a function 400")

  // ---------------------------------------------------------------- MT4 reading wakes no actor
  const after = await (await fetch(`${url}/counter`)).json()
  assert.deepEqual(after, before, "the listing is as it was: no actor made")
  assert.deepEqual((before as { actors: unknown }).actors, [], "none to begin with")
  const key = encodeURIComponent('arg:{"start":4}')
  assert.equal(await (await fetch(`${url}/counter/${key}/next`, { method: "POST" })).text(), "5")
  const seen = await (await fetch(`${url}/counter/${key}`)).json() as { turn: number; state: unknown }
  for (let i = 0; i < 3; i++) await (await fetch(`${url}/counter?methods`)).json()
  expect(await shem(spawn, ["methods", "counter", "--url", url]), { code: 0 }, "the command again")
  assert.deepEqual(await (await fetch(`${url}/counter/${key}`)).json(), seen, "the actor's turn and state unchanged")
  assert.equal(((await (await fetch(`${url}/counter`)).json()) as { actors: ReadonlyArray<unknown> }).actors.length, 1, "one actor, the one called")
  ok("MT4 reading the method list (the route, the command, the tool) makes no actor, and leaves one made by a call at its turn and state")
  dev.kill("SIGTERM")
  await devOut.done

  // ---------------------------------------------------------------- MT5 routers that refuse it, and none
  const ctx = await Effect.runPromise(Layer.buildWithScope(ShemProvider.memory, Effect.runSync(Scope.make())))
  const off = await Effect.runPromise(Effect.provideContext(Http.handler() as Effect.Effect<Http.Handler, never, any>, ctx) as Effect.Effect<Http.Handler>)
  const closed = await serving(off)
  expect(await shem(spawn, ["methods", "counter", "--url", closed.url]), { code: 4, err: /inspection is not enabled on this server[\s\S]*inspection is off/ }, "inspection off: 403")
  const older = await serving(async () => Response.json({ actor: "counter", actors: [], next: null }))
  expect(await shem(spawn, ["methods", "counter", "--url", older.url]), { code: 5, err: /serves no method list/ }, "an older Shem: its listing")
  const other = await serving(async () => new Response("no", { status: 405 }))
  expect(await shem(spawn, ["methods", "counter", "--url", other.url]), { code: 1, err: /not as a Shem router answers it/ }, "another server's 405")
  for (const s of [closed, older, other]) await new Promise((go) => s.server.close(go))
  expect(await shem(spawn, ["methods", "counter", "--url", closed.url]), { code: 3 }, "nothing listening")
  ok("MT5 over --url a router without inspection (403) exits 4 with its body and the hint; a Shem from before the method list (its listing's 200) exits 5; another server's 405 exits 1; nothing listening exits 3")
}
runWithChildren(main)
