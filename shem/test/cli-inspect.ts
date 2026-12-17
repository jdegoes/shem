// `shem inspect <actor> <key>` (ticket 66, decision 495) and its route, `GET /<actor>/<key>`, behind the inspection gate
// (decision 496): in process on SQLite (the state as its Schema encodes it, the text and --json forms, modes, an open
// request and a served invocation, a trigger's timer, the refusals and their exit codes, a snapshot the running code
// cannot read, nothing changed by inspecting), on memory (404 and its note), through Http.handler's gate (403, 401,
// 200), and against routers that answer a Shem 405, and none. Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { DatabaseSync } from "node:sqlite"
import { writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Effect, Layer, Schema, Scope } from "effect"
import { Actor, Http, ShemProvider } from "../src/shem/index.js"
import { runWithChildren, spawnChild } from "./children.js"
import { capturedPromise as run, type Captured } from "./cli-capture.js"
import { anonRequest } from "./anon.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const inspectApp = join(root, "dist", "test", "cli-app-inspect.js")
const memoryApp = join(root, "dist", "test", "cli-app.js")
const dir = tempDir(join(root, ".cli-inspect-test-"))
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const db = join(dir, "inspect.db")

const expect = (got: Captured, want: { code: number; out?: ReadonlyArray<string>; err?: RegExp }, what: string) => {
  assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
  if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
  if (want.err !== undefined) assert.match(got.err.join("\n"), want.err, `${what}: stderr`)
}
/** bin/shem.mjs in a process of its own, to its end. */
const shem = (args: ReadonlyArray<string>, env: Record<string, string> = {}) => new Promise<Captured>((done) => {
  const child = spawnChild(process.execPath, [bin, ...args], { cwd: root, env: { PATH: process.env.PATH ?? "", ...env } })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  child.stdin!.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
/** The store's rows, as text: what inspecting must leave as it was. */
const rows = () => {
  const d = new DatabaseSync(db, { readOnly: true })
  const all = d.prepare("select id, snapshot, created, active from shem_actors order by id").all()
  d.close()
  return JSON.stringify(all)
}
type Doc = { actor: string; key: string; turn: number; readable: boolean; reason?: string; state: unknown; mode: unknown; calls: Array<{ slot: string; key: string; target: string; handle: string }>; serving: Array<{ handle: string; method: string; caller: string }>; timers: Array<{ at: string; wire: string; method?: string; timer?: string }>; outbox: Array<unknown> }

// ---------------------------------------------------------------- the definitions Http.handler is given in process
const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
const handlerWith = (options?: { inspection?: Http.Verifier }) => Effect.runPromise(Effect.gen(function* () {
  const ctx = yield* Layer.buildWithScope(ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory)), yield* Scope.make())
  return yield* Effect.provide((options === undefined ? Http.handler(Counter) : Http.handler(Counter, options)) as Effect.Effect<Http.Handler, never, any>, ctx)
}).pipe(Effect.orDie) as never) as Promise<Http.Handler>

