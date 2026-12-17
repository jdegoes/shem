// `shem actors` (ticket 65) and the inspection gate it shares with tickets 66 to 69 (decision 496): the command in
// process on SQLite (keys in key order, paging, the refusals and exit codes) and on memory (its note); `Http.bearer`;
// `Http.handler(...defs, { inspection })`'s gate (403 without a verifier, 401 for what it refuses, POST routes
// untouched, GET elsewhere 405); the command against routers that answer 501, a Shem 405 or another 405; and `shem
// serve`'s inspection default (ticket 56, criteria 14 and 15): open bound to loopback, off with --no-inspect, the
// module's verifier beyond loopback. Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Effect, Layer, Schema, Scope } from "effect"
import { Actor, Http, ShemProvider } from "../src/shem/index.js"
import { runWithChildren, type Spawn, spawnChild } from "./children.js"
import { capturedPromise as run, type Captured, shownText } from "./cli-capture.js"
import { anonRequest, getAnon } from "./anon.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const actorsApp = join(root, "dist", "test", "cli-app-actors.js")
const memoryApp = join(root, "dist", "test", "cli-app.js")
const dir = tempDir(join(root, ".cli-actors-test-"))
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const arg = (o: unknown) => `arg:${JSON.stringify(o)}`
const sorted = (ks: ReadonlyArray<string>) => [...ks].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)

const expect = (got: Captured, want: { code: number; out?: ReadonlyArray<string>; err?: RegExp }, what: string) => {
  assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
  if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
  if (want.err !== undefined) assert.match(got.err.join("\n"), want.err, `${what}: stderr`)
}
/** bin/shem.mjs in a process of its own, to its end. */
const shem = (args: ReadonlyArray<string>, env: Record<string, string> = {}, cwd = root) => new Promise<Captured>((done) => {
  const child = spawnChild(process.execPath, [bin, ...args], { cwd, env: { PATH: process.env.PATH ?? "", ...env } })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  child.stdin!.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
/** `shem serve` of the actors module, once its ports file is there; stopped when the test's children are. */
const serving = async (spawn: Spawn, args: ReadonlyArray<string>, name: string, env: Record<string, string> = {}) => {
  const ports = join(dir, `${name}.ports.json`)
  const runArgs = ["serve", "--app", actorsApp, "--port", "0", "--ports-file", ports, ...args]
  const child = spawn(process.execPath, [bin, ...runArgs], { cwd: root, env: { PATH: process.env.PATH ?? "", SHEM_ACTORS_DB: join(dir, `${name}.db`), ...env } })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  let exited = false
  child.on("close", () => { exited = true })
  for (const until = Date.now() + 30_000; !existsSync(ports) || !/\(Ctrl-C stops\)\n/.test(err); await sleep(20))
    if (exited || Date.now() > until) throw new Error(`serve did not start: ${err}`)
  const info = JSON.parse(readFileSync(ports, "utf8")) as { url: string; port: number }
  // (bound to every address, it is reached at loopback)
  return { url: info.url.replace("0.0.0.0", "127.0.0.1"), port: info.port, err: () => shownText(runArgs, out, err), stop: () => child.kill("SIGTERM") }
}
/** A GET with these headers (credentials); one without any is `getAnon` (test/anon.ts). */
const get = (url: string, headers: Record<string, string>) => fetch(url, { headers })

// ---------------------------------------------------------------- the definitions Http.handler is given in process
const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
// (each on a memory provider of its own, kept to the end of the test)
const handlerWith = (options?: { inspection?: Http.Verifier }) => Effect.runPromise(Effect.gen(function* () {
  const ctx = yield* Layer.buildWithScope(ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory)), yield* Scope.make())
  return yield* Effect.provide((options === undefined ? Http.handler(Counter) : Http.handler(Counter, options)) as Effect.Effect<Http.Handler, never, any>, ctx)
}).pipe(Effect.orDie) as never) as Promise<Http.Handler>

