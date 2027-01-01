// The inspection gate (decision 496; tickets 65 to 69), sent a request without credentials on every route class:
// the listing, the method list (ticket 459), the modes (ticket 511), the static graph (ticket 512), one actor (inspect), the calls, the events stream and the history, each where the route would answer
// 200, 400, 404 or 501 once let through. Every one answers 401 (a verifier refuses, fails or dies) or 403 (no
// verifier) before anything of the route is read, through `Http.handler` (the router of memory, SQLite, `shem serve`,
// and Cluster's and Cloudflare's, which run it) on memory and on SQLite. The shared `inspectionGate` and
// `inspectionVerifierOf` (Golem's router runs them: shem-golem's scripts/inspection-gate.mjs checks it runs them first),
// with every verifier form. A mutant per route class (Http.handler's compiled module with the gate skipped for that
// class) must fail the check. Call routes (`POST`, the cancels of tickets 70 and 71 among them) do not pass through it.
// Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { Effect, Layer, Schema, Scope } from "effect"
import { Actor, Http, ShemProvider } from "../src/shem/index.js"
import { inspectionGate, inspectionVerifierOf, NOT_ENABLED, NOT_VERIFIED, type InspectionVerifier } from "../src/shem/internal/inspection.js"
import { anonRequest } from "./anon.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("inspection-gate")

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const dir = tempDir(join(root, ".inspection-gate-test-"))
const arg = (o: unknown) => encodeURIComponent(`arg:${JSON.stringify(o)}`)

const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})

type HttpModule = { readonly handler: typeof Http.handler }
/** Http.handler (or a mutant's) over a provider of its own, kept to the end of the test. */
const handlerOn = (provider: "memory" | "sqlite", http: HttpModule, inspection: Http.Verifier | undefined) => Effect.runPromise(Effect.gen(function* () {
  const layer = provider === "memory"
    ? ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory))
    : ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(join(dir, `gate-${Math.random().toString(36).slice(2)}.db`))))
  const ctx = yield* Layer.buildWithScope(layer as Layer.Layer<any, any, never>, yield* Scope.make())
  return yield* Effect.provide((inspection === undefined ? http.handler(Counter) : http.handler(Counter, { inspection })) as Effect.Effect<Http.Handler, never, any>, ctx)
}).pipe(Effect.orDie) as never) as Promise<Http.Handler>

/** Every route class, and requests of it that would be answered 200, 400, 404 or 501 once let through. */
const ROUTES: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ["listing", ["/counter", "/counter?limit=0", "/nosuch"]],
  ["methods", ["/counter?methods", "/nosuch?methods"]],
  ["modes", ["/counter?modes", "/nosuch?modes"]],
  ["permissions", ["/counter?permissions", "/nosuch?permissions"]],
  ["inspect", [`/counter/${arg({ start: 1 })}`, "/counter/create%3Anever", `/counter/${arg("x")}`, `/nosuch/${arg({ start: 1 })}`]],
  ["calls", ["/?calls", "/?calls&state=x", "/?calls&actor=nosuch"]],
  ["events", ["/?events", "/?events&actor=nosuch"]],
  ["history", [`/counter/${arg({ start: 1 })}/history`, `/counter/${arg({ start: 1 })}/history?limit=0`]]
]
const bearer = Http.bearer({ token: "s3cret" })
/** The requests without credentials (or with refused ones), and each verifier that must refuse them. */
const UNAUTHENTICATED: ReadonlyArray<Record<string, string>> = [{}, { authorization: "Bearer wrong" }, { authorization: "Basic s3cret" }, { authorization: "s3cret" }]
const REFUSING: ReadonlyArray<readonly [string, Http.Verifier]> = [
  ["refuses", () => Effect.succeed(false)],
  ["fails", () => Effect.fail(new Error("no")) as never],
  ["dies", () => Effect.die(new Error("no"))],
  ["throws", () => { throw new Error("no") }]
]

