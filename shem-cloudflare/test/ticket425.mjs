// Ticket 425 on Cloudflare, on Miniflare: a function run asked to stop keeps its call until it has ended, its
// uninterruptible part included, and an end that does not come within the mid-call bound (`host`'s `midCallBound`,
// 300 ms here) is said at each bound, by name, in the one wording (`shem: function <name>'s call <handle>, asked to
// stop <n> s ago, has not ended (still running, or its end lost): its call stays held`).
//
// - T425-CF1 a call its caller's interruption stops (ticket 147's path) while its run is in an uninterruptible part of
//   1 500 ms: said at each bound while the part runs (two by the second bound), and the call kept until the part ends.
// - T425-CF2 a run whose object is lost mid-answer (`lost()`, ticket 17: an actor's object the run asks fails its ask
//   as a reset does) while a part of it beside the ask, uninterruptible, runs for 1 500 ms: the call runs again only
//   once that part has ended (the second run begins after the first's part ended), said at each bound meanwhile.
//   Before, it ran again after its pause, 100 ms, beside the first.
//
// Mutants (test/ticket425-mutants.mjs): `lost-reruns-at-once` (CF2), `unreported` (CF1 and CF2). A wait that never
// ends is left to the runner's deadline. Each check prints `ok - <name>` or `not ok - <name>`; any failure exits
// non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Layer, Schema } from "effect"
import { Actor, Call, Fn, Method, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"
const runs = (globalThis.__runs425 ??= { a: [], b: [] })
const warned = (globalThis.__warned425 ??= [])
const warn = console.warn
console.warn = (...a) => { warned.push(a.map(String).join(" ")); warn(...a) }
// (CF1: the run's last 1 500 ms are uninterruptible, as WorkspaceLocal's writes are)
const Tail = Fn.define("tail425", { argument: { id: Schema.String }, result: Schema.String })
const tail = Fn.implement(Tail)(({ id }) => Effect.andThen(
  Effect.sync(() => { runs.a.push({ inTail: false, ended: false }) }),
  Effect.uninterruptible(Effect.andThen(Effect.sync(() => { runs.a.at(-1).inTail = true }), Effect.andThen(Effect.sleep(1500), Effect.sync(() => { runs.a.at(-1).ended = true; return "done" }))))))
// (CF2: an ask of an actor, lost while its object answers, beside a part of 1 500 ms that is uninterruptible)
const Echo = Actor.define("echo425", { methods: { ping: { result: Schema.Number } } })
const echo = Actor.implement(Echo)({ methods: { ping: ({ succeed }) => [succeed(1)] } })
const Lose = Fn.define("lose425", { argument: { id: Schema.String }, result: Schema.String })
const lose = Fn.implement(Lose)(({ id }) => Effect.gen(function* () {
  const mine = { begun: Date.now(), ended: false }
  runs.b.push(mine)
  const part = Effect.uninterruptible(Effect.andThen(Effect.sleep(1500), Effect.sync(() => { mine.ended = true })))
  yield* Effect.all([part, Actor.client(Echo)({ id }).ping()], { concurrency: 2 })
  return "done"
})).pipe(Layer.provide(ShemProvider.remote({ actors: [Echo] })))
const Hold = Actor.define("hold425", { methods: { go: { argument: { id: Schema.String }, result: Schema.String }, kill: { result: Schema.Number } } })
const hold = Actor.implement(Hold)({
  methods: {
    go: Method.implement(Hold.methods.go)({
      calls: { t: Call.one(Tail) },
      on: {
        start: ({ argument, request }) => [request.t(argument)],
        response: { t: ({ response, succeed }) => [succeed(response._tag === "Success" ? response.value : "ended")] }
      }
    }),
    kill: ({ serving, interrupt, succeed }) => [...Object.values(serving.go).map((h) => interrupt(h)), succeed(Object.keys(serving.go).length)]
  }
})
const hosted = host({ actors: [hold, echo], functions: Layer.mergeAll(tail, lose), midCallBound: "300 millis" })
const evict = (globalThis.__evict425 ??= { armed: false })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.raw = state }
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/keys425") return Response.json([...(await this.raw.storage.list()).keys()])
    // (echo425's object, armed, fails the first request it is sent as a reset does, marked retryable: the run asking
    // it has no answer, its object lost mid-answer, ticket 17. Miniflare marks its own \`abort\` remote and not
    // retryable, unlike Cloudflare's resets, so an abort here is a failure of the ask, not a loss)
    if (evict.armed && this.raw.id.name?.startsWith("echo425/")) {
      evict.armed = false
      throw Object.assign(new Error("reset by ticket425"), { retryable: true })
    }
    return super.fetch(request)
  }
}
const sha256 = async (text) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("")
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === "/runs425") return Response.json(runs)
    if (url.pathname === "/warned425") return Response.json(warned)
    if (url.pathname === "/arm425") { evict.armed = true; return new Response("armed") }
    if (url.pathname === "/fnkeys425") return env.SHEM.get(env.SHEM.idFromName("shem.fn/" + await sha256(url.searchParams.get("name")))).fetch("https://shem/keys425")
    return hosted.worker.fetch(request, env, ctx)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-425-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_CF425_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