const main = async (spawn: Spawn) => {
  process.env.SHEM_ACTORS_DB = join(dir, "in-process.db")
  const app = ["--app", actorsApp]

  // ---------------------------------------------------------------- ACT1 the keys, in key order, each callable
  const made = await run(["create", "counter", "start:=5", ...app])
  expect(made, { code: 0 }, "create")
  const created = (JSON.parse(made.out[0]!) as { key: string }).key
  expect(await run(["call", "counter", '{"start":0}', "next", ...app]), { code: 0, out: ["1"] }, "a call to an arg: key")
  const listed = await run(["actors", "counter", ...app])
  expect(listed, { code: 0, out: sorted([arg({ start: 0 }), created]), err: /^$/ }, "actors counter")
  for (const key of listed.out) expect(await run(["call", "counter", key, "next", ...app]), { code: 0 }, `the printed key ${key}, called`)
  ok("ACT1 shem actors counter prints each live counter's key, one per line, in key order, exit 0; each printed key, passed to call, reaches that actor")

  // ---------------------------------------------------------------- ACT2 an empty type
  expect(await run(["actors", "ticker", ...app]), { code: 0, out: [], err: /^$/ }, "a type with no actors")
  expect(await run(["actors", "ticker", "--json", ...app]), { code: 0, out: ['{"actor":"ticker","actors":[],"next":null}'] }, "--json, empty")
  const doc = JSON.parse((await run(["actors", "counter", "--json", ...app])).out.join("\n")) as { actors: Array<{ key: string; created: string; active: string; turn: number }>; next: null }
  assert.equal(doc.next, null)
  for (const a of doc.actors) assert.ok(a.created <= a.active && typeof a.turn === "number", `${a.key}: times and turn`)
  ok("ACT2 a type with no actors prints nothing, exit 0; --json prints {\"actor\":\"ticker\",\"actors\":[],\"next\":null}, and for counter each actor's created (no later than active) and turn")

  // ---------------------------------------------------------------- ACT3 pages
  for (const start of [7, 8]) expect(await run(["call", "counter", JSON.stringify({ start }), "next", ...app]), { code: 0 }, "more counters")
  const all = sorted([arg({ start: 0 }), arg({ start: 7 }), arg({ start: 8 }), created])
  const first = await run(["actors", "counter", "--limit", "1", ...app])
  expect(first, { code: 0, out: [all[0]!] }, "--limit 1")
  assert.deepEqual(first.err, [`shem: more: --after '${all[0]!}'`], "the more: line, its cursor quoted for the shell")
  const seen: Array<string> = []
  let after: string | null = null
  for (let i = 0; i < 10; i++) {
    const page = await run(["actors", "counter", "--json", "--limit", "1", ...(after === null ? [] : ["--after", after]), ...app])
    expect(page, { code: 0 }, `page ${i + 1}`)
    const body = JSON.parse(page.out.join("\n")) as { actors: Array<{ key: string }>; next: string | null }
    seen.push(...body.actors.map((a) => a.key))
    after = body.next
    if (after === null) break
  }
  assert.deepEqual(seen, all, "following next yields every actor once, in key order")
  const last = await run(["actors", "counter", "--limit", "4", ...app])
  expect(last, { code: 0, out: all, err: /^$/ }, "a page holding the rest says no more:")
  ok("ACT3 with more actors than --limit, the text form ends with shem: more: --after <cursor> on stderr; following next until null yields every actor exactly once")

  // ---------------------------------------------------------------- ACT4 --limit and --after refused
  for (const limit of ["0", "1001", "x"]) {
    const r = await run(["actors", "counter", "--limit", limit, ...app])
    assert.equal(r.code, 2, `--limit ${limit}: exit ${r.code}`)
    assert.match(r.err.join("\n"), /^shem: /m, `--limit ${limit}: a shem: line`)
  }
  expect(await run(["actors", "counter", "--after", "x", ...app]), { code: 2, err: /not a cursor a page printed/ }, "--after x")
  ok("ACT4 --limit 0, --limit 1001 and --limit x exit 2 with a shem: line; a cursor that is no key exits 2")

  // ---------------------------------------------------------------- ACT5 unknown actor, a function
  expect(await run(["actors", "countr", ...app]), { code: 2, out: [], err: /^\{"error":"no actor \\"countr\\""\}\nshem: the application has: counter, ticker; did you mean counter\?$/ }, "an unknown actor, with the module")
  expect(await run(["actors", "fn/greet", ...app]), { code: 2, err: /functions have no instances/ }, "fn/greet")
  expect(await run(["actors", ...app]), { code: 2 }, "no actor named")
  expect(await run(["actors", "counter", "ticker", ...app]), { code: 2 }, "two")
  ok("ACT5 an unknown actor with the module exits 2 with a did-you-mean hint; fn/greet exits 2 (functions have no instances); a missing or second positional exits 2")

  // ---------------------------------------------------------------- ACT6 memory, in process
  expect(await run(["actors", "counter", "--app", memoryApp]), { code: 0, out: [], err: /^shem: note: this application is on ShemProvider\.memory, .*shem serve/ }, "memory")
  ok("ACT6 in process on ShemProvider.memory, shem actors prints nothing, exits 0 and notes on stderr that memory keeps nothing, pointing at shem serve")

  // ---------------------------------------------------------------- ACT7 nothing answered
  // (a module with a counter whose Layer fails to build)
  const brokenApp = join(dir, "broken.mjs")
  const dist = (p: string) => JSON.stringify(new URL(`file://${join(root, "dist", "src", "shem", p)}`).href)
  writeFileSync(brokenApp, [
    `import { Effect, Layer, Schema, Scope } from "effect"`,
    `import { Actor, ShemProvider } from ${dist("index.js")}`,
    `import * as Cli from ${dist("Cli.js")}`,
    `const Counter = Actor.define("counter", { methods: { next: { result: Schema.Number } } })`,
    `const counter = Actor.implement(Counter)({ state: Schema.Number, methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }, on: { start: () => ({ state: 0 }) } })`,
    `export default Cli.app([Counter], ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provideMerge(Layer.effectDiscard(Effect.fail(new Error("the database is not there"))))))`
  ].join("\n"))
  expect(await run(["actors", "counter", "--app", brokenApp]), { code: 3 }, "a module whose Layer fails")
  expect(await run(["actors", "counter", "--url", "http://127.0.0.1:9"]), { code: 3 }, "an unreachable --url")
  ok("ACT7 a module whose Layer fails exits 3; an unreachable --url exits 3")

  // ---------------------------------------------------------------- ACT8 help
  const help = await run(["actors", "--help"])
  expect(help, { code: 0, err: /^$/ }, "actors --help")
  const text = help.out.join("\n")
  for (const want of ["list the live actors of a type", "shem actors [flags] <actor>", "--limit", "--after", "--url", "Authorization: Bearer"]) assert.ok(text.includes(want), `help says ${want}`)
  assert.match((await run(["--help"])).out.join("\n"), /\n\s+actors\s/, "shem --help lists actors")
  ok("ACT8 shem actors --help prints its help on stdout, exit 0; shem --help lists actors")

  // ---------------------------------------------------------------- ACT9 Http.bearer
  const bearer = Http.bearer({ token: "s3cret" })
  const verify = (headers: Record<string, string>) => Effect.runPromise(bearer(new Request("http://x/counter", { headers }), new Uint8Array()))
  assert.equal(await verify({ authorization: "Bearer s3cret" }), true)
  assert.equal(await verify({ authorization: "bearer s3cret" }), true, "the scheme in any case")
  for (const refused of [{} as Record<string, string>, { authorization: "s3cret" }, { authorization: "Basic s3cret" }, { authorization: "Bearer s3cre" }, { authorization: "Bearer s3cret2" }, { authorization: "Bearer S3CRET" }, { authorization: "Bearer" }])
    assert.equal(await verify(refused), false, `refused: ${JSON.stringify(refused)}`)
  assert.throws(() => Http.bearer({ token: "" }), /token/)
  assert.throws(() => Http.bearer({} as never), /token/)
  ok("Http.bearer accepts Authorization: Bearer <token> (the scheme in any case) and refuses a missing, malformed or different token; an empty token is refused when made")

  // ---------------------------------------------------------------- ACT10 Http.handler's gate
  const call = () => new Request("http://x/counter/arg%3A%7B%22start%22%3A1%7D/next", { method: "POST" })
  const off = await handlerWith()
  const offGet = await off(anonRequest("http://x/counter"))
  assert.equal(offGet.status, 403)
  assert.deepEqual(await offGet.json(), { error: "inspection is not enabled on this server" })
  assert.equal(await (await off(call())).text(), "2", "POST without a verifier")
  const refusing = await handlerWith({ inspection: () => Effect.succeed(false) })
  assert.equal((await refusing(anonRequest("http://x/counter"))).status, 401)
  assert.equal(await (await refusing(call())).text(), "2", "POST, a verifier that refuses every request: untouched")
  const open = await handlerWith({ inspection: bearer })
  assert.equal((await open(anonRequest("http://x/counter"))).status, 401, "no token")
  await open(call())
  const listedOk = await open(new Request("http://x/counter", { headers: { authorization: "Bearer s3cret" } }))
  assert.equal(listedOk.status, 200)
  assert.equal(listedOk.headers.get("cache-control"), "no-store")
  assert.deepEqual(((await listedOk.json()) as { actors: Array<{ key: string }> }).actors.map((a) => a.key), [arg({ start: 1 })])
  const authed = { authorization: "Bearer s3cret" }
  assert.equal((await open(new Request("http://x/nosuch", { headers: authed }))).status, 404)
  assert.equal((await open(new Request("http://x/counter?limit=0", { headers: authed }))).status, 400)
  assert.equal((await open(new Request("http://x/counter?after=nope", { headers: authed }))).status, 400)
  // (GET /counter/<key> is inspect's route, ticket 66: test/cli-inspect.ts)
  for (const path of ["/", "/counter/arg%3A/next", "/fn/greet"]) assert.equal((await open(new Request(`http://x${path}`, { headers: authed }))).status, 405, `GET ${path}`)
  assert.equal((await off(new Request("http://x/counter/arg%3A/next"))).status, 405, "GET of a call route without a verifier")
  await assert.rejects(handlerWith({ inspection: "yes" } as never), /inspection/)
  await assert.rejects(handlerWith({ inspect: () => Effect.succeed(true) } as never), /inspect/)
  ok("ACT10 Http.handler without an inspection verifier answers GET /counter 403 (inspection is not enabled); with one, 401 for what it refuses and 200, no-store, for what it accepts (404, 400 behind it); POST routes answer as before; GET on any other path is 405; a bad option is refused")

  // ---------------------------------------------------------------- ACT11 routers that cannot list
  const answers: Record<string, { status: number; body: string; type?: string }> = {
    "/unsupported": { status: 501, body: JSON.stringify({ error: "listing actors here needs an API token", unsupported: "actors", instead: "golem agent list" }) },
    "/older": { status: 405, body: JSON.stringify({ error: "use POST /<actor>/<key>/<method>" }) },
    "/plain": { status: 405, body: "", type: "text/plain" },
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
    expect(await run(["actors", "counter", "--url", `${base}/unsupported`]), { code: 5, out: [], err: /^\{"error":"listing actors here needs an API token".*\nshem: .*cannot list its actors here: use golem agent list$/ }, "501")
    expect(await run(["actors", "counter", "--url", `${base}/older`]), { code: 5, out: [], err: /older Shem/ }, "a Shem 405")
    expect(await run(["actors", "counter", "--url", `${base}/plain`], { notShem: true }), { code: 1 }, "a 405 without a Shem body: exit 1")
    expect(await run(["actors", "counter", "--url", `${base}/off`]), { code: 4, err: /inspection is not enabled on this server/ }, "403")
    expect(await run(["actors", "counter", "--url", `${base}/refused`]), { code: 4 }, "401")
  } finally {
    server.close()
  }
  ok("ACT11 a router answering 501 exits 5 with its error and instead; a Shem 405 (JSON) exits 5 saying the deployment may run an older Shem; a 405 without a Shem body exits 1; 403 and 401 exit 4")

  // ---------------------------------------------------------------- ACT12 serve bound to loopback (ticket 56, criterion 14)
  const loop = await serving(spawn, [], "loopback")
  expect(await shem(["create", "counter", "start:=1", "--url", loop.url]), { code: 0 }, "create through serve")
  const viaServe = await getAnon(`${loop.url}/counter`)
  assert.equal(viaServe.status, 200, "GET /counter without credentials, bound to loopback")
  expect(await shem(["actors", "counter", "--url", loop.url]), { code: 0, err: /^$/ }, "actors --url")
  loop.stop()
  const closed = await serving(spawn, ["--no-inspect"], "no-inspect")
  const offServe = await getAnon(`${closed.url}/counter`)
  assert.equal(offServe.status, 403)
  assert.deepEqual(await offServe.json(), { error: "inspection is not enabled on this server" })
  expect(await shem(["actors", "counter", "--url", closed.url]), { code: 4 }, "--no-inspect: exit 4")
  expect(await shem(["call", "counter", '{"start":0}', "next", "--url", closed.url]), { code: 0, out: ["1"] }, "--no-inspect: calls answer")
  closed.stop()
  ok("ACT12 shem serve bound to loopback answers GET /counter 200 without credentials and shem actors --url lists; with --no-inspect it answers 403 (inspection is not enabled) and shem actors exits 4, calls unaffected")

  // ---------------------------------------------------------------- ACT13 serve beyond loopback (ticket 56, criterion 15)
  const wide = await serving(spawn, ["--host", "0.0.0.0"], "wide")
  assert.equal((await getAnon(`${wide.url}/counter`)).status, 403, "beyond loopback, no module verifier: 403")
  expect(await shem(["actors", "counter", "--url", wide.url]), { code: 4 }, "exit 4")
  wide.stop()
  const token = "t-0k3n"
  const guarded = await serving(spawn, ["--host", "0.0.0.0"], "guarded", { SHEM_ACTORS_TOKEN: token })
  expect(await shem(["create", "counter", "start:=2", "--url", guarded.url]), { code: 0 }, "create, beyond loopback")
  assert.equal((await getAnon(`${guarded.url}/counter`)).status, 401, "the module's verifier refuses no token")
  assert.equal((await get(`${guarded.url}/counter`, { authorization: "Bearer wrong" })).status, 401)
  assert.equal((await get(`${guarded.url}/counter`, { authorization: `Bearer ${token}` })).status, 200)
  expect(await shem(["actors", "counter", "--url", guarded.url, "-H", "Authorization: Bearer wrong"]), { code: 4 }, "a wrong token: exit 4")
  const withHeader = await shem(["actors", "counter", "--url", guarded.url, "-H", `Authorization: Bearer ${token}`])
  expect(withHeader, { code: 0, err: /^$/ }, "-H with the token")
  assert.equal(withHeader.out.length, 1)
  assert.match(withHeader.out[0]!, /^create:/)
  const targets = tempDir(join(dir, "targets-"))
  writeFileSync(join(targets, "shem.json"), JSON.stringify({ targets: { prod: { url: guarded.url, headers: { Authorization: "Bearer ${SHEM_INSPECT_TOKEN}" } } } }))
  expect(await shem(["actors", "counter", "--target", "prod"], { SHEM_INSPECT_TOKEN: token }, targets), { code: 0, out: withHeader.out }, "--target with the header")
  guarded.stop()
  expect(await shem(["serve", "--app", actorsApp, "--inspect"]), { code: 2 }, "--inspect is no flag")
  ok("ACT13 shem serve --host 0.0.0.0 answers inspection routes 403 unless the module supplies an inspection verifier, then 401 for what it refuses and 200 for what it accepts (-H and a --target with that header); --inspect is an unknown flag (exit 2)")
}
runWithChildren(main)
