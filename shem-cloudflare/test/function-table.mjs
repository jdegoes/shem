// Ticket 118 F3 (decision 1042) on Cloudflare (Miniflare): a function's table of calls by key, as on memory and SQLite
// (code/shem/test/function-table.ts, decision 815) and Effect Cluster (code/shem-cluster/test/function-table.ts,
// decision 868). Each shard of the table (a function and its calls' scope) is kept in the one function object that runs
// every call of the shard: an actor's calls in its function object, the calls whose key their caller gave (scope "") in
// one object per function (`shem.fn/<digest of "key:<shard>">`). The Worker hosts functions that count their runs
// (`ftsafe`, `ftunsafe` with `replay: "unsafe"`, `ftstream`, and `ftloose`, whose result its Schema refuses), called
// through `Http.provider` over the Worker's `/fn/<name>` routes with an `Idempotency-Key`, so one per key; an actor's
// calls are delivered raw to its function object as its outbox delivers them (`/fn`, with their scope and first send,
// replied to no one), as CF-SK10 delivers an actor's request. The provider's test hook
// (`Symbol.for("shem/cloudflare/testing")`) says how each claim was answered, each end recorded, and a run left.
//
// - CF-FT1 a duplicate while the call runs attaches to it: two calls with one key, one run; a streaming one hears what
//   was emitted so far, then the rest.
// - CF-FT2 a duplicate after the end gets the kept end, one run: a new call with the same key, before and after its
//   object is evicted; two timed triggers with one key run once, and a call with it hears that run.
// - CF-FT3 the watermark: with a window of one call, an actor's call first sent at or below the evicted call's first
//   send is `Unconfirmed` and does not run; one first sent after runs.
// - CF-FT4 the object is evicted mid-run: a function safe to repeat runs again as its caller reconnects (run 2, which
//   the same key then hears); one unsafe to repeat does not, and the caller and the same key hear `Unconfirmed`.
// - CF-FT5 a streaming call's duplicate after the end hears its elements and end; an end over `endBytes` is kept as
//   "ran", and the same key hears `Unconfirmed`.
// - CF-FT6 the scope is part of the key: two actors' calls of one key, delivered to one function object, are two runs;
//   one actor's again runs nothing.
// - CF-FT7 the object is evicted between the end's record and its send (the hook holds the sends): the caller,
//   reconnecting, is answered from the table, and the same key hears the kept end; one run.
// - CF-FT9 an end whose record the storage refuses (the shard's second write) is withheld: the caller hears
//   `Unconfirmed`, and the same key later runs again (nothing was recorded).
// - CF-FT10 a result its Schema refuses to encode is a crash of the call (decisions 636 and 391): it is reported once,
//   in `defectReport`'s wording, the call ends interrupted, and a duplicate with its key hears the same end without
//   running or another report.
// - CF-FT11 a run whose every caller went away is stopped and did not end ("left"): nothing of it is recorded, so the
//   same key runs again (safe), or hears `Unconfirmed` (unsafe, its start recorded).
// - CF-FT12 a run whose first caller goes away while a call is attached to it goes on, and the attached call hears its
//   end; the same key then hears the kept end; its caller gone is told once, though its end comes twice, and its lease
//   and away mark are deleted, so it is not fenced again while the run goes on.
// - CF-FT13 Effect code's call of a function with a key it gave goes through the function's table (the provider's
//   `callOnce`): `ftouter`, called twice with no key, each run in a function object of its own, calls `ftsafe` with one
//   key it gives; `ftsafe` runs once, and the second call hears the kept end.
// - CF-FT14 a kept run's services (decision 1063): called with a key, from a client or from Effect code in a function
//   object, `ftks`'s run sees its build service, calls its own client, a sibling's (`ftksleaf`, merged beside it) and
//   an actor the Worker hosts (`ftksactor`, its evidence in `ftks`'s Layer: a function object hosts no actor), and does
//   not see `CallerOnly`, which only `ftksouter`, its caller, provides.
// - CF-FT15 a call one per key whose end's record the storage refused, its caller having heard `Unconfirmed`, kept
//   (its forgetting refused too) through an eviction, does not run again: the object, loaded, finds the end its
//   caller heard (`heardKey`) and forgets the call (ticket 507, Cluster's RAE3 shape). Before, it ran again as its
//   caller's lease lapsed, and was fenced a few ms later.
// (FT8, a numbered resend's count of runs, is ticket 170's on Cluster; Cloudflare numbers a call's runs in storage
// before each begins, `fnRunKey`, so it has no counterpart here.)
//
// Its bound, `WAIT`, only fails a check: a wait for a run, a claim or a call's end that never comes (none would fail
// otherwise). Derived: a call here is a few storage writes of one object and a few requests between the Worker and it,
// each under 50 ms on Miniflare on an idle machine and under 1 s on a loaded one; an eviction's reconnect adds the
// Worker's backoff, at most 5 s. 30 s is that loaded second for each of ~10 steps, plus the backoff, twice over.
//
// `SHEM_FT_ONLY=<prefix>`: only the checks whose names start with it (test/function-table-mutants.mjs's targets).
// `SHEM_FT_SRC`: the provider's source folder to bundle; else ../src. A mutant copy's edited file runs inside workerd,
// where no file is written: its mark is the line it logs there (code/shem/test/mutant-run.mjs's `markByLog`, ticket
// 173), and this file prints each such line of its runtimes' logs once they have stopped.
// Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Cause, Effect, Exit, Fiber, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Fn, Http, Idempotency, ShemProvider } from "shem"
import { CALLER_LEASE } from "shem/provider"
import { Miniflare } from "./miniflare-temp.mjs"
import { send } from "./send.mjs"
import { tempDir } from "./temp.mjs"