const only = process.env.SHEM_T425_ONLY ?? ""
let failed = false
const check = async (name, f) => {
  if (!name.startsWith(only)) return
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const get = async (path) => (await mf.dispatchFetch(`http://shem${path}`)).json()
const post = async (path, body) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) })
  return `${r.status} ${await r.text()}`
}
/** Look again every 20 ms until `f()` holds (no bound of its own: the runner's deadline). */
const until = async (f) => { for (;;) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 20)) } }
const WORDS = (name) => new RegExp(`^shem: function ${name}'s call \\S+, asked to stop \\d+ s ago, has not ended \\(still running, or its end lost\\): its call stays held$`)
const said = async (name) => (await get("/warned425")).filter((w) => WORDS(name).test(w)).length

try {
  await check("T425-CF1 a call its caller stops while its run is in an uninterruptible part is said at each mid-call bound, and kept until the part ends", async () => {
    const name = "hold425/arg:", key = encodeURIComponent("arg:")
    const go = post(`/hold425/${key}/go`, { id: "a" })
    await until(async () => (await get("/runs425")).a.at(-1)?.inTail === true)
    const fcall = async () => (await get(`/fnkeys425?name=${encodeURIComponent(name)}`)).some((k) => k.startsWith("fcall:"))
    assert.equal(await post(`/hold425/${key}/kill`), "200 1")
    // (two bounds, 600 ms, are well inside the part's 1 500 ms: both said while it runs)
    await until(async () => (await said("tail425")) >= 2 || (await get("/runs425")).a.at(-1).ended)
    assert.ok((await said("tail425")) >= 2, `the stopped run was not said at each mid-call bound while its part ran: ${await said("tail425")} line(s); ${JSON.stringify(await get("/warned425"))}`)
    assert.equal(await fcall(), true, "the call was forgotten while its run's part still ran")
    await until(async () => !(await fcall()))
    assert.equal((await get("/runs425")).a.at(-1).ended, true, "the call was forgotten before its run ended")
    await go
  })
  await check("T425-CF2 a run whose object is lost mid-answer runs again only once its uninterruptible part has ended, said at each bound meanwhile", async () => {
    await post("/arm425")
    const before = await said("lose425")
    const call = mf.dispatchFetch(`http://shem/fn/lose425`, { method: "POST", body: JSON.stringify({ id: "e1" }), headers: { "content-type": "application/json" } }).then(async (r) => `${r.status} ${await r.text()}`, (e) => String(e))
    await until(async () => (await get("/runs425")).b.length >= 2)
    const [first, second] = (await get("/runs425")).b
    assert.equal(first.ended, true, `the call ran again (at ${second.begun - first.begun} ms) while its first run's uninterruptible part still ran`)
    assert.ok((await said("lose425")) - before >= 2, `the lost run was not said at each mid-call bound while its part ran: ${(await said("lose425")) - before} line(s)`)
    const answered = await call
    assert.match(answered, /^200/, `the call, run again: ${answered}`)
  })
} finally {
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