/** What is wrong with a handler's answers to unauthenticated requests on one route class: none, if it holds. */
const refusals = async (handle: Http.Handler, routes: ReadonlyArray<string>, want: 401 | 403): Promise<Array<string>> => {
  const wrong: Array<string> = []
  for (const path of routes) for (const headers of want === 401 ? UNAUTHENTICATED : [{}]) {
    const r = await handle(Object.keys(headers).length === 0 ? anonRequest(`http://x${path}`) : new Request(`http://x${path}`, { headers }))
    const text = r.headers.get("content-type")?.includes("ndjson") ? (await r.body?.cancel(), "(a stream)") : await r.text()
    if (r.status !== want) { wrong.push(`GET ${path} ${JSON.stringify(headers)}: ${r.status} ${text.slice(0, 120)}`); continue }
    assert.deepEqual(JSON.parse(text), { error: want === 401 ? NOT_VERIFIED : NOT_ENABLED }, `GET ${path}`)
    assert.equal(r.headers.get("cache-control"), null, `GET ${path}: the gate's refusal is no route's answer`)
  }
  return wrong
}

const main = async () => {
  // ---------------------------------------------------------------- GATE1 Http.handler on memory and SQLite
  for (const provider of ["memory", "sqlite"] as const) {
    const off = await handlerOn(provider, Http, undefined)
    const on = await handlerOn(provider, Http, bearer)
    // (the counter made, so its routes would answer 200 once let through; history is 501 on both: 401 must beat it)
    assert.equal(await (await on(new Request(`http://x/counter/${arg({ start: 1 })}/next`, { method: "POST" }))).text(), "2")
    for (const [name, routes] of ROUTES) {
      assert.deepEqual(await refusals(off, routes, 403), [], `${provider} ${name}: without a verifier`)
      assert.deepEqual(await refusals(on, routes, 401), [], `${provider} ${name}: Http.bearer, no or another token`)
      for (const [how, verifier] of REFUSING)
        assert.deepEqual(await refusals(await handlerOn(provider, Http, verifier), routes, 401), [], `${provider} ${name}: a verifier that ${how}`)
    }
    // (let through, each answers as its route does: the gate does not answer for it)
    const authed = { authorization: "Bearer s3cret" }
    const statuses = await Promise.all(["/counter", "/counter?methods", "/counter?modes", "/counter?permissions", `/counter/${arg({ start: 1 })}`, "/?calls", `/counter/${arg({ start: 1 })}/history`, "/nosuch"].map(async (p) => (await on(new Request(`http://x${p}`, { headers: authed }))).status))
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 501, 404], `${provider}: let through`)
    // (call routes are not inspection routes: a POST passes no gate, the cancels among them)
    assert.equal(await (await on(new Request(`http://x/counter/${arg({ start: 1 })}/next`, { method: "POST" }))).text(), "3")
    for (const p of [`/counter/${arg({ start: 1 })}/next/receipts/rc-never/cancel`, `/counter/${arg({ start: 1 })}/next/timers/never/cancel`]) {
      const r = await on(new Request(`http://x${p}`, { method: "POST" }))
      assert.ok(r.status !== 401 && r.status !== 403, `POST ${p}: ${r.status}, a call route`)
    }
  }
  ok("GATE1 Http.handler on memory and SQLite answers every inspection route class (listing, methods, modes, permissions, inspect, calls, events, history), where it would answer 200, 400, 404 or 501, 403 without a verifier and 401 without credentials, with another token or scheme, or a verifier that refuses, fails, dies or throws, before the route is read; let through, each answers as its route; POST routes, the cancels among them, pass no gate")

  // ---------------------------------------------------------------- GATE2 inspectionGate and inspectionVerifierOf
  const request = (headers: Record<string, string> = {}) => new Request("http://x/counter", { headers })
  const gate = (v: InspectionVerifier | undefined, headers?: Record<string, string>) => Effect.runPromise(inspectionGate(v, request(headers)))
  assert.deepEqual(await gate(undefined), { status: 403, body: { error: NOT_ENABLED } })
  assert.deepEqual(await gate(bearer), { status: 401, body: { error: NOT_VERIFIED } })
  assert.equal(await gate(bearer, { authorization: "Bearer s3cret" }), undefined)
  for (const [how, verifier] of REFUSING) assert.deepEqual(await gate(verifier), { status: 401, body: { error: NOT_VERIFIED } }, how)
  assert.deepEqual(await gate((() => Effect.succeed("yes")) as never), { status: 401, body: { error: NOT_VERIFIED } }, "only true lets through")
  // (the option's forms, as Golem's host takes it: a verifier, of any arity, or a function of none giving one)
  const zero = () => Effect.succeed(false)
  assert.equal(inspectionVerifierOf(undefined), undefined)
  assert.equal(inspectionVerifierOf(null), undefined)
  assert.equal(inspectionVerifierOf(bearer), bearer)
  assert.equal(inspectionVerifierOf(zero), zero, "a verifier of no parameters is the verifier, not a factory")
  assert.equal(inspectionVerifierOf(() => bearer), bearer, "a function giving a verifier")
  assert.equal(inspectionVerifierOf(() => undefined), undefined, "a function giving none: 403")
  const throwing = () => { throw new Error("no") }
  assert.equal(inspectionVerifierOf(throwing as never), throwing, "one that throws is run by the gate, which refuses")
  assert.deepEqual(await gate(inspectionVerifierOf(zero)), { status: 401, body: { error: NOT_VERIFIED } })
  assert.deepEqual(await gate(inspectionVerifierOf(throwing as never)), { status: 401, body: { error: NOT_VERIFIED } })
  assert.deepEqual(await gate(inspectionVerifierOf(() => undefined)), { status: 403, body: { error: NOT_ENABLED } })
  assert.equal(await gate(inspectionVerifierOf(() => bearer), { authorization: "Bearer s3cret" }), undefined)
  ok("GATE2 inspectionGate answers 403 without a verifier, 401 unless the verifier answers true (refused, failed, died, threw, not a boolean), nothing for one accepted; inspectionVerifierOf takes a verifier of any arity as itself, a function of none giving a verifier or none as what it gives")

  // ---------------------------------------------------------------- GATE3 a mutant per route class
  // (Http.handler's compiled module, its gate skipped for one class, its imports made absolute so it loads from a
  // temporary folder: the check of GATE1 must fail for that class, on memory)
  const compiled = join(root, "dist", "src", "shem", "Http.js")
  const text = readFileSync(compiled, "utf8")
  const site = "return gated(request);"
  assert.equal(text.split(site).length, 2, `${compiled} gates its inspection routes at one site`)
  const absolute = text.replace(/(from |import\()"(\.{1,2}\/[^"]+)"/g, (_m, lead: string, rel: string) => `${lead}"${pathToFileURL(resolve(dirname(compiled), rel)).href}"`)
  const tags: Record<string, string> = { listing: "Actors", methods: "Methods", modes: "Modes", permissions: "Permissions", inspect: "Inspect", calls: "Calls", events: "Events", history: "History" }
  for (const [name, routes] of ROUTES) {
    const file = join(dir, `Http.gate-mutant-${name}.js`)
    writeFileSync(file, absolute.replace(site, `return path._tag === ${JSON.stringify(tags[name])} ? inspect(request) : gated(request);`))
    const mutant = (await import(pathToFileURL(file).href)) as HttpModule
    const on = await handlerOn("memory", mutant, bearer)
    await on(new Request(`http://x/counter/${arg({ start: 1 })}/next`, { method: "POST" }))
    assert.notDeepEqual(await refusals(on, routes, 401), [], `the mutant skipping the gate for ${name} passed`)
    for (const [other, its] of ROUTES) if (other !== name) assert.deepEqual(await refusals(on, its, 401), [], `the mutant for ${name}: ${other} still gated`)
  }
  ok("GATE3 a mutant of Http.handler skipping the gate for one route class (listing, methods, modes, permissions, inspect, calls, events, history) fails that class's check, and only its")
}

await main()
process.exit(0)
