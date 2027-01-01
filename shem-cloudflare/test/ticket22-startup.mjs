// Ticket 22, on Miniflare: a `functions` Layer that cannot be built (a `ShemProvider.remote` naming a function nothing
// implements, or a Layer that fails) is reported as the Worker starts, with the error memory reports when its program
// starts, not at the first call. `host` builds the Layer once in the module's global scope (where Cloudflare runs a
// Worker's startup, and where `wrangler` refuses a deploy that throws), so the Worker does not start. A Layer that
// cannot be built there (it waits on something asynchronous, or calls what workerd refuses in the global scope) is
// built on the first `/fn/` request instead, answered its error while it does not build; actor routes and `/call` need
// no function and are served at once, even while a Layer never finishes building; a `/fn/` request waits for it at most
// 30 s, then is answered 503 with Retry-After. (The Layer was built only in a function object, on its first call: the
// Worker started, served actors, and each call of the function ended interrupted, the error only logged.) A deferred
// build whose /fn/ request is let go before it ends is not left cached for later requests, which then waited on a build
// workerd had cancelled with its request (T22-CF7, ticket 118 F3): the build, held with its request, ends and serves
// the next request, none other built in the Worker (T22-CF8), and is forgotten, the next request beginning its own
// (T22-CF9).
//
// `SHEM_T22_ONLY=<prefix>`: only the checks whose names start with it (test/startup-mutants.mjs's target). A mutant
// copy's edited file runs inside workerd: its mark is the line it logs there (`markByLog`, ticket 173), and this file
// prints each such line of its runtimes' logs once they have stopped.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Cause from "effect/Cause"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Shem from "shem"
import { tempDir } from "./temp.mjs"

// the functions: the same on Cloudflare and on memory (each given `Effect`, `Layer`, `Schema` and Shem's modules)
const program = `
const Missing = Fn.define("missing22cf", { argument: Schema.Number, result: Schema.Number })
const Use = Fn.define("use22cf", { argument: Schema.Number, result: Schema.Number })
const use = Fn.implement(Use)((n) => Fn.client(Missing)(n))
// (a build that waits on a gate the test opens: a fetch of http://gate22/, which the test's outbound service answers
// only once it opens the gate (\`release\`). The fetch is the build's own I/O, in the request that began it, as a real
// build's is, so workerd cancels it once that request has completed unless the request is held for it (\`waitUntil\`).
// Each build after startup is counted as it begins and as it ends (the startup build cannot fetch, \`ready\`))
const gate = (globalThis.__t22gate ??= { ready: false, begun: 0, ended: 0 })
const gated = Layer.effectDiscard(Effect.promise(async () => {
  const counted = gate.ready
  if (counted) gate.begun++
  await (await fetch("http://gate22/")).text()
  if (counted) gate.ended++
}))
const layers = {
  // a remote function nothing implements
  missing: use.pipe(Layer.provide(ShemProvider.remote({ functions: [Missing] }))),
  // the control: implemented
  present: use.pipe(Layer.provide(ShemProvider.remote({ functions: [Missing] })), Layer.provide(ShemProvider.register(Missing).pipe(Layer.provideMerge(Fn.implement(Missing)((n) => Effect.succeed(n + 1)))))),
  // a Layer that fails, and one that dies
  fails: use.pipe(Layer.provide(Layer.effectDiscard(Effect.fail(new Error("Broken22cf: no credentials"))))),
  dies: use.pipe(Layer.provide(Layer.effectDiscard(Effect.die(new Error("the functions Layer does not build"))))),
  // a remote function nothing implements, named after something asynchronous (not buildable in the global scope)
  later: use.pipe(Layer.provide(Layer.unwrap(Effect.as(Effect.sleep(1), ShemProvider.remote({ functions: [Missing] }))))),
  // a Layer that never finishes building
  never: use.pipe(Layer.provide(Layer.unwrap(Effect.never))),
  // a Layer that dies with an error of its own whose message mentions the global scope: no refusal of the runtime's
  dying: use.pipe(Layer.provide(Layer.effectDiscard(Effect.die(new Error("no global scope configured for the functions"))))),
  // the control: implemented, its build calling what a Worker's global scope refuses (generating random values), so
  // built on the first request instead
  // the control's Layer, its build waiting on the gate (not buildable in the global scope, where it waits too)
  gated: use.pipe(Layer.provide(ShemProvider.remote({ functions: [Missing] })), Layer.provide(ShemProvider.register(Missing).pipe(Layer.provideMerge(Fn.implement(Missing)((n) => Effect.succeed(n + 1))))), Layer.provide(gated)),
  random: use.pipe(Layer.provide(ShemProvider.remote({ functions: [Missing] })), Layer.provide(ShemProvider.register(Missing).pipe(Layer.provideMerge(Fn.implement(Missing)((n) => Effect.succeed(n + 1))))),
    Layer.provide(Layer.effectDiscard(Effect.sync(() => crypto.getRandomValues(new Uint8Array(4))))))
}
`
const memoryError = (which) => {
  const layers = new Function("Effect", "Layer", "Schema", "Fn", "ShemProvider", `${program}; return layers`)(Effect, Layer, Schema, Shem.Fn, Shem.ShemProvider)
  const exit = Effect.runSyncExit(Effect.scoped(Layer.build(layers[which].pipe(Layer.provideMerge(Shem.ShemProvider.memory)))))
  return exit
}
const dir = tempDir(join(tmpdir(), "shem-cf-t22-"))
/** Each runtime's log, both streams, and each stream's end (a mutant's load marks are read from it once the runtimes
 *  have stopped: the header). */