const main = async () => {
  process.env.SHEM_INSPECT_DB = db
  const app = ["--app", inspectApp]

  // ---------------------------------------------------------------- IN1 the state, as its Schema encodes it
  expect(await run(["call", "counter", '{"start":0}', "add", "by:=2", ...app]), { code: 0, out: ["2"] }, "add")
  expect(await run(["call", "counter", '{"start":0}', "add", "by:=2", ...app]), { code: 0, out: ["4"] }, "add again")
  expect(await run(["inspect", "counter", '{"start":0}', "--state", ...app]), { code: 0, out: ['{"n":4}'], err: /^$/ }, "--state")
  expect(await run(["inspect", "counter", "arg:{\"start\":0}", "--state", ...app]), { code: 0, out: ['{"n":4}'] }, "the key as Shem prints it")
  ok("IN1 after add by:=2 twice from start:0, shem inspect counter '{\"start\":0}' --state prints {\"n\":4}, the state as its Schema encodes it, exit 0 (the key as JSON or as Shem prints it)")

  // ---------------------------------------------------------------- IN2 --json, indented on a terminal; the text form
  const piped = await run(["inspect", "counter", '{"start":0}', "--json", ...app])
  expect(piped, { code: 0 }, "--json")
  assert.equal(piped.out.length, 1, "compact in a pipe")
  const doc = JSON.parse(piped.out[0]!) as Doc
  assert.deepEqual(Object.keys(doc), ["actor", "key", "turn", "readable", "state", "mode", "calls", "serving", "timers", "outbox"])
  assert.deepEqual({ ...doc }, { actor: "counter", key: 'arg:{"start":0}', turn: 3, readable: true, state: { n: 4 }, mode: null, calls: [], serving: [], timers: [], outbox: [] })
  const tty = await run(["inspect", "counter", '{"start":0}', "--json", ...app], { isTTY: true })
  assert.ok(tty.out.length > 1, "indented on a terminal")
  assert.deepEqual(JSON.parse(tty.out.join("\n")), doc)
  expect(await run(["inspect", "counter", '{"start":0}', ...app]), { code: 0, out: [
    'counter arg:{"start":0}  turn 3', 'state    {"n":4}', "mode     none", "calls    none", "serving  none", "timers   none", "outbox   none"
  ] }, "the text form")
  expect(await run(["inspect", "counter", '{"start":0}', "--state", "--json", ...app]), { code: 2, err: /give one of them/ }, "--state with --json")
  ok("IN2 --json prints one document with actor, key, turn, readable, state, mode, calls, serving, timers and outbox: indented on a terminal, compact in a pipe; the text form a line per part, none for an empty one")

  // ---------------------------------------------------------------- IN3 modes
  expect(await run(["call", "desk", '"d1"', "rest", ...app]), { code: 0 }, "desk idle")
  const modeOf = async () => (JSON.parse((await run(["inspect", "desk", '"d1"', "--json", ...app])).out.join("")) as Doc).mode
  assert.deepEqual(await modeOf(), { name: "idle", state: null, mode: null }, "a Schema.Void mode")
  expect(await run(["call", "desk", '"d1"', "count", "n:=21", ...app]), { code: 0 }, "count")
  assert.deepEqual(await modeOf(), { name: "counting", state: 21, mode: null }, "a Schema mode, its state")
  expect(await run(["call", "desk", '"d1"', "nest", ...app]), { code: 0 }, "nest")
  assert.deepEqual(await modeOf(), { name: "outer", state: 7, mode: { name: "inner", state: "deep", mode: null } }, "a Mode.make with modes of its own, nested")
  expect(await run(["inspect", "desk", '"d1"', ...app]), { code: 0, out: [
    'desk arg:"d1"  turn 4', 'state    {"log":["counted"]}', 'mode     outer 7 > inner "deep"', "calls    none", "serving  none", "timers   none", "outbox   none"
  ] }, "the mode as text")
  // (a machine with no mode entered: null)
  expect(await run(["call", "counter", '{"start":1}', "add", "by:=0", ...app]), { code: 0 }, "a counter, no modes")
  assert.equal((JSON.parse((await run(["inspect", "counter", '{"start":1}', "--json", ...app])).out.join("")) as Doc).mode, null)
  ok("IN3 a machine with modes shows the active mode's name and state (null for Schema.Void), nested for a Mode.make with modes of its own, and null when none is active")

  // ---------------------------------------------------------------- IN4 an open request, a served invocation, a timer
  const submitted = await run(["submit", "searcher", "null", "look", "q=tea", ...app])
  expect(submitted, { code: 0 }, "submit look")
  const receipt = JSON.parse(submitted.out[0]!) as { handle: string }
  const searching = await run(["inspect", "searcher", "null", "--json", ...app])
  expect(searching, { code: 0, err: /starting the application on its store took up \d+ pending/ }, "inspect searcher: the resumption said")
  const s = JSON.parse(searching.out.join("")) as Doc
  assert.equal(s.calls.length, 1)
  assert.deepEqual([s.calls[0]!.slot, s.calls[0]!.key, s.calls[0]!.target], ["search", "tea", "fn/hang"])
  assert.deepEqual(s.serving, [{ handle: receipt.handle, method: "look", caller: "external" }])
  expect(await run(["call", "desk", '"d2"', "wait", ...app]), { code: 0 }, "a mode that is a call")
  const waiting = JSON.parse((await run(["inspect", "desk", '"d2"', "--json", ...app])).out.join("")) as Doc
  assert.deepEqual(waiting.mode, { name: "waiting", state: null, mode: null })
  assert.deepEqual(waiting.calls.map((c) => [c.slot, c.key, c.target]), [["waiting", "", "fn/hang"]], "a mode's call, named by its mode")
  expect(await run(["trigger", "counter", '{"start":0}', "add", "by:=1", "--at", "2099-01-01T00:00:00Z", ...app]), { code: 0 }, "trigger --at")
  const timed = JSON.parse((await run(["inspect", "counter", '{"start":0}', "--json", ...app])).out.join("")) as Doc
  assert.deepEqual(timed.timers.map(({ timer: _, ...t }) => t), [{ at: "2099-01-01T00:00:00.000Z", wire: "invoke", method: "add" }])
  // (with its timer's id, for shem timers cancel: ticket 71)
  assert.match(timed.timers[0]!.timer ?? "", /^t-/)
  const text = await run(["inspect", "searcher", "null", ...app])
  assert.match(text.out.join("\n"), /\ncalls    search tea -> fn\/hang  \S+\nserving  look from external  c-/)
  assert.match((await run(["inspect", "counter", '{"start":0}', ...app])).out.join("\n"), /\ntimers   2099-01-01T00:00:00\.000Z add\n/)
  ok("IN4 an open Call.many request shows in calls with its slot and key, a submitted call's handle in serving, a mode that is a call by its mode's name, a pending trigger --at in timers; the store's resumption is said on stderr")

  // ---------------------------------------------------------------- IN5 inspecting changes nothing
  // (but the rows of actors with calls still running, which each start of the application sends again, numbering
  // their runs: that is the store's resumption, not inspect, whose own reads the property suite checks on one provider)
  const settled = () => JSON.stringify((JSON.parse(rows()) as Array<{ id: string }>).filter((r) => r.id !== 'desk/arg:"d2"' && r.id !== "searcher/arg:"))
  const before = settled()
  for (const [actor, key] of [["counter", '{"start":0}'], ["desk", '"d1"'], ["searcher", "null"], ["counter", '{"start":99}']] as const)
    await run(["inspect", actor, key, "--json", ...app])
  assert.equal(settled(), before, "the store's rows, byte for byte")
  ok("IN5 inspecting changes nothing: the store's rows (snapshots, timers, times) of actors with no work running are the same before and after")

  // ---------------------------------------------------------------- IN6 an actor that does not exist
  for (const key of ['{"start":99}', "create:00000000-0000"]) {
    const missing = await run(["inspect", "counter", key, ...app])
    const shown = key.startsWith("create:") ? key : `arg:${key}`
    expect(missing, { code: 2, out: [] }, `inspect ${key}`)
    assert.deepEqual(missing.err.filter((l) => !l.startsWith("shem: note:")), [JSON.stringify({ error: `no actor "counter" with key ${JSON.stringify(shown)}` })], `inspect ${key}: its words`)
  }
  expect(await run(["inspect", "counter", '{"start":99}', ...app]), { code: 2 }, "still not there")
  assert.ok(!JSON.parse(rows()).some((r: { id: string }) => r.id.includes('"start":99')), "no row for the never-called key")
  ok("IN6 a key never created (create: unknown, or an arg: key never called) is 404 no actor \"counter\" with key \"...\", exit 2, and the attempt creates nothing (a later inspect is still 404)")

  // ---------------------------------------------------------------- IN7 refusals, in the words calls use
  expect(await run(["inspect", "countr", '{"start":0}', ...app]), { code: 2, err: /^\{"error":"no actor \\"countr\\""\}\nshem: the application has: counter, desk, searcher; did you mean counter\?$/ }, "an unknown actor")
  expect(await run(["inspect", "fn/hang", '"x"', ...app]), { code: 2, err: /functions have no instances/ }, "fn/hang")
  expect(await run(["inspect", "counter", ...app]), { code: 2 }, "a missing key")
  expect(await run(["inspect", "desk", "d1", ...app]), { code: 2, err: /the key "d1" is none of: .*'"d1"'/ }, "a bare word")
  const undecodable = await run(["inspect", "counter", '"seven"', ...app])
  expect(undecodable, { code: 2, err: /^\{"error":"the key does not match the actor's constructor","issues":\[/m }, "a key the constructor refuses: 400 with issues")
  ok("IN7 an unknown actor type, fn/hang, a missing key, a bare-word key and a key that does not decode exit 2 with the words the CLI uses for calls")

  // ---------------------------------------------------------------- IN8 a snapshot the running code cannot read
  const unread = await shem(["inspect", "counter", '{"start":0}', "--json", ...app], { SHEM_INSPECT_DB: db, SHEM_INSPECT_STRING: "1" })
  assert.equal(unread.code, 0, unread.err.join("\n"))
  // (the provider's own log of the actor it could not start, as it resumed the store, is on stderr, Shem's own line:
  // stdout holds the document alone, ticket 42)
  const u = JSON.parse(unread.out.join("")) as Doc
  assert.equal(u.readable, false)
  assert.match(u.reason!, /does not decode under the current Schemas/)
  assert.deepEqual((u.state as { state: unknown }).state, { n: 4 }, "the stored tree, undivided")
  assert.equal(u.mode, null)
  assert.equal(u.timers.length, 1)
  const unreadText = await shem(["inspect", "counter", '{"start":0}', ...app], { SHEM_INSPECT_DB: db, SHEM_INSPECT_STRING: "1" })
  assert.equal(unreadText.code, 0)
  assert.match(unreadText.out.join("\n"), /\nunread   the running code cannot read it: .*does not decode/)
  ok("IN8 a snapshot written by Schemas the running code cannot read is shown with readable false and a reason, the stored tree undivided, exit 0")

  // ---------------------------------------------------------------- IN9 the gate, and an older router
  const call = () => new Request("http://x/counter/arg%3A%7B%22start%22%3A1%7D/next", { method: "POST" })
  const path = "http://x/counter/arg%3A%7B%22start%22%3A1%7D"
  const off = await handlerWith()
  await off(call())
  const offGet = await off(anonRequest(path))
  assert.equal(offGet.status, 403)
  assert.deepEqual(await offGet.json(), { error: "inspection is not enabled on this server" })
  const refusing = await handlerWith({ inspection: () => Effect.succeed(false) })
  await refusing(call())
  assert.equal((await refusing(anonRequest(path))).status, 401)
  const open = await handlerWith({ inspection: Http.bearer({ token: "s3cret" }) })
  await open(call())
  const authed = { authorization: "Bearer s3cret" }
  const got = await open(new Request(path, { headers: authed }))
  assert.equal(got.status, 200)
  assert.equal(got.headers.get("cache-control"), "no-store")
  assert.deepEqual(((await got.json()) as Doc).state, 2)
  // (the key as ~base64url, as every route reads it; 404 and 400 in the words calls use)
  assert.equal((await open(new Request(`http://x/counter/${encodeURIComponent("arg:{\"start\":5}")}`, { headers: authed }))).status, 404)
  assert.deepEqual(await (await open(new Request(`http://x/nosuch/arg%3A`, { headers: authed }))).json(), { error: 'no actor "nosuch"' })
  assert.equal((await open(new Request(`http://x/counter/arg%3A%22x%22`, { headers: authed }))).status, 400)
  assert.equal((await open(new Request("http://x/fn/greet", { headers: authed }))).status, 405, "GET /fn/<name>: no instances, 405 as before")
  const answers: Record<string, { status: number; body: string; type?: string }> = {
    "/older": { status: 405, body: JSON.stringify({ error: "use POST /<actor>/<key>/<method>" }) },
    "/off": { status: 403, body: JSON.stringify({ error: "inspection is not enabled on this server" }) },
    "/refused": { status: 401, body: JSON.stringify({ error: "the request is not verified" }) }
  }
  const server = createServer((req, res) => {
    const a = answers[`/${(req.url ?? "").split("/")[1]}`]!
    res.writeHead(a.status, { "content-type": a.type ?? "application/json" }).end(a.body)
  })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    expect(await run(["inspect", "counter", '{"start":0}', "--url", `${base}/older`]), { code: 5, out: [], err: /older Shem/ }, "a Shem 405")
    expect(await run(["inspect", "counter", '{"start":0}', "--url", `${base}/off`]), { code: 4, err: /inspection is not enabled on this server"\}\nshem: inspection is off/ }, "403")
    expect(await run(["inspect", "counter", '{"start":0}', "--url", `${base}/refused`]), { code: 4 }, "401")
  } finally {
    server.close()
  }
  ok("IN9 GET /<actor>/<key> is 403 (inspection is not enabled) without an inspection verifier, 401 when it refuses, 200 (no-store) when it accepts; over --url 403 and 401 exit 4 and a Shem 405 from an older router exits 5")

  // ---------------------------------------------------------------- IN10 memory, in process
  expect(await run(["inspect", "counter", '{"start":0}', "--app", memoryApp]), { code: 2, out: [], err: /^shem: note: this application is on ShemProvider\.memory, .*shem serve.*\n\{"error":"no actor \\"counter\\" with key/ }, "memory")
  ok("IN10 in process on ShemProvider.memory every key is 404 (exit 2), with the memory note on stderr pointing at shem serve")

  // ---------------------------------------------------------------- IN12 nothing answered
  const brokenApp = join(dir, "broken.mjs")
  const dist = (p: string) => JSON.stringify(new URL(`file://${join(root, "dist", "src", "shem", p)}`).href)
  writeFileSync(brokenApp, [
    `import { Effect, Layer, Schema } from "effect"`,
    `import { Actor, ShemProvider } from ${dist("index.js")}`,
    `import * as Cli from ${dist("Cli.js")}`,
    `const Counter = Actor.define("counter", { methods: { next: { result: Schema.Number } } })`,
    `const counter = Actor.implement(Counter)({ state: Schema.Number, methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }, on: { start: () => ({ state: 0 }) } })`,
    `export default Cli.app([Counter], ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provideMerge(Layer.effectDiscard(Effect.fail(new Error("the database is not there"))))))`
  ].join("\n"))
  expect(await run(["inspect", "counter", "null", "--app", brokenApp]), { code: 3 }, "a module whose Layer fails")
  expect(await run(["inspect", "counter", "null", "--url", "http://127.0.0.1:9"]), { code: 3 }, "an unreachable --url")
  ok("IN12 a module whose Layer fails exits 3; an unreachable --url exits 3")

  // ---------------------------------------------------------------- IN13 help
  const help = await run(["inspect", "--help"])
  expect(help, { code: 0, err: /^$/ }, "inspect --help")
  for (const want of ["show one actor, read-only", "shem inspect [flags] <actor> <key>", "--state", "--json", "--url"]) assert.ok(help.out.join("\n").includes(want), `help says ${want}`)
  assert.match((await run(["--help"])).out.join("\n"), /\n\s+inspect\s/, "shem --help lists inspect")
  ok("IN13 shem inspect --help prints its help on stdout, exit 0; shem --help lists inspect")
}
runWithChildren(main)