const WAIT = 30_000
// CF-FT15's bound on how long it looks for a run again: past the moment the old code ran the call again, its caller's
// lease lapsing (`CALLER_LEASE` after its last renewal, before the caller heard the end) and the object's turn or two
// then, each under 1 s loaded (above). So `CALLER_LEASE` plus 2 s.
const STOP_BOUND = CALLER_LEASE + 2_000
const src = process.env.SHEM_FT_SRC ?? new URL("../src", import.meta.url).pathname
const only = process.env.SHEM_FT_ONLY ?? ""
const source = (options) => `
import { Cause, Context, Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Idempotency, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"
// (what the functions did and the provider's hook told, read at /t/state)
const g = (globalThis.__ft ??= { runs: 0, hold: undefined, keyed: [], recordedHeld: 0, holdRecorded: false, refuseTableWrite: 0, tableWrites: 0, refuseForget: false, ran: [], stopped: [], errors: [] })
const said = console.error
console.error = (...a) => { g.errors.push(a.map((x) => x instanceof Error ? x.message : String(x)).join(" ")); said(...a) }
globalThis[Symbol.for("shem/cloudflare/testing")] = {
  fnKeyed: (handle, how) => { g.keyed.push(how + " " + handle) },
  fnRecorded: () => { if (!g.holdRecorded) return undefined; g.holdRecorded = false; g.recordedHeld++; return new Promise(() => {}) }
}
// (a hold's wait is made by the run it holds, in the run's own request context, and resolved from /t/release's: one
// made in /t/hold's request, which has completed by then, has its continuations cancelled by workerd ("a promise was
// resolved ... from a different request context"), so the run it held never went on)
const waitOn = (h) => new Promise((r) => { h.waiting.push(r) })
const held = () => { const h = g.hold; return h === undefined ? Effect.void : Effect.promise(() => waitOn(h)) }
const Arg = { x: Schema.Number, n: Schema.optional(Schema.Number) }
const FtSafe = Fn.define("ftsafe", { argument: Arg, result: Schema.String })
const FtUnsafe = Fn.define("ftunsafe", { argument: Arg, result: Schema.String, replay: "unsafe" })
const FtStream = Fn.define("ftstream", { argument: Arg, emits: Schema.String, result: Schema.String })
const FtLoose = Fn.define("ftloose", { argument: Arg, result: Schema.String })
const FtOuter = Fn.define("ftouter", { argument: Arg, result: Schema.String })
const one = ({ x }) => Effect.gen(function* () { const run = ++g.runs; g.ran.push(x); yield* Effect.onInterrupt(held(), () => Effect.sync(() => { g.stopped.push(x) })); return x + ":" + run })
const stream = ({ x, n }) => Ch.suspend(() => {
  const run = ++g.runs
  return Ch.fromAsyncIterable((async function* () {
    for (let i = 0; i < (n ?? 3); i++) { if (i === 1 && g.hold !== undefined) await waitOn(g.hold); yield "e" + x + "." + i }
    return x + ":" + run
  })(), (e) => e)
})
const safe = Fn.implement(FtSafe)(one)
// (Effect code in a function object calling a function with a key it gives: CF-FT13)
const outer = Fn.implement(FtOuter)(({ x }) => Idempotency.withIdempotencyKey(Fn.client(FtSafe)({ x }), "in" + x)).pipe(Layer.provide(safe))
// (a kept run's services, decision 1063: CF-FT14. \`ftks\` is built with a service of its own Layer, \`BuildOnly\`; its
// sibling \`ftksleaf\` is merged beside it; \`ftksactor\` is hosted by the Worker, its evidence in \`ftks\`'s Layer, as a
// function object hosts no actor; \`ftksouter\` provides \`CallerOnly\` and calls \`ftks\` with a key it gives.)
class BuildOnly extends Context.Service()("ft/BuildOnly") {}
class CallerOnly extends Context.Service()("ft/CallerOnly") {}
const KsMode = Schema.Literals(["leaf", "own", "sibling", "actor", "build", "caller"])
const FtKs = Fn.define("ftks", { argument: { mode: KsMode }, result: Schema.String })
const FtKsLeaf = Fn.define("ftksleaf", { result: Schema.String })
const FtKsOuter = Fn.define("ftksouter", { argument: { mode: KsMode, key: Schema.String }, result: Schema.String })
const KsActor = Actor.define("ftksactor", { make: { id: Schema.String }, methods: { get: { result: Schema.Number } } })
const ksActor = Actor.implement(KsActor)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { get: ({ state, succeed }) => [succeed(state)] } })
const heardKs = (exit) => Exit.isSuccess(exit) ? "v:" + String(exit.value) : "e:" + Cause.pretty(exit.cause).split("\\n")[0]
const ks = Fn.implement(FtKs)(({ mode }) => Effect.gen(function* () {
  if (mode === "leaf") return "leaf"
  if (mode === "own") return "own " + heardKs(yield* Effect.exit(Fn.client(FtKs)({ mode: "leaf" })))
  if (mode === "sibling") return "sibling " + heardKs(yield* Effect.exit(Fn.client(FtKsLeaf)()))
  if (mode === "actor") return "actor " + heardKs(yield* Effect.exit(Effect.timeout(Actor.client(KsActor)({ id: "ks" }).get(), "20 seconds")))
  if (mode === "build") return (yield* Effect.serviceOption(BuildOnly))._tag === "Some" ? "build seen" : "build not seen"
  return (yield* Effect.serviceOption(CallerOnly))._tag === "Some" ? "caller seen" : "caller not seen"
})).pipe(Layer.provide(Layer.mergeAll(Layer.succeed(BuildOnly, { from: "build" }), ShemProvider.remote({ actors: [KsActor] }))))
const ksOuter = Fn.implement(FtKsOuter)(({ mode, key }) => Effect.provideService(Idempotency.withIdempotencyKey(Fn.client(FtKs)({ mode }), key), CallerOnly, { from: "caller" })).pipe(Layer.provide(ks))
const functions = Layer.mergeAll(safe, Fn.implement(FtUnsafe)(one), Fn.implement(FtStream)(stream),
  Fn.implement(FtLoose)(({ x }) => Effect.sync(() => { g.runs++; return x })), outer, ks, Fn.implement(FtKsLeaf)(() => Effect.succeed("leaf")), ksOuter)
const hosted = host({ actors: [ksActor], functions${options === undefined ? "" : `, ...${JSON.stringify(options)}`} })
// (the storage refuses the \`refuseTableWrite\`-th write of a function's table from now, counting from 1)
const guarded = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    if (typeof a === "object" && a !== null && g.refuseTableWrite > 0 && Object.keys(a).some((key) => key.startsWith("fntable:")) && ++g.tableWrites === g.refuseTableWrite) throw new Error("the storage is busy (planned)")
    return v.call(t, a, ...r)
  }
  // (and, while \`refuseForget\`, any delete of a call's record: its forgetting, CF-FT15)
  if (k === "delete") return (a, ...r) => {
    if (g.refuseForget && (Array.isArray(a) ? a : [a]).some((key) => String(key).startsWith("fcall:"))) throw new Error("the storage is busy (planned forget)")
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(guarded(txn)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? guarded(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env); this.raw = state }
  async fetch(request) {
    if (new URL(request.url).pathname === "/evict") { this.raw.abort("evicted"); return new Response("evicted") }
    // (the keys its storage holds under a prefix, as stored: CF-FT12's lease and away mark)
    if (new URL(request.url).pathname === "/keys") { const { prefix } = await request.json(); return Response.json([...(await this.raw.storage.list({ prefix })).keys()]) }
    return super.fetch(request)
  }
}
const sha256 = async (text) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("")
// (the function object of an actor's calls, or of a function's calls whose key their caller gave)
const objectOf = async (q) => "shem.fn/" + await sha256(q.scope !== undefined ? q.scope : "key:" + JSON.stringify([q.fn, ""]))
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith("/t/")) return hosted.worker.fetch(request, env, ctx)
    const q = Object.fromEntries(url.searchParams)
    const at = (name) => env.SHEM.get(env.SHEM.idFromName(name))
    switch (url.pathname) {
      case "/t/state": return Response.json({ runs: g.runs, ran: g.ran, stopped: g.stopped, keyed: g.keyed, recordedHeld: g.recordedHeld, errors: g.errors })
      case "/t/reset": g.runs = 0; g.keyed = []; g.recordedHeld = 0; g.holdRecorded = false; g.refuseTableWrite = 0; g.tableWrites = 0; g.refuseForget = false; g.ran = []; g.stopped = []; g.errors = []; g.hold?.waiting.forEach((r) => r()); g.hold = undefined; return new Response("ok")
      case "/t/hold": g.hold = { waiting: [] }; return new Response("ok")
      case "/t/release": { const h = g.hold; g.hold = undefined; h?.waiting.forEach((r) => r()); return new Response("ok") }
      // (the runs held so far stay held for ever, as a run in an object evicted is gone; later ones are not held)
      case "/t/drop": g.hold = undefined; return new Response("ok")
      case "/t/holdRecorded": g.holdRecorded = true; return new Response("ok")
      case "/t/refuseForget": g.refuseForget = q.on === "1"; return new Response("ok")
      case "/t/refuse": g.refuseTableWrite = Number(q.n); g.tableWrites = 0; return new Response("ok")
      case "/t/keys": return at(await objectOf(q)).fetch("https://shem/keys", { method: "POST", body: JSON.stringify({ prefix: q.prefix }) })
      case "/t/evict": { try { await at(await objectOf(q)).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {} return new Response("evicted") }
      // (an actor's call, as its outbox delivers it to its function object: scoped by the actor, with its first send)
      case "/t/raw": {
        const handle = "raw-" + crypto.randomUUID()
        const wire = { t: "call", handle, name: q.name, argument: { x: Number(q.x) }, key: q.key, replyTo: { kind: "void" }, scope: q.scope, sent: Number(q.sent) }
        // (to the function object of \`obj\`, if given: CF-FT6's two scopes in one object, so only the key tells them apart)
        const r = await at(await objectOf({ scope: q.obj ?? q.scope })).fetch("https://shem/fn", { method: "POST", body: JSON.stringify({ wire }) })
        return new Response(handle, { status: r.status })
      }
    }
    return new Response("not found", { status: 404 })
  }
}
`
// ---------------------------------------------------------------- the Workers