const logs = []
const worker = async (which) => {
  const source = `
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"
${program}
const Echo = Actor.define("echo22cf", { methods: { echo: { argument: Schema.String, result: Schema.String } } })
const echo = Actor.implement(Echo)({ methods: { echo: ({ argument, succeed }) => [succeed(argument)] } })
const { ShemActor, worker } = host({ actors: [echo], functions: layers.${which} })
export { ShemActor }
gate.ready = true
// (the gated builds begun and ended so far)
export default { fetch: (request, env, ctx) => {
  if (new URL(request.url).pathname === "/t22/state") return Response.json({ begun: gate.begun, ended: gate.ended })
  return worker.fetch(request, env, ctx)
} }
`
  const out = join(dir, `${which}.mjs`)
  const log = { text: "", ended: [] }
  logs.push(log)
  await build({
    stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
    bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
    outfile: out, external: ["cloudflare:*"], logLevel: "error"
  })
  // (the gate: http://gate22/ answered once the test opens it, \`release\`, and at once after)
  const shut = { open: false, waiting: [] }
  const mf = new Miniflare({
    modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { SHEM: "ShemActor" },
    outboundService: () => shut.open ? new Response("open") : new Promise((r) => { shut.waiting.push(() => r(new Response("open"))) }),
    handleRuntimeStdio: (stdout, stderr) => { for (const st of [stdout, stderr]) { st.on("data", (b) => { log.text += b }); log.ended.push(new Promise((done) => st.on("close", done))) } }
  })
  mf.release = () => { shut.open = true; for (const f of shut.waiting.splice(0)) f() }
  return mf
}
let failed = false
const only = process.env.SHEM_T22_ONLY ?? ""
const check = async (name, f) => {
  if (!name.startsWith(only)) return
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
/** What starting the Worker and sending it one request comes to: its answer, or the error it would not start with. */
const firstRequest = async (which) => {
  const mf = await worker(which)
  try {
    const r = await mf.dispatchFetch("http://shem/echo22cf/arg%3A/echo", { method: "POST", body: '"hi"', signal: AbortSignal.timeout(10000) })
    return { status: r.status, text: await r.text() }
  } catch (e) { return { refused: String(e?.message ?? e) } }
  finally { await mf.dispose().catch(() => {}) }
}
const post = async (mf, path, body, ms = 10000) => {
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
    return { status: r.status, text: await r.text() }
  } catch (e) { if (e?.name === "TimeoutError") return { timedOut: true }; throw e }
}
/** The gated builds begun and ended so far (\`gate\`). */
const gateState = async (mf) => JSON.parse((await post(mf, "/t22/state", "")).text)
/** Wait until \`ok(gate state)\` holds, failing with \`what\` after 30 s (it only fails a check: a build's begin or end
 *  that never comes; each is a few requests of one Worker, well under a second on a loaded machine). */