const dir = tempDir(join(tmpdir(), "shem-cf-function-table-"))
/** Each runtime's log, both streams, as its lines come, and each stream's end (a mutant's load marks are read from it
 *  once the runtimes have stopped: the header). */
const logs = []
const worker = async (name, options) => {
  const out = join(dir, `${name}.mjs`)
  await build({ stdin: { contents: source(options), resolveDir: src, loader: "ts" }, bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
    outfile: out, external: ["cloudflare:*"], logLevel: "error" })
  const log = { text: "", ended: [] }
  logs.push(log)
  return new Miniflare({ modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"], durableObjects: { SHEM: "ShemActor" },
    handleRuntimeStdio: (stdout, stderr) => { for (const st of [stdout, stderr]) { st.on("data", (b) => { log.text += b }); log.ended.push(new Promise((done) => st.on("close", done))) } } })
}
const plain = await worker("plain")
// (Workers whose tables hold one call, or keep no end past 8 bytes)
const one = await worker("one", { callTableBounds: { count: 1 } })
const ran = await worker("ran", { callTableBounds: { endBytes: 8 } })

// ---------------------------------------------------------------- the calls

const Arg = { x: Schema.Number, n: Schema.optional(Schema.Number) }
const FtSafe = Fn.define("ftsafe", { argument: Arg, result: Schema.String })
const FtUnsafe = Fn.define("ftunsafe", { argument: Arg, result: Schema.String, replay: "unsafe" })
const FtStream = Fn.define("ftstream", { argument: Arg, emits: Schema.String, result: Schema.String })
const FtLoose = Fn.define("ftloose", { argument: Arg, result: Schema.String })
const FtOuter = Fn.define("ftouter", { argument: Arg, result: Schema.String })
const KsMode = Schema.Literals(["leaf", "own", "sibling", "actor", "build", "caller"])
const FtKs = Fn.define("ftks", { argument: { mode: KsMode }, result: Schema.String })
const FtKsOuter = Fn.define("ftksouter", { argument: { mode: KsMode, key: Schema.String }, result: Schema.String })
/** What a caller heard of a call's end: `v:<value>`, `u:<reason>` for an `Unavailable` (`u:Unconfirmed` one that may
 *  have run), `i` interrupted, `f:<error>` a failure. */
const describe = (exit) => {
  if (Exit.isSuccess(exit)) return `v:${String(exit.value)}`
  const d = exit.cause.reasons.find((r) => Cause.isDieReason(r))
  const defect = d !== undefined ? d.defect : undefined
  if (defect instanceof ShemProvider.Unavailable) return `u:${defect.reason._tag}`
  if (Cause.hasInterruptsOnly(exit.cause)) return "i"
  const f = exit.cause.reasons.find((r) => Cause.isFailReason(r))
  return f !== undefined ? `f:${String(f.error)}` : `d:${String(defect)}`
}
const client = (mf) => ShemProvider.remote({ functions: [FtSafe, FtUnsafe, FtStream, FtLoose, FtOuter, FtKs, FtKsOuter] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch: (i, init) => send(mf, i, init) })), Layer.provide(Logger.layer([])))
const clients = new Map([plain, one, ran].map((mf) => [mf, client(mf)]))
const keyed = (key) => (e) => Idempotency.withIdempotencyKey(e, key)
/** A call of `f` with key `key`, through `Http.provider`, as a fiber: what its caller heard of its end. */
const fork = (mf, f, x, key) => Effect.runFork(Effect.map(Effect.exit(Effect.provide(keyed(key)(Fn.client(f)({ x })), clients.get(mf))), describe))
const call = (mf, f, x, key) => Effect.runPromise(Fiber.join(fork(mf, f, x, key)))
/** A call of `f` with no key its caller gave: what its caller heard of its end. */
const callUnkeyed = (mf, f, x) => Effect.runPromise(Effect.map(Effect.exit(Effect.provide(Fn.client(f)({ x }), clients.get(mf))), describe))
/** A streaming call with key `key`, as a fiber: its elements as heard (pushed into `heard` as they come), and its end. */
const forkStream = (mf, x, key, heard = []) => Effect.runFork(Effect.map(Effect.exit(Effect.provide(Ch.runForEach(keyed(key)(Fn.client(FtStream)({ x })), (e) => Effect.sync(() => { heard.push(e) })), clients.get(mf))), (exit) => [...heard, describe(exit)].join(" ")))
const callStream = (mf, x, key) => Effect.runPromise(Fiber.join(forkStream(mf, x, key)))
const join_ = (fiber, what) => Effect.runPromise(Effect.timeoutOrElse(Fiber.join(fiber), { duration: WAIT, orElse: () => Effect.die(new Error(`${what}: not within ${WAIT} ms`)) }))
// (the test routes that only read, `state` and `keys`, a GET, sent again when workerd closed its kept-open connection
// unread; every other a write, unkeyed, never sent again: ticket 624)
const READS = new Set(["state", "keys"])
const t = async (mf, path, query = {}) => {
  const r = await send(mf, `http://shem/t/${path}?${new URLSearchParams(Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])))}`, READS.has(path) ? { signal: AbortSignal.timeout(WAIT) } : { method: "POST", /* write */ signal: AbortSignal.timeout(WAIT) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`/t/${path}: ${r.status} ${text}`)
  return text
}
const state = async (mf) => JSON.parse(await t(mf, "state"))
/** Wait until `ok(state)` holds, failing with `what` (and the state) after `WAIT`. */
const until = async (mf, ok, what) => {
  const start = Date.now()
  for (;;) {
    const s = await state(mf)
    if (ok(s)) return s
    if (Date.now() - start > WAIT) throw new Error(`${what}: not within ${WAIT} ms (${JSON.stringify({ runs: s.runs, keyed: s.keyed })})`)
    await new Promise((r) => setTimeout(r, 25))
  }
}
/** The keys the function object of \`fn\` (its calls with a key their caller gave) holds under \`prefix\`. */
const keysOf = async (mf, fn, prefix) => JSON.parse(await t(mf, "keys", { fn, prefix }))
/** The claims' answers told so far, in order (each `<how> <handle>`). */
const claims = (s) => s.keyed.filter((k) => /^(new|attached|kept|unconfirmed|refused) /.test(k))
const count = (s, how) => s.keyed.filter((k) => k.startsWith(`${how} `)).length
/** An actor's call of `name`, delivered raw to its function object (scope `scope`, first sent at `sent`; to the one of
 *  `obj` where given). */
const actorCall = (mf, name, x, key, scope, sent, obj) => t(mf, "raw", { name, x, key, scope, sent, ...(obj !== undefined ? { obj } : {}) })

let failed = false
const check = async (name, f) => {
  if (!name.startsWith(only)) return
  for (const mf of [plain, one, ran]) await t(mf, "reset")
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
  for (const mf of [plain, one, ran]) await t(mf, "release").catch(() => {})
}

// ---------------------------------------------------------------- the checks

const saved = console.error
try {
  console.error = () => {}
  await check("CF-FT1 a duplicate while the call runs attaches to it: one run", async () => {
    await t(plain, "hold")
    const a = fork(plain, FtSafe, 1, "k1")
    await until(plain, (s) => s.runs === 1, "the first run")
    const b = fork(plain, FtSafe, 1, "k1")
    await until(plain, (s) => count(s, "attached") === 1, "the duplicate attached")
    await t(plain, "release")
    assert.deepEqual([await join_(a, "the first call's end"), await join_(b, "the duplicate's end")], ["v:1:1", "v:1:1"], "the duplicate attached: one end for both")
    assert.equal((await state(plain)).runs, 1, "one run")
    // (a stream: the attached call hears what was emitted so far, then the rest)
    await t(plain, "hold")
    const first = []
    const s1 = forkStream(plain, 2, "k2", first)
    const t0 = Date.now()
    while (first.length < 1) { if (Date.now() - t0 > WAIT) throw new Error(`the stream's first element: not within ${WAIT} ms`); await new Promise((r) => setTimeout(r, 10)) }
    const second = []
    const s2 = forkStream(plain, 2, "k2", second)
    await until(plain, (s) => count(s, "attached") === 2, "the stream's duplicate attached")
    // (what was emitted so far, heard while the run is still held: a duplicate that misses it hears nothing yet)
    for (const t1 = Date.now(); second.length < 1;) {
      if (Date.now() - t1 > WAIT) throw new Error(`the stream attached: its elements so far, heard while the run is held: none within ${WAIT} ms`)
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.equal(second[0], "e2.0", "the stream attached: its elements so far")
    await t(plain, "release")
    assert.deepEqual([await join_(s1, "the stream's end"), await join_(s2, "the stream duplicate's end")], ["e2.0 e2.1 e2.2 v:2:2", "e2.0 e2.1 e2.2 v:2:2"], "the stream attached: its elements so far, then the rest")
    assert.equal((await state(plain)).runs, 2, "one run of the stream")
  })

  await check("CF-FT2 a duplicate after the end gets the kept end, after an eviction too; two timed triggers with one key run once", async () => {
    assert.equal(await call(plain, FtSafe, 3, "k3"), "v:3:1")
    assert.equal(await call(plain, FtSafe, 3, "k3"), "v:3:1", "a new call with the same key: the kept end")
    assert.equal((await state(plain)).runs, 1, "one run")
    await t(plain, "evict", { fn: "ftsafe" })
    assert.equal(await call(plain, FtSafe, 3, "k3"), "v:3:1", "after its object's eviction: the kept end")
    assert.equal((await state(plain)).runs, 1, "and nothing ran again")
    // (two timed triggers with one key: one run, and a call with the key hears it)
    const at = new Date(Date.now() + 300)
    await Effect.runPromise(Effect.provide(keyed("k4")(Fn.client(FtSafe).triggerAt(at, { x: 4 })), clients.get(plain)))
    await Effect.runPromise(Effect.provide(keyed("k4")(Fn.client(FtSafe).triggerAt(at, { x: 4 })), clients.get(plain)))
    const s = await until(plain, (s) => claims(s).filter((c) => / ft-/.test(c)).length === 2 && count(s, "recorded") === 2, "the two triggers claimed, one recorded")
    assert.equal(s.runs, 2, `two timed triggers with one key ran once (${claims(s).join(", ")})`)
    assert.equal(await call(plain, FtSafe, 4, "k4"), "v:4:2", "a call with the triggers' key hears their run")
    assert.equal((await state(plain)).runs, 2)
  })

  await check("CF-FT3 the watermark: an actor's call first sent at or below an evicted call's is Unconfirmed and does not run", async () => {
    await actorCall(one, "ftsafe", 5, "a", "asker/one", 1_000)
    await until(one, (s) => count(s, "recorded") === 1, "the first call recorded")
    await actorCall(one, "ftsafe", 5, "b", "asker/one", 2_000)
    await until(one, (s) => count(s, "recorded") === 2, "the second call recorded")
    assert.equal((await state(one)).runs, 2, "two keys, two runs; the first evicted (a window of one)")
    // (the evicted key again, first sent when it was: at or below the watermark)
    await actorCall(one, "ftsafe", 5, "a", "asker/one", 1_000)
    const s = await until(one, (s) => claims(s).length === 3, "the evicted key's claim")
    assert.match(claims(s)[2], /^unconfirmed /, "the evicted key is Unconfirmed")
    assert.equal(s.runs, 2, "and does not run")
    await actorCall(one, "ftsafe", 5, "c", "asker/one", 3_000)
    await until(one, (s) => count(s, "recorded") === 3, "a key first sent after the watermark recorded")
    assert.equal((await state(one)).runs, 3, "a key first sent after the watermark runs")
  })

  const ft4 = async (f, key, after, runs) => {
    await t(plain, "reset")
    await t(plain, "hold")
    const cut = fork(plain, f, 6, key)
    await until(plain, (s) => s.runs === 1, "the run")
    // (the run held for ever, as one in an object evicted is gone; its caller reconnects to the object, which claims
    // the key again)
    await t(plain, "drop")
    await t(plain, "evict", { fn: f.name })
    assert.equal(await join_(cut, `${f.name}: the cut call's end`), after, `${f.name}: the caller, reconnected after the eviction`)
    const s = await state(plain)
    assert.equal(s.runs, runs, `${f.name}: ${runs} runs begun (${s.keyed.join(", ")})`)
    assert.equal(await call(plain, f, 6, key), after, `${f.name}: the same key after its object was evicted mid-run`)
    assert.equal((await state(plain)).runs, runs, `${f.name}: and nothing more ran`)
  }
  await check("CF-FT4 the object is evicted mid-run: a safe function runs again, an unsafe one is Unconfirmed", async () => {
    await ft4(FtSafe, "k6", "v:6:2", 2)
    await ft4(FtUnsafe, "k6u", "u:Unconfirmed", 1)
  })

  await check("CF-FT5 a streaming call's duplicate after the end hears its elements and end; one over endBytes is Unconfirmed", async () => {
    assert.equal(await callStream(plain, 7, "k7"), "e7.0 e7.1 e7.2 v:7:1")
    assert.equal(await callStream(plain, 7, "k7"), "e7.0 e7.1 e7.2 v:7:1", "the stream's duplicate hears its elements and end")
    assert.equal((await state(plain)).runs, 1)
    assert.equal(await call(ran, FtSafe, 8, "k8"), "v:8:1")
    assert.equal(await call(ran, FtSafe, 8, "k8"), "u:Unconfirmed", "an end over endBytes is kept as ran: Unconfirmed")
    assert.equal((await state(ran)).runs, 1, "and nothing ran again")
  })

  // (an actor's calls reach its own function object, so two actors' tables are apart there already; delivered to one
  // object, only the key's scope keeps them apart)
  await check("CF-FT6 the scope is part of the key: two actors' calls of one key are two runs", async () => {
    await actorCall(plain, "ftsafe", 9, "k", "asker/one", 1_000)
    await until(plain, (s) => count(s, "recorded") === 1, "the first actor's call recorded")
    await actorCall(plain, "ftsafe", 9, "k", "asker/two", 1_000, "asker/one")
    // (its claim read as it is told: a key without its scope is answered from the table, kept, and never recorded)
    const second = await until(plain, (s) => claims(s).length === 2, "the second actor's call claimed")
    assert.match(claims(second)[1], /^new /, `two actors' calls of one key: two runs (${claims(second).join(", ")})`)
    await until(plain, (s) => count(s, "recorded") === 2, "the second actor's call recorded")
    assert.equal((await state(plain)).runs, 2, "two actors' calls of one key: two runs")
    await actorCall(plain, "ftsafe", 9, "k", "asker/one", 1_000)
    const s = await until(plain, (s) => claims(s).length === 3, "the first actor's call again")
    assert.match(claims(s)[2], /^kept /, "one actor's call of its key again: the kept end")
    assert.equal(s.runs, 2, "and it does not run")
  })

  await check("CF-FT7 the object is evicted between the end's record and its send: the caller hears the kept end, one run", async () => {
    await t(plain, "holdRecorded")
    const cut = fork(plain, FtSafe, 10, "k10")
    await until(plain, (s) => s.recordedHeld === 1, "the end recorded, its sends held")
    await t(plain, "evict", { fn: "ftsafe" })
    assert.equal(await join_(cut, "the cut call's end"), "v:10:1", "the caller, reconnected, hears the kept end")
    const s = await state(plain)
    assert.match(claims(s).at(-1) ?? "", /^kept /, `the object answers the call from its table (${s.keyed.join(", ")})`)
    assert.equal(await call(plain, FtSafe, 10, "k10"), "v:10:1", "the same key hears the kept end")
    assert.equal((await state(plain)).runs, 1, "one run")
  })

  await check("CF-FT9 an end whose record the storage refuses is withheld: Unconfirmed, and the key runs again", async () => {
    // (the shard's first write is the claim's; its second, the end's record, is refused)
    await t(plain, "refuse", { n: 2 })
    assert.equal(await call(plain, FtSafe, 11, "k11"), "u:Unconfirmed", "an end whose record the storage refused is withheld: Unconfirmed")
    await t(plain, "refuse", { n: 0 })
    assert.equal((await state(plain)).runs, 1)
    assert.equal(await call(plain, FtSafe, 11, "k11"), "v:11:2", "nothing was recorded: the same key runs again")
  })

  await check("CF-FT10 a result its Schema refuses is a crash: interrupted, reported once, and its duplicate hears the same end without running", async () => {
    assert.equal(await call(plain, FtLoose, 12, "k12"), "i", "a result its Schema refuses: the call ends interrupted")
    // (found by its own text, "does not encode": the name is what defectReport's wording adds, checked below)
    await until(plain, (s) => s.errors.some((e) => e.includes("does not encode")), "the crash's report")
    assert.equal(await call(plain, FtLoose, 12, "k12"), "i", "its duplicate hears the same end")
    const s = await state(plain)
    assert.equal(s.runs, 1, "without running")
    const reports = s.errors.filter((e) => e.includes("does not encode"))
    assert.equal(reports.length, 1, `reported once: ${reports.join(" | ")}`)
    assert.match(reports[0], /^ftloose: a defect; its call ends interrupted: /, "in defectReport's wording")
  })

  const ft11 = async (f, key, after, runs) => {
    await t(plain, "reset")
    await t(plain, "hold")
    const gone = fork(plain, f, 13, key)
    await until(plain, (s) => s.runs === 1, "the run")
    await Effect.runPromise(Fiber.interrupt(gone))
    const s = await until(plain, (s) => count(s, "left") === 1, `${f.name}: every caller gone, the run left`)
    await t(plain, "release")
    assert.equal(await call(plain, f, 13, key), after, `${f.name}: the same key after a run every caller left (${s.keyed.join(", ")})`)
    assert.equal((await state(plain)).runs, runs, `${f.name}: ${runs} runs`)
  }
  await check("CF-FT11 a run whose every caller went away did not end: the key runs again (or is Unconfirmed when unsafe)", async () => {
    await ft11(FtSafe, "k13", "v:13:2", 2)
    await ft11(FtUnsafe, "k13u", "u:Unconfirmed", 1)
  })

  await check("CF-FT12 a run whose first caller goes away while a call is attached goes on for it", async () => {
    await t(plain, "hold")
    const first = fork(plain, FtSafe, 14, "k14")
    await until(plain, (s) => s.runs === 1, "the run")
    const second = fork(plain, FtSafe, 14, "k14")
    await until(plain, (s) => count(s, "attached") === 1, "the duplicate attached")
    // (its lease and away mark: the caller's, kept with its call while it waits)
    const owner = claims(await state(plain)).find((k) => k.startsWith("new "))?.slice("new ".length)
    const marks = async () => [...await keysOf(plain, "ftsafe", `clease:${owner}`), ...await keysOf(plain, "ftsafe", `caway:${owner}`)]
    assert.deepEqual(await marks(), [`clease:${owner}`], "the first caller's lease is kept while it waits")
    await Effect.runPromise(Fiber.interrupt(first))
    await until(plain, (s) => count(s, "gone") >= 1, "the first caller gone")
    // (deleted as its caller is found gone, so it is not fenced again every CALLER_LEASE while the run goes on; the
    // delete is in the step that tells "gone", after the telling)
    const start = Date.now()
    for (let left = await marks(); left.length > 0; left = await marks()) {
      // (told once while it waits too: a caller gone told again, by its end's repeat or its unrenewed lease's fence, is
      // seen as it is told, not only after the wait)
      const told = await state(plain)
      assert.ok(count(told, "gone") <= 1, `the first caller gone is told once (${told.keyed.join(", ")})`)
      if (Date.now() - start > WAIT) throw new Error(`the first caller gone: its lease and away mark deleted: not within ${WAIT} ms (${left.join(", ")})`)
      await new Promise((r) => setTimeout(r, 25))
    }
    await t(plain, "release")
    assert.equal(await join_(second, "the attached call's end"), "v:14:1", "the run goes on for the attached call, which hears its end")
    assert.equal(await call(plain, FtSafe, 14, "k14"), "v:14:1", "the same key then hears the kept end")
    const s = await state(plain)
    assert.equal(s.runs, 1, "one run")
    // (told once, though its end comes twice, the request's abort and the Worker's stop: asked once both have come, not
    // by the wait above, which could see one between the two)
    assert.equal(count(s, "gone"), 1, `the first caller gone is told once (${s.keyed.join(", ")})`)
  })
  await check("CF-FT13 Effect code's call of a function with a key it gave goes through its table: one run", async () => {
    const heard = [await callUnkeyed(plain, FtOuter, 15), await callUnkeyed(plain, FtOuter, 15)]
    const s = await state(plain)
    assert.deepEqual(heard, ["v:15:1", "v:15:1"], `a function's two calls of another with one key it gave: one run (${s.keyed.join(", ")})`)
    assert.equal(s.runs, 1, "a function's two calls of another with one key it gave: one run")
    assert.deepEqual([count(s, "new"), count(s, "kept")], [1, 1], `the second answered from the table (${s.keyed.join(", ")})`)
  })
  await check("CF-FT14 a kept run has its host's services, its own and its siblings' clients and the actors its Layer names, never its caller's (decision 1063)", async () => {
    let n = 0
    const ks = (argument, key) => Effect.runPromise(Effect.map(Effect.exit(Effect.provide(key === undefined ? Fn.client(FtKs)(argument) : keyed(key)(Fn.client(FtKs)(argument)), clients.get(plain))), describe))
    const outer = (mode) => Effect.runPromise(Effect.map(Effect.exit(Effect.provide(Fn.client(FtKsOuter)({ mode, key: `ks-in-${n++}` }), clients.get(plain))), describe))
    assert.equal(await ks({ mode: "build" }, `ks-${n++}`), "v:build seen", "kept: its run sees its build service")
    assert.equal(await ks({ mode: "own" }, `ks-${n++}`), "v:own v:leaf", "kept: its run calls its own client")
    assert.equal(await ks({ mode: "sibling" }, `ks-${n++}`), "v:sibling v:leaf", "kept: its run calls a sibling's client, merged beside it")
    assert.equal(await ks({ mode: "actor" }, `ks-${n++}`), "v:actor v:0", "kept: its run calls an actor the Worker hosts, named in its Layer")
    assert.equal(await outer("caller"), "v:caller not seen", "kept, from Effect code in a function object: its run does not see a service only its caller provides")
    assert.equal(await outer("sibling"), "v:sibling v:leaf", "kept, from Effect code in a function object: its run calls a sibling's client")
    assert.equal(await ks({ mode: "build" }), "v:build seen", "plain: the call sees its build service")
  })
  await check("CF-FT15 a call whose caller heard its end does not run again", async () => {
    // (its end's record refused, so its caller hears Unconfirmed; its forgetting refused, so the call stays kept)
    await t(plain, "refuse", { n: 2 })
    await t(plain, "refuseForget", { on: 1 })
    assert.equal(await call(plain, FtSafe, 16, "k16"), "u:Unconfirmed", "its end's record refused: Unconfirmed")
    const heardAt = Date.now()
    const s0 = await until(plain, (s) => s.errors.some((e) => e.includes("forgetting a call that has ended was refused")), "its forgetting refused")
    const handle = s0.keyed.find((k) => k.startsWith("new "))?.slice("new ".length)
    assert.ok(handle !== undefined, `its claim: ${s0.keyed.join(", ")}`)
    // (a run again held; the object evicted before the call is forgotten, then loaded at once by another call, held
    // too, so that a run again from that load comes as early as it can; the call kept is looked at until it is
    // forgotten, or past its caller's lease, when the alarm looks at it again)
    await t(plain, "hold")
    await t(plain, "evict", { fn: "ftsafe" })
    await t(plain, "refuseForget", { on: 0 })
    fork(plain, FtSafe, 17, "k17")
    const kept = async () => (await keysOf(plain, "ftsafe", "fcall:")).includes(`fcall:${handle}`)
    while (await kept() && Date.now() - heardAt <= STOP_BOUND) await new Promise((r) => setTimeout(r, 25))
    const s = await state(plain)
    const again = s.ran.filter((x) => x === 16).length - 1
    process.stdout.write(`# CF-FT15: ${again} run(s) again of the call, ${(await kept()) ? "still kept" : "forgotten"} ${Date.now() - heardAt} ms after its caller heard its end\n`)
    assert.equal(again, 0, `a call whose caller heard its end ran again: ${JSON.stringify({ ran: s.ran, stopped: s.stopped })}`)
    assert.ok(!(await kept()), `the call whose caller heard its end is still kept ${STOP_BOUND} ms on`)
  })
} finally {
  console.error = saved
  for (const mf of [plain, one, ran]) await mf.dispose().catch(() => {})
  // (a mutant's load marks, which its judge reads from this file's output, each once: test/function-table-mutants.mjs;
  // bounded, so a log stream that never ends is no hang)
  await Promise.race([Promise.all(logs.flatMap((l) => l.ended)), new Promise((done) => setTimeout(done, 20_000))])
  for (const l of new Set(logs.flatMap((log) => log.text.split("\n")).filter((l) => l.includes("shem-mutant-mark ")))) console.log(l.slice(l.indexOf("shem-mutant-mark ")))
}
process.exit(failed ? 1 : 0)