const until = async (mf, ok, what) => {
  const start = Date.now()
  for (;;) {
    const g = await gateState(mf)
    if (ok(g)) return g
    if (Date.now() - start > 30_000) throw new Error(`${what}: not within 30000 ms (${JSON.stringify(g)})`)
    await new Promise((r) => setTimeout(r, 25))
  }
}
const saved = console.error
try {
  console.error = () => {}
  await check("T22-CF1 a remote function nothing implements stops the Worker starting, with the error memory reports", async () => {
    const memory = memoryError("missing")
    assert.ok(Exit.isFailure(memory), "the control: memory fails")
    const expected = Cause.squash(memory.cause).message
    assert.match(expected, /Unavailable: the function missing22cf \(not registered/)
    const got = await firstRequest("missing")
    assert.ok("refused" in got, `the Worker started and answered: ${JSON.stringify(got)}`)
    assert.ok(got.refused.includes(expected), `the Worker's startup error is not memory's: ${got.refused} (memory: ${expected})`)
  })
  await check("T22-CF2 the control: with the function implemented, the Worker starts and serves", async () => {
    assert.ok(Exit.isSuccess(memoryError("present")))
    assert.deepEqual(await firstRequest("present"), { status: 200, text: '"hi"' })
  })
  await check("T22-CF3 a functions Layer that fails, or dies, stops the Worker starting, with memory's error", async () => {
    for (const which of ["fails", "dies"]) {
      const memory = memoryError(which)
      assert.ok(Exit.isFailure(memory), `the control: memory fails (${which})`)
      const squashed = Cause.squash(memory.cause)
      const expected = squashed.message
      const got = await firstRequest(which)
      assert.ok("refused" in got, `${which}: the Worker started and answered: ${JSON.stringify(got)}`)
      assert.ok(got.refused.includes(expected), `${which}: the Worker's startup error is not memory's: ${got.refused} (memory: ${expected})`)
    }
  })
  await check("T22-CF4 a Layer that cannot be built at startup (asynchronous) is built on the first /fn/ request, answered its error; actor routes and /call are served meanwhile", async () => {
    const memory = await Effect.runPromiseExit(Effect.scoped(Layer.build(new Function("Effect", "Layer", "Schema", "Fn", "ShemProvider", `${program}; return layers`)(Effect, Layer, Schema, Shem.Fn, Shem.ShemProvider).later.pipe(Layer.provideMerge(Shem.ShemProvider.memory)))))
    assert.ok(Exit.isFailure(memory), "the control: memory fails")
    const expected = Cause.squash(memory.cause).message
    const mf = await worker("later")
    try {
      const fn = await post(mf, "/fn/use22cf", "1")
      assert.equal(fn.status, 500, fn.text)
      assert.ok(fn.text.includes(expected), `/fn/use22cf was not answered the Layer's error: ${fn.text} (memory: ${expected})`)
      assert.deepEqual(await post(mf, "/echo22cf/arg%3A/echo", '"hi"'), { status: 200, text: '"hi"' })
      assert.deepEqual(await post(mf, "/call", JSON.stringify({ actor: "echo22cf", key: "arg:", method: "echo", argument: "hi" })), { status: 200, text: '{"_tag":"Success","value":"hi"}\n' })
    } finally { await mf.dispose() }
  })
  await check("T22-CF5 a functions Layer that never finishes building leaves actor routes and /call served; a /fn/ call waits on it 30 s, then is answered 503, Unavailable NotStarted (ran: false) through core's mapping; through Http.provider, a function's triggerAt dies with that Unavailable rather than waiting for ever", async () => {
    const mf = await worker("never")
    try {
      const t0 = Date.now()
      const waiting = mf.dispatchFetch("http://shem/fn/use22cf", { method: "POST", body: "1", signal: AbortSignal.timeout(60000) })
        .then(async (r) => ({ status: r.status, retry: r.headers.get("retry-after"), text: await r.text(), took: Date.now() - t0 }))
      const { Use } = new Function("Fn", "Schema", `const Use = Fn.define("use22cf", { argument: Schema.Number, result: Schema.Number }); return { Use }`)(Shem.Fn, Schema)
      const client = Shem.ShemProvider.remote({ functions: [Use] }).pipe(Layer.provideMerge(Shem.Http.provider("http://shem", { fetch: (url, init) => mf.dispatchFetch(url, init) })))
      const triggered = Effect.runPromiseExit(Effect.provide(Shem.Fn.client(Use).triggerAt(new Date(Date.now() + 120000), 1), client)).then((exit) => ({ exit, took: Date.now() - t0 }))
      assert.deepEqual(await post(mf, "/echo22cf/arg%3A/echo", '"hi"', 3000), { status: 200, text: '"hi"' })
      assert.deepEqual(await post(mf, "/call", JSON.stringify({ actor: "echo22cf", key: "arg:", method: "echo", argument: "hi" }), 3000), { status: 200, text: '{"_tag":"Success","value":"hi"}\n' })
      const w = await waiting
      assert.equal(w.status, 503, JSON.stringify({ ...w, text: w.text.slice(0, 80) }))
      // (a call not started, decision 635: core's mapping gives Retry-After only for Exhausted)
      assert.equal(w.retry, null, "no Retry-After")
      const u = JSON.parse(w.text).unavailable
      assert.deepEqual([u?.kind, u?.name, u?.reason?._tag, u?.ran], ["function", "use22cf", "NotStarted", false], `the 503 is an Unavailable NotStarted, ran: false: ${w.text.slice(0, 300)}`)
      assert.match(u.reason.detail, /its functions Layer did not finish building within 30 s/)
      assert.ok(w.took >= 29000 && w.took < 45000, `answered after ${w.took} ms`)
      const t = await triggered
      assert.ok(Exit.isFailure(t.exit) && /its functions Layer did not finish building within 30 s/.test(Cause.pretty(t.exit.cause)), `the triggerAt did not die with the Unavailable: ${Exit.isFailure(t.exit) ? Cause.pretty(t.exit.cause).slice(0, 300) : "it succeeded"}`)
      assert.ok(t.took < 45000, `the triggerAt took ${t.took} ms`)
    } finally { await mf.dispose() }
  })
  await check("T22-CF6 a Layer that dies with its own error mentioning the global scope stops the Worker starting (only workerd's refusal defers the build); the control, a build workerd refuses at startup, is built on the first /fn/ request", async () => {
    const memory = memoryError("dying")
    assert.ok(Exit.isFailure(memory), "the control: memory fails")
    const expected = Cause.squash(memory.cause).message
    const got = await firstRequest("dying")
    assert.ok("refused" in got, `the Worker started and answered: ${JSON.stringify(got)}`)
    assert.ok(got.refused.includes(expected), `the Worker's startup error is not memory's: ${got.refused} (memory: ${expected})`)
    const mf = await worker("random")
    try {
      assert.deepEqual(await post(mf, "/fn/use22cf", "1"), { status: 200, text: "2" })
    } finally { await mf.dispose() }
  })
  await check("T22-CF7 a deferred build whose /fn/ request was let go before it ended is not left cached: a later /fn/ request is served once the build can finish", async () => {
    const mf = await worker("gated")
    try {
      // (the first /fn/ request builds the Layer, which waits on the gate: it is let go at FUNCTIONS_WAIT, 503, its
      // build left mid-way. A build kept for later requests whose request had completed had its fetch cancelled with
      // it: it never ended, and every later /fn/ request waited 30 s and was answered 503)
      const first = await post(mf, "/fn/use22cf", "1", 60000)
      assert.equal(first.status, 503, `the first /fn/ request, let go mid-build: ${JSON.stringify(first).slice(0, 200)}`)
      mf.release()
      assert.deepEqual(await post(mf, "/fn/use22cf", "1", 45000), { status: 200, text: "2" }, "a /fn/ request after the first was let go mid-build is served once the build can finish")
    } finally { await mf.dispose() }
  })
  await check("T22-CF8 a deferred build goes on after the /fn/ request that began it was let go, and serves the next one: no second build", async () => {
    const mf = await worker("gated")
    try {
      // (its request let go at FUNCTIONS_WAIT, the build, held with it (waitUntil), ends once the gate opens; one whose
      // request had completed had its fetch cancelled, and never ended)
      const first = await post(mf, "/fn/use22cf", "1", 60000)
      assert.equal(first.status, 503, `the first /fn/ request, let go mid-build: ${JSON.stringify(first).slice(0, 200)}`)
      assert.deepEqual(await gateState(mf), { begun: 1, ended: 0 }, "one build begun, by the first request")
      mf.release()
      await until(mf, (g) => g.ended === 1, "the first build ends after its request was let go")
      assert.deepEqual(await post(mf, "/fn/use22cf", "1", 45000), { status: 200, text: "2" }, "the next /fn/ request is served")
      // (by the first build: the Worker builds no other; the call's function object builds the Layer of its own, one)
      assert.deepEqual(await gateState(mf), { begun: 2, ended: 2 }, "the next /fn/ request is served by the first build: none in the Worker, its function object's one")
    } finally { await mf.dispose() }
  })
  await check("T22-CF9 a deferred build whose /fn/ request was let go is forgotten: the next /fn/ request begins a build of its own", async () => {
    const mf = await worker("gated")
    try {
      const first = await post(mf, "/fn/use22cf", "1", 60000)
      assert.equal(first.status, 503, `the first /fn/ request, let go mid-build: ${JSON.stringify(first).slice(0, 200)}`)
      // (the gate still shut: a build the next request begins waits on it, so it is counted before anything is served)
      // (held, awaited only once the build is counted. A rejection meanwhile, its runtime lost or disposed while it
      // waits, is caught here so it is never an unhandled rejection, and fails the check below, named, unless the
      // check has failed already for its own reason, which then stands. Before, under build-not-forgotten, `until`
      // failed, `dispose()` killed workerd, and under load the request's socket closed: node ended the process before
      // its verdict and marks were printed, no verdict, ticket 547)
      const second = post(mf, "/fn/use22cf", "1", 60000).catch((e) => ({ rejected: String(e?.cause?.code ?? e?.message ?? e) }))
      await until(mf, (g) => g.begun === 2, "the next /fn/ request begins a build of its own")
      mf.release()
      const answer = await second
      assert.ok(!("rejected" in answer), `the next /fn/ request was not answered: it rejected (${answer.rejected})`)
      assert.deepEqual(answer, { status: 200, text: "2" }, "the next /fn/ request is served by its build")
    } finally { await mf.dispose() }
  })
} finally {
  console.error = saved
  // (a mutant's load marks, which its judge reads from this file's output, each once: test/startup-mutants.mjs; bounded,
  // so a log stream that never ends is no hang)
  await Promise.race([Promise.all(logs.flatMap((l) => l.ended)), new Promise((done) => setTimeout(done, 20_000))])
  for (const l of new Set(logs.flatMap((log) => log.text.split("\n")).filter((l) => l.includes("shem-mutant-mark ")))) console.log(l.slice(l.indexOf("shem-mutant-mark ")))
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
