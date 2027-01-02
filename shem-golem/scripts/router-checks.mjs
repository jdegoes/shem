// Calls through the ShemHttp router, as through Http.handler (tickets 2 and 3): the caller's idempotency key reaches
// the actor, a caller that goes away interrupts its invocation, a stream's elements arrive as they are emitted, and a
// method that receives is sent elements while it runs. Run by test.sh: node scripts/router-checks.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...` for each; exits non-zero on any failure.
import { bound } from "./src-bounds.mjs"
import { answerOf, envelope } from "./envelope.mjs"
import { need } from "./env.mjs"
import { notFailed } from "./agent-state.mjs"
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Http, Idempotency, ShemProvider } from "shem"
import { deleting, skipUnlessDeleting } from "./deletion.mjs"
import { runsOf, workerSlot } from "./pool-slots.mjs"
import { lateRunEnded } from "./call-judges.mjs"
import { creatingMs, followLog, ownDeadline, ownOf, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"

const run = Number(process.argv[2])
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const Keyer = Actor.define("keyer", { make: { run: Schema.Number }, methods: { go: { result: Schema.String } } })
const Hangs = Actor.define("hangs", { make: { run: Schema.Number }, methods: { hang: { result: Schema.Number }, drip: { emits: Schema.Number }, open: { result: Schema.Number } } })
const Slow = Actor.define("slow", { make: { run: Schema.Number }, methods: { go: { emits: Schema.Number, result: Schema.String } } })
const env = ShemProvider.remote({ actors: [Keyer, Hangs, Slow] }).pipe(Layer.provideMerge(Http.provider(base)))
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const go = (effect) => Effect.runPromise(effect.pipe(Effect.provide(env)))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// the key a call's function reads is derived from the invocation's key: the same for the same header, another for
// another, a fresh one with none, and never the header itself
await check("router-key", async () => {
  const k = Actor.client(Keyer)({ run })
  const keyed = (key) => go(k.go().pipe(Idempotency.withIdempotencyKey(key)))
  const a = [await keyed(`h-${run}`), await keyed(`h-${run}`), await keyed(`g-${run}`), await go(k.go()), await go(k.go())]
  const wrong = []
  if (a.some((x) => x === "failed" || x === "none" || x === `h-${run}` || x === `g-${run}`)) wrong.push(`keys read: ${JSON.stringify(a)}`)
  if (a[0] !== a[1]) wrong.push(`one header derived two keys: ${a[0]}, ${a[1]}`)
  if (new Set([a[0], a[2], a[3], a[4]]).size !== 4) wrong.push(`keys alike: ${JSON.stringify(a)}`)
  if (wrong.length > 0) throw new Error(wrong.join("; "))
})

// interrupting a call aborts its request, which interrupts the invocation (the actor hears it: no longer open); the
// router hears no disconnect of a request awaiting its answer, so its call's inbox does, within a few seconds. Each check
// has an actor of its own (its key), so a call one leaves open is not counted by the other.
// Golem can drop its interrupt of a router whose invocation it has picked up but which still waits for its permit
// ("Attempted interrupting worker which is idle" in its server log): the router then runs, sends the call and polls for
// it until Golem stops it about 60 s on, so the call stays open (README, Disconnects). The router now looks for Golem's
// cancel of its invocation in its own oplog and ends then (router-cancel); a failure still says whether Golem logged
// such a dropped interrupt while it ran.
const openAfter = async (key, ms) => { await sleep(ms); return go(Actor.client(Hangs)({ run: key }).open()) }
const logPath = process.env.SHEM_GOLEM_SERVER_LOG
const logSize = () => { try { return logPath === undefined ? 0 : statSync(logPath).size } catch { return 0 } }
/** Golem's interrupts of agents logged since `from` (a byte offset of the server log), and those it dropped as idle. */
const golemInterrupts = (from) => {
  if (logPath === undefined) return "(no server log: SHEM_GOLEM_SERVER_LOG unset)"
  const size = logSize(), fd = openSync(logPath, "r"), buffer = Buffer.alloc(Math.max(0, Math.min(size - from, 64 * 1024 * 1024)))
  readSync(fd, buffer, 0, buffer.length, from)
  closeSync(fd)
  const text = buffer.toString("utf8").replace(/\x1b\[[0-9;]*m/g, "")
  const idle = text.match(/^\s*\S+Z\s+WARN .*Attempted interrupting worker which is idle/gm) ?? []
  const interrupts = text.match(/op: "interrupt_worker"/g) ?? []
  return `Golem's server log while it ran: ${interrupts.length} interrupt_worker call(s), ${idle.length} dropped as "worker which is idle"${idle.length > 0 ? ` (${idle.map((l) => l.trim().split(/\s+/)[0]).join(", ")}: Golem's case, README, Disconnects)` : ""}`
}
await check("router-interrupt", async () => {
  const from = logSize()
  const h = Actor.client(Hangs)({ run })
  const exit = await go(Effect.exit(Effect.timeout(h.hang(), "1 second")))
  if (!Exit.isFailure(exit)) throw new Error("the call ended")
  let open = -1
  for (let i = 0; i < 15 && open !== 0; i++) open = await openAfter(run, 1000)
  if (open !== 0) throw new Error(`${open} still open 15 s after the request was aborted; ${golemInterrupts(from)}`)
})
// (the stream read until its first element comes, then dropped. Its wait is judged by its own agents' progress, the
// router of its request and its `hangs` agent (decision 1089), not a fixed time: under load the agent's creation and
// its first emit took past the 2 s the check once gave it, ticket 523. A far guard only so that a stream whose agents
// go on logging forever, no element coming, fails the check rather than hanging it.)
const STREAM_SILENCE = 30_000, STREAM_GUARD = 120_000
await check("router-interrupt-stream", async () => {
  const from = logSize()
  const key = run + 1
  const own = ownOf(`${base}/hangs/${encodeURIComponent(`arg:{"run":${key}}`)}/drip`, new RegExp(`^ShemHangs\\(.*:${key}\\D`))
  const h = Actor.client(Hangs)({ run: key })
  const seen = []
  let firstSeen
  const first = new Promise((r) => { firstSeen = r })
  const t = Date.now()
  let tFirst
  const stream = Effect.runFork(Ch.runForEach(h.drip(), (e) => Effect.sync(() => { seen.push(e); tFirst ??= Date.now(); firstSeen() })).pipe(Effect.provide(env)))
  let stop
  const stopped = new Promise((r) => { stop = r })
  const cancel = ownDeadline(STREAM_SILENCE, own, (said) => stop(`no element within ${STREAM_SILENCE / 1000} s of its own agents' last progress (${said})`))
  const guard = setTimeout(() => stop(`no element within its guard, ${STREAM_GUARD / 1000} s`), STREAM_GUARD)
  const ended = Effect.runPromise(Fiber.await(stream)).then((x) => `the stream ended ${x._tag} before its first element`)
  const why = await Promise.race([first.then(() => undefined), stopped, ended])
  cancel(); clearTimeout(guard)
  const exit = await Effect.runPromise(Effect.andThen(Fiber.interrupt(stream), Fiber.await(stream)))
  if (why !== undefined) throw new Error(`${why}: the stream saw ${JSON.stringify(seen)}`)
  if (!Exit.isFailure(exit) || seen.join() !== "1") throw new Error(`the stream saw ${JSON.stringify(seen)} and ended ${exit._tag}`)
  console.log(`# router-interrupt-stream: its first element ${tFirst - t} ms after it was asked`)
  let open = -1
  for (let i = 0; i < 15 && open !== 0; i++) open = await openAfter(run + 1, 1000)
  if (open !== 0) throw new Error(`${open} still open 15 s after the stream was dropped; ${golemInterrupts(from)}`)
})

// a router whose look finds Golem's cancel of its invocation stops its call and ends, its caller still connected. Golem
// drops its interrupt of a router whose invocation it has picked up but not started ("worker which is idle"), and that
// router ran on, its call open until Golem stopped it 60 s later; Golem's cancel of the invocation, sent with the
// interrupt, is still recorded in the router's oplog (`cancel-pending-invocation`), and the router looks for it
// (`cancelled`, README, Disconnects). Golem's race cannot be made on purpose, so the cancel is injected into the
// router's look (`x-shem-test-inject-cancel`, traced only) as Golem writes it; the control (`x-shem-test-no-cancel-look`)
// does not look, and its call stays open while its caller stays: without the look, this check fails.
const hangRaw = (key, headers, signal) => fetch(`${base}/hangs/${encodeURIComponent(`arg:{"run":${key}}`)}/hang`, { method: "POST", body: "", headers, signal })
let cancelTook
await check("router-cancel", async () => {
  const control = new AbortController()
  const kept = hangRaw(run + 3, { "x-shem-test-inject-cancel": "1000", "x-shem-test-no-cancel-look": "1" }, control.signal).catch(() => null)
  try {
    // (the control's call open first, seen: so its count below is of a call that was there)
    let opened = -1
    for (let i = 0; i < 30 && opened !== 1; i++) opened = await openAfter(run + 3, i === 0 ? 0 : 500)
    if (opened !== 1) throw new Error(`the control's call never opened (${opened})`)
    const began = Date.now()
    // (a far deadline only so that a router that never ends fails the check rather than hanging it)
    const r = await hangRaw(run + 2, { "x-shem-test-inject-cancel": "1000" }, ownSignal(60_000, routeOwn(`${base}/hangs/${encodeURIComponent(`arg:{"run":${run + 2}}`)}/hang`)))
    const text = await r.text(), took = Date.now() - began
    cancelTook = took
    if (r.status !== 409 || text !== '{"interrupted":true}') throw new Error(`the router answered ${r.status} ${text}`)
    let open = -1
    for (let i = 0; i < 15 && open !== 0; i++) open = await openAfter(run + 2, i === 0 ? 0 : 1000)
    if (open !== 0) throw new Error(`the router ended ${took} ms in, but its call was still open 15 s later`)
    // (the control, its caller still there, looked at as long again: its call still open)
    await sleep(took)
    const still = await openAfter(run + 3, 0)
    if (still !== 1) throw new Error(`the control: ${still} calls open ${2 * took} ms in, not 1 (the injected cancel ended a router that does not look?)`)
  } finally { control.abort(); await kept }
})

// the test headers are read only by a router traced (`traced()`, SHEM_GOLEM_TRACE "1" in its component's env, which
// golem.yaml gives this test app's main component only): a client cannot inject a cancel into a router that is not.
// The other component's router (/shem-other, not traced) is sent the same injected cancel: its call is still open, and
// its caller still waits, twice as long as the traced router took to end (router-cancel)
await check("router-cancel-untraced", async () => {
  if (cancelTook === undefined) throw new Error("router-cancel did not measure how long its router took")
  // (the other component's creation times are on and its trace off, golem.yaml: so this check also shows that the
  // times do not turn the trace on, src/cards.ts's testTimesVariable; mutant test-times-traces)
  const yaml = readFileSync(new URL("../golem.yaml", import.meta.url), "utf8"), otherEnv = yaml.slice(yaml.indexOf("  shemgolem:effect-other:"), yaml.indexOf("\nagents:"))
  if (!/\n {6}SHEM_GOLEM_TEST_TIMES_OTHER: "1"\n/.test(otherEnv) || /SHEM_GOLEM_TRACE_OTHER/.test(otherEnv)) throw new Error("golem.yaml's other component must set SHEM_GOLEM_TEST_TIMES_OTHER and not SHEM_GOLEM_TRACE_OTHER")
  const other = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem-other`
  const key = encodeURIComponent(`arg:{"run":${run}}`)
  const ac = new AbortController()
  let answered
  const call = fetch(`${other}/ohang/${key}/hang`, { method: "POST", body: "", headers: { "x-shem-test-inject-cancel": "0" }, signal: ac.signal })
    .then(async (r) => { answered = `${r.status} ${await r.text()}` }, () => {})
  const openOf = async () => Number(await (await fetch(`${other}/ohang/${key}/open`, { method: "POST" })).text())
  try {
    let opened = -1
    for (let i = 0; i < 30 && opened !== 1; i++) { if (i > 0) await sleep(500); opened = await openOf() }
    if (opened !== 1) throw new Error(`its call never opened (${opened})`)
    await sleep(2 * cancelTook)
    if (answered !== undefined) throw new Error(`the router not traced answered ${answered}: it took the injected cancel`)
    const still = await openOf()
    if (still !== 1) throw new Error(`${still} calls open ${2 * cancelTook} ms in, not 1`)
  } finally { ac.abort(); await call }
})

// a stream's first element arrives before its end, three seconds later (through Http.provider, and as raw NDJSON)
await check("router-stream-live", async () => {
  const start = Date.now()
  const at = []
  const result = await go(Ch.runForEach(Actor.client(Slow)({ run }).go(), (e) => Effect.sync(() => at.push([e, Date.now() - start]))).pipe(Effect.map(() => Date.now() - start)))
  if (at.length !== 2 || at[0][0] !== 1 || at[1][0] !== 2) throw new Error(`elements ${JSON.stringify(at)}`)
  if (result - at[0][1] < 2000) throw new Error(`the first element came ${at[0][1]} ms in, the end ${result} ms in`)
})
await check("router-stream-live-ndjson", async () => {
  const start = Date.now()
  const r = await fetch(`${base}/slow/${encodeURIComponent(`arg:{"run":${run + 1}}`)}/go`, { method: "POST" })
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  const lines = []
  let rest = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const parts = (rest + value).split("\n")
    rest = parts.pop()
    for (const p of parts) if (p !== "") lines.push([p, Date.now() - start])
  }
  const text = lines.map(([l]) => l).join("|")
  if (r.status !== 200 || text !== '{"element":1}|{"element":2}|{"result":"done"}') throw new Error(`${r.status} ${text}`)
  if (lines[2][1] - lines[0][1] < 2000) throw new Error(`the first line came ${lines[0][1]} ms in, the end ${lines[2][1]} ms in`)
})

// a stream's elements are heard in order, each once, and its end after the last, even when an element reaches the
// caller's inbox after the end (decision 462): the inbox places each by its index and holds the end until every
// element it counts is in. Golem delivers one sender's triggers in order, so the order is made with a test hook
// (`x-shem-test-late-element: 1`, traced only: the producer sends element 2, of index 1, after the end of its turn,
// `lateForTest`); the router answers once the end is in, and its trace says the end came before one of its elements.
// Before, the inbox gave the end as soon as nothing was left over, and the caller heard 1, 3, then the end.
const lateCall = async (url) => {
  const r = await fetch(url, { method: "POST", body: JSON.stringify({ to: 3 }), headers: { "x-shem-test-late-element": "1" }, signal: ownSignal(60000, routeOwn(url)) })
  return { status: r.status, text: (await r.text()).split("\n").filter((l) => l !== "").join("|"), trace: r.headers.get("x-shem-trace") }
}
const lateHeld = /the end came before 1 of its elements/
await check("router-stream-late-element", async () => {
  const got = await lateCall(`${base}/ticker/${encodeURIComponent("arg:")}/count`)
  if (got.status !== 200 || got.text !== '{"element":1}|{"element":2}|{"element":3}|{"result":"done"}') throw new Error(`${got.status} ${got.text}`)
  if (got.trace === null) throw new Error("no x-shem-trace header: the router is not traced")
  if (!lateHeld.test(got.trace)) throw new Error(`the inbox did not hold the end for a late element (the hook did not reorder): ${got.trace}`)
})
// the hook is read only by a producer whose own component's trace is on (`traced()`, its `traceVariable`). The other
// component hosts otick, reached through this traced router, which marks the call the same way. Its card grants the
// read of its own component's trace, SHEM_GOLEM_TRACE_OTHER, which that component does not set: it reads that as
// unset, sends its elements and its end in order, the inbox holds nothing, and the caller hears the same. Before,
// every component's trace was SHEM_GOLEM_TRACE, and otick's agent, made by the router's own call, got the router's
// variables (Golem gives an agent a call makes what its caller may read: README, Permission cards): with its card
// granting that read, otick read the router's "1" and sent element 2 after its end. (Now its agent is made by
// `ShemCreator`, which passes it nothing: router-own-environment)
await check("router-stream-late-element-untraced", async () => {
  const got = await lateCall(`${base}/otick/${encodeURIComponent(`arg:{"run":"late${run}"}`)}/count`)
  if (got.status !== 200 || got.text !== '{"element":1}|{"element":2}|{"element":3}|{"result":"done"}') throw new Error(`${got.status} ${got.text}`)
  if (got.trace === null) throw new Error("no x-shem-trace header: the router is not traced")
  if (!/answered with the end/.test(got.trace)) throw new Error(`the trace has no poll with the end: ${got.trace}`)
  if (lateHeld.test(got.trace)) throw new Error(`a producer not traced sent an element after its end: ${got.trace}`)
})
// an actor reads its own component's environment, however its agent was made: Golem gives an agent that a call makes
// the variables its caller may read, ahead of its own component's, so Shem has every actor's agent made by its
// creator (`ShemCreator`, whose card lets it read no variable). Both components set APP_REGION, each to its own name,
// and the other component's `region` reads it (its card grants the read, `cards`' `env`). Called through this
// component's router first, its agent is made for a call from that router, which may read every variable; then,
// for another key, through the other component's own router. Both read "other". Before, the first read "main"
// The same for every other kind of agent of this component that reaches an agent of the other, each for a key of its
// own (so each makes the region's agent): an actor's call (`regionask`), a function's worker (`fnregion`), the CLI's
// call keeper (`ShemCall`, as `golem agent invoke` makes it, which reads every variable). And an inbox of this
// component that the other's actor pushes to (`fnregions`, streamed from a function's worker): its reader has it made
// first, so the region's push never makes it; traced, an inbox made by an agent that may not read this component's
// trace variable fails its reader (`ownMade`). Then `creator-again`: the creator asked again for an agent that exists
// (as an agent that has forgotten it does, `MADE_KNOWN`) makes nothing: the region's agent keeps its state
const Region = Actor.define("region", { make: { run: Schema.String }, methods: { read: { result: Schema.String }, regions: { emits: Schema.String, result: Schema.String } } })
const RegionAsk = Actor.define("regionask", { make: { run: Schema.String }, methods: { ask: { argument: { run: Schema.String }, result: Schema.String } } })
const FnRegion = Fn.define("fnregion", { argument: { run: Schema.String }, result: Schema.String })
const FnRegions = Fn.define("fnregions", { argument: { run: Schema.String }, emits: Schema.String, result: Schema.String })
const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const regionsAt = (url, effect) => Effect.runPromise(effect.pipe(Effect.timeout("60 seconds"), Effect.provide(ShemProvider.remote({ actors: [Region, RegionAsk, Counter], functions: [FnRegion, FnRegions] }).pipe(Layer.provideMerge(Http.provider(url))))))
/** Each CLI call's own bound: test.sh's INVOKE_SECONDS (3 × 34 s, three times the longest silence measured for the
 *  shared part's checks); past it the call is stopped and fails, never left to the no-progress backstop (gap 5's
 *  router-first-call-stall read as a hang). */
const CLI_BOUND = 3 * 34_000
/** `golem agent invoke -L --format json` in this app (the server's, GOLEM_BUILTIN_LOCAL_URL): its exit status (null if
 *  stopped at CLI_BOUND), all it printed, and the method's result (a string's value). */
const invokeCli = (agent, method, ...args) => invokeCliAs([], agent, method, ...args)
/** The same, with `flags` before the agent (`--trigger`: enqueued, not awaited, its status alone). */
const invokeCliAs = (flags, agent, method, ...args) => {
  const r = spawnSync("golem", ["agent", "invoke", "-L", "--format", "json", ...flags, agent, method, ...args], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", env: process.env, timeout: CLI_BOUND, killSignal: "SIGKILL" })
  if (r.error !== undefined) return { status: null, output: `golem agent invoke ${agent} ${method}: ${String(r.error.message ?? r.error)} (bound ${CLI_BOUND} ms)`, value: undefined }
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`
  const line = (r.stdout ?? "").split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  // (an enveloped method's answer a result, decision 566: its ok's value, or its refusal's message)
  let value
  try { value = line === undefined ? undefined : answerOf(JSON.parse(line).resultJson?.value) } catch (e) { value = e.message }
  return { status: r.status, output, value }
}
await check("router-own-environment", async () => {
  const otherBase = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem-other`
  const got = {}
  got["this component's router"] = await regionsAt(base, Actor.client(Region)({ run: `main-${run}` }).read())
  got["its own router"] = await regionsAt(otherBase, Actor.client(Region)({ run: `other-${run}` }).read())
  got["an actor (regionask)"] = await regionsAt(base, Actor.client(RegionAsk)({ run: `ra-${run}` }).ask({ run: `actor-${run}` }))
  got["a function's worker (fnregion)"] = await regionsAt(base, Fn.client(FnRegion)({ run: `fn-${run}` }))
  // (the region its own router made above, so only the worker's inbox is new: what it reads, its own element, is
  // "other" either way; an inbox the region's push made fails the read, `ownMade`. The worker, the inbox's reader,
  // opens it before it sends the call (Invariant Q), so no push makes it: `x-shem-test-push-first`, main's hook for a
  // first push before the reader's take, has no path in the worker and changes nothing here)
  const streamed = await fetch(`${base}/fn/fnregions`, { method: "POST", body: JSON.stringify({ run: `other-${run}` }), headers: { "x-shem-test-push-first": "1" }, signal: ownSignal(60000, routeOwn(`${base}/fn/fnregions`)) })
  const lines = (await streamed.text()).split("\n").filter((l) => l !== "")
  got["a function's worker's inbox (fnregions)"] = streamed.status === 200 && lines.length === 2 && lines[0] === '{"element":"other"}' && lines[1] === '{"result":"done"}' ? "other" : `${streamed.status} ${lines.join("|").slice(0, 400)}`
  const cli = invokeCli(`ShemCall("cli-${run}")`, "invoke", "region", `arg:${JSON.stringify({ run: `cli-${run}` })}`, "read", "")
  got["the CLI's ShemCall"] = cli.value === undefined ? `no result (exit ${cli.status}): ${cli.output.slice(-300)}` : (() => { try { const e = JSON.parse(cli.value); return e._tag === "Success" ? e.value : cli.value } catch { return cli.value } })()
  const wrong = Object.entries(got).filter(([, v]) => v !== "other")
  if (wrong.length > 0) throw new Error(`region read APP_REGION as ${wrong.map(([k, v]) => `${JSON.stringify(v)} through ${k}`).join(", ")} (each should be "other")`)
})
await check("creator-again", async () => {
  // (a counter of its own: test.sh's counter checks use `{ start: run }`, and advanced it first)
  const start = run + 100_000
  const first = await regionsAt(base, Actor.client(Counter)({ start }).next())
  const asked = invokeCli("ShemCreator()", "create", ...envelope({ actor: "counter", key: `arg:${JSON.stringify({ start })}` }))
  const second = await regionsAt(base, Actor.client(Counter)({ start }).next())
  if (asked.status !== 0) throw new Error(`the creator's create failed (exit ${asked.status}): ${asked.output.slice(-400)}`)
  if (first !== start + 1 || second !== start + 2) throw new Error(`the counter read ${first}, then ${second} after the creator was asked again for its agent (should be ${start + 1}, ${start + 2})`)
})
// A first invocation that Golem does not answer ends, heard by its caller, and says whether the call ran
// (src/shem-golem.ts, `startedWithin`, `startedDurable`, `FIRST_START`; a router's own wait by its deadline, `REQUEST_BUDGET` from its start, and
// a function's run's begin by `FENCE_RESERVE` before it, `runFenced`). `x-shem-test-stall-first` (traced only):
// - "1": each call's claim of its inbox slot waits twice `FIRST_START` first (in the router, not by holding the pool
//   inbox, which other calls share: its hold once stalled the late run's refusing fence, c3), so it is not answered.
//   The router's own call to another component's actor (a new region, its call's own inbox) is answered 503,
//   `ran: false` (nothing was sent), at its deadline; a function's worker (`fnregions`) ends its call to the region
//   interrupted at `FIRST_START`, so the function's run ends, and its caller hears it.
// - "late": the router does not send the function's run (`stamp`), refuses it in its inbox at its deadline and answers
//   503 `ran: false`, with the run's wire, the inbox left. The check then starts the run itself (`golem agent invoke`,
//   awaited, as a start Golem makes after the caller gave up): its worker asks the inbox first, finds the refusal, runs
//   nothing (`stamp` writes to `TriggerLog` when it runs), and has the inbox deleted. Once it is gone the check starts
//   the run again: the worker's ask remakes the inbox, which no reader opened, so it refuses again, and is deleted
//   again. Nothing is kept.
// - "sent": the run sent, its begin not looked for, so that the router refuses it at its deadline and finds it begun:
//   the call goes on, and is answered 200 with its result (`stamp`'s `n`).
// Each ends within 15 s of its bound. Before `started`, the held reads waited out the hold; a stall Golem never ends,
// forever
// (read from src/shem-golem.ts, decision 705)
const REQUEST_BUDGET = bound("REQUEST_BUDGET"), FIRST_START = bound("FIRST_START"), FENCE_RESERVE = 5_000
/** What `stamp`'s runs reported to `TriggerLog(<tag>)`. */
const stamped = (tag) => {
  const out = invokeCli(`TriggerLog("${tag}")`, "list")
  if (out.value === undefined) throw new Error(`no TriggerLog result: ${out.output.slice(-300)}`)
  return JSON.parse(out.value)
}
/** Until a call's slot of its pool inbox is freed (decision 591: the pool inbox's `held` for the call is null), at most
 *  `ms`: whether it is (a read that fails is not freed). */
const freedWithin = async (pool, handle, ms) => {
  const freed = () => {
    const r = invokeCli(pool, "held", JSON.stringify(handle))
    const line = r.output.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
    try { return line !== undefined && JSON.parse(JSON.parse(line).resultJson.value.value) === null } catch { return false }
  }
  for (const until = Date.now() + ms; Date.now() < until; await sleep(500)) if (freed()) return true
  return freed()
}
/** Throws (agent-state.mjs's notFailed) if this agent is Failed; a metadata read that fails throws, naming it. */
const notFailedNow = (agent) => {
  const r = spawnSync("golem", ["agent", "get", "-L", "--format", "json", agent], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", env: process.env, timeout: CLI_BOUND, killSignal: "SIGKILL" })
  if (r.status !== 0) throw new Error(`golem agent get ${agent}: exit ${r.status} ${String(r.stderr ?? r.error ?? "").slice(-200)}`)
  if (/"status"\s*:\s*"Failed"/.test(r.stdout ?? "")) notFailed(agent, { status: "Failed" })
}
// (with deletion off, decision 503, a refused run's worker and its inbox stay: the worker's run ending, Idle, stands
// in for its going, and the inbox's going is skipped, router-first-call-stall-gone)
if (!deleting) skipUnlessDeleting("router-first-call-stall-gone")
await check("router-first-call-stall", async () => {
  const timed = async (what, path, body, stall, bound) => {
    const t = Date.now()
    const r = await fetch(`${base}${path}`, { method: "POST", body, headers: { "x-shem-test-stall-first": stall }, signal: ownSignal(bound + 30_000, routeOwn(`${base}${path}`)) })
    const text = await r.text()
    return { what, status: r.status, text, ms: Date.now() - t, bound, late: r.headers.get("x-shem-test-late"), trace: r.headers.get("x-shem-trace") }
  }
  const json = (g) => { try { return JSON.parse(g.text) } catch { return undefined } }
  const got = await Promise.all([
    timed("the router's call to an actor", `/region/${encodeURIComponent(`arg:${JSON.stringify({ run: `stall-${run}` })}`)}/read`, "", "1", REQUEST_BUDGET),
    timed("a function's worker's call", "/fn/fnregions", JSON.stringify({ run: `stall-fn-${run}` }), "1", FIRST_START),
    timed("a function's run, started late", "/fn/stamp", JSON.stringify({ run: `late-${run}`, n: 1 }), "late", REQUEST_BUDGET - FENCE_RESERVE),
    timed("a function's run, begun unseen", "/fn/stamp", JSON.stringify({ run: `sent-${run}`, n: 2 }), "sent", REQUEST_BUDGET - FENCE_RESERVE)])
  const wrong = []
  for (const g of got) {
    if (g.ms < g.bound || g.ms > g.bound + 15_000) wrong.push(`${g.what}: ended in ${g.ms} ms (its bound ${g.bound} ms)`)
    if (g.what === "a function's worker's call") { if (g.text.includes('"result"') || !g.text.includes("interrupted")) wrong.push(`${g.what}: ${g.status} ${g.text.slice(0, 300)}`) }
    else if (g.what === "a function's run, begun unseen") { if (g.status !== 200 || json(g) !== 2) wrong.push(`${g.what}: ${g.status} ${g.text.slice(0, 300)} (should be 200, its result 2)`) }
    else if (g.status !== 503 || json(g)?.unavailable?.ran !== false || !g.text.includes("Unavailable")) wrong.push(`${g.what}: ${g.status} ${g.text.slice(0, 300)} (should be 503 Unavailable, ran false)`)
  }
  // the late starts: each runs nothing (awaited, so its run has returned before the log is read), and the inbox goes
  const late = got[2].late === null ? undefined : JSON.parse(decodeURIComponent(got[2].late))
  if (late === undefined) wrong.push("the late run's 503 carried no x-shem-test-late")
  else {
    // (its inbox, a slot of a pool inbox named in the wire's reply-to, decision 591: freed once the router ended, and
    // never deleted)
    const pooled = new RegExp(`(pool-3-\\d+)~[^~]+~\\d+~\\d+~${late.handle}`).exec(JSON.stringify(late.wire))?.[1]
    if (pooled === undefined) wrong.push(`the late run's wire names no slot of a pool inbox for ${late.handle}: ${JSON.stringify(late.wire).slice(0, 300)}`)
    const inbox = `ShemInbox(${JSON.stringify(pooled ?? "")})`
    for (const [i, when] of [[1, "its slot held or freed, refused"], [2, "its slot freed, its run refused before"]]) {
      // (each step bounded by its own: CLI_BOUND a CLI call, 30 s the inbox's going; said as it goes)
      console.log(`# router-first-call-stall: late start ${i} (${when})`)
      // (triggered, as every sender of a run triggers it: a worker whose run is refused deletes itself in that run once
      // its holder, the router, has ended, so an awaited start is answered "Worker is being deleted", its own run cut
      // off by its deletion (ticket 32's slot run on 88c2b070); the worker's going is the end of its run)
      // (its worker, the pool's that its slot names, decision 598)
      // (a late header without its worker or handle is said at once, naming what it held: no lookup of "undefined")
      if (typeof late.worker !== "string" || late.worker === "" || typeof late.handle !== "string" || late.handle === "") throw new Error(`x-shem-test-late names no worker or handle: ${JSON.stringify(late).slice(0, 300)}`)
      const worker = `ShemFunction("${late.worker}")`
      // (its run's end: a run naming the call's handle, past those before the trigger, ended in the worker's oplog;
      // the worker is reused, decision 598, so its being Idle says nothing of this run: call-judges.mjs's lateRunEnded)
      const before = (await runsOf(worker, late.handle, ["-L"], { beforeTrigger: true })).length
      const started = invokeCliAs(["--trigger"], worker, "run", ...envelope({ wire: late.wire }))
      if (started.status !== 0) wrong.push(`late start ${i} (${when}) failed (exit ${started.status}): ${started.output.slice(-300)}`)
      // (a pooled worker is never deleted, decision 598: its run's end is its being idle and its claim slot no longer
      // holding the call, with deletion on or off)
      else {
        let seen = { ended: false, count: before }
        for (const by = Date.now() + 30_000; !(seen = lateRunEnded(await runsOf(worker, late.handle), before)).ended && Date.now() < by;) await sleep(500)
        notFailedNow(worker)
        if (!seen.ended) wrong.push(`after late start ${i} (${when}), its run on ${worker} (naming ${late.handle}) had not ended 30 s on: ${seen.count} runs name it, ${before} before the trigger`)
        else if ((await workerSlot(worker))?.call?.handle === late.handle) wrong.push(`after late start ${i} (${when}), its run ended, yet ${worker}'s claim slot still holds ${late.handle}: ${JSON.stringify(await workerSlot(worker))}`)
      }
      const ran = stamped(`late-${run}`)
      if (ran.length !== 0) wrong.push(`late start ${i} (${when}) ran the refused call: ${JSON.stringify(ran)}`)
      if (pooled !== undefined && !(await freedWithin(inbox, late.handle, 30_000))) wrong.push(`after late start ${i} (${when}), ${late.handle}'s slot of ${inbox} was still held 30 s on`)
    }
  }
  if (stamped(`sent-${run}`).length !== 1) wrong.push("the run begun unseen did not run once (the check's control)")
  if (wrong.length > 0) throw new Error(wrong.join("; "))
  console.log(`# ${got.map((g) => `${g.what}: ${g.status} in ${g.ms} ms, ${g.text.slice(0, 200).replace(/\n/g, " ")}`).join("; ")}`)
})
// An actor's call to a function whose dispatch Golem does not end holds the actor's turn at most `FIRST_START`, and its
// caller hears the call's end: the run is sent by its component's sender, awaited (`Sender`'s `run`, `started`), as a
// trigger sent from the turn would hold it for good (Golem's host awaits a trigger's dispatch inline). The desk's
// `quote` races `price`, a function, against a timer; `x-shem-test-stall-dispatch` in the item (traced only) has the
// sender not answer, so `price` ends interrupted at `FIRST_START` ("no price"), or the timer, sent after it, wins
// ("timed out"). Then the desk answers a quote as usual: it was not held for good
// (ticket 467: its bounds are net of the time Golem spent creating the quote's router, its own agent, read from the
// server's log, scripts/creations.mjs: 4.6 s and more each under load on a shared server; not of any other creation)
followLog()
await check("actor-fn-dispatch-stall", async () => {
  const FIRST_START = bound("FIRST_START")
  const quote = `${base}/desk/arg%3A/quote`, own = ownOf(quote)
  const t = Date.now()
  const r = await fetch(quote, { method: "POST", body: JSON.stringify({ item: `x-shem-test-stall-dispatch-${run}`, waitMillis: 5000 }), signal: ownSignal(FIRST_START + 45_000, own) })
  const text = await r.text(), ms = Date.now() - t
  const creating = creatingMs(own, t, t + ms)
  const after = await (await fetch(quote, { method: "POST", body: JSON.stringify({ item: "tea", waitMillis: 10000 }), signal: ownSignal(60_000, own) })).text()
  const wrong = []
  if (r.status !== 200 || !/no price|timed out/.test(text)) wrong.push(`the stalled quote: ${r.status} ${text.slice(0, 300)}`)
  if (ms < FIRST_START || ms > FIRST_START + 20_000 + creating) wrong.push(`the stalled quote ended in ${ms} ms, not within 20 s after ${FIRST_START} ms, net of ${creating} ms of Golem's creation of its router`)
  if (!after.includes("tea: 300")) wrong.push(`the next quote: ${after.slice(0, 300)}`)
  if (wrong.length > 0) throw new Error(wrong.join("; "))
  console.log(`# the stalled quote: ${text.slice(0, 100)} in ${ms} ms; the next: ${after.slice(0, 100)}`)
})
// the same for a function run (`fntick`, served at /fn/fntick), whose end is flushed on its own: its worker holds the
// marked element across flushes and sends it after the run's end (`ShemFunction`'s `lateHeld`, traced only). The
// router reaches only its own component's functions, and a worker carries no card, so a worker a traced router starts
// reads the trace: there is no untraced function to call; where no SHEM_GOLEM_TRACE is set, both hooks do nothing
await check("router-fn-stream-late-element", async () => {
  const got = await lateCall(`${base}/fn/fntick`)
  if (got.status !== 200 || got.text !== '{"element":1}|{"element":2}|{"element":3}|{"result":"done"}') throw new Error(`${got.status} ${got.text}`)
  if (got.trace === null) throw new Error("no x-shem-trace header: the router is not traced")
  if (!lateHeld.test(got.trace)) throw new Error(`the inbox did not hold the end for a late element (the hook did not reorder): ${got.trace}`)
})

// a method that receives: its argument and elements as an NDJSON body, sent while it runs, each answered before the
// next is sent (so the body and the response stream both ways at once)
await check("router-receives", async () => {
  const words = ["hi", "there"]
  let answered = () => {}
  let next = new Promise((r) => { answered = r })
  let sent = 0
  const body = new ReadableStream({
    async pull(c) {
      const line = (o) => c.enqueue(new TextEncoder().encode(JSON.stringify(o) + "\n"))
      if (sent === 0) { line({ argument: { prefix: ">" } }); line({ element: words[0] }); sent = 1; return }
      await next
      next = new Promise((r) => { answered = r })
      if (sent < words.length) line({ element: words[sent++] })
      else { line({ element: "." }); c.close() }
    }
  })
  const r = await fetch(`${base}/echoer/${encodeURIComponent(`arg:{"run":${run}}`)}/talk`, { method: "POST", body, duplex: "half", headers: { "content-type": "application/x-ndjson" }, signal: ownSignal(60000, routeOwn(`${base}/echoer/${encodeURIComponent(`arg:{"run":${run}}`)}/talk`)) })
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  const lines = []
  let rest = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const parts = (rest + value).split("\n")
    rest = parts.pop()
    for (const p of parts) if (p !== "") { lines.push(p); if (p.startsWith('{"element"')) answered() }
  }
  const text = lines.join("|")
  if (r.status !== 200 || text !== '{"element":">HI"}|{"element":">THERE"}|{"result":2}') throw new Error(`${r.status} ${text}`)
})
// Ticket 26: a call whose router caller went away, which then ends before the router notices (its end is due within
// the three seconds the router's inbox waits for a poll), leaves the actor answering: before, the actor's agent
// completed the router request's Golem promise, owned by the ephemeral router agent whose invocation had ended with its
// caller, and `complete_promise` never returned, so the agent hung for good and every later call waited behind it
await check("router-caller-gone-then-end", async () => {
  const path = `${base}/alarmrun/${encodeURIComponent(`arg:{"run":${run + 26}}`)}/ring`
  const controller = new AbortController()
  const gone = fetch(path, { method: "POST", body: JSON.stringify({ millis: 2000 }), signal: controller.signal }).catch(() => undefined)
  await sleep(700)
  controller.abort()
  await gone
  await sleep(3000)   // (the call ended at about 2 s, with no caller)
  const started = Date.now()
  const r = await fetch(path, { method: "POST", body: JSON.stringify({ millis: 100 }), signal: ownSignal(30000, routeOwn(path)) }).then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e}`)
  if (r !== '200 "rang"') throw new Error(`a later call answered ${r} after ${Date.now() - started} ms`)
  if (Date.now() - started > 10000) throw new Error(`a later call took ${Date.now() - started} ms`)
})
// a request to another component's actor makes no agent beyond one to this component's: the router reads that
// component's revision through Golem's REST API (before, it invoked a new phantom of that component's reaper, which then
// had another reaper delete it: two agents for each request, kept for ever without `cleanup`). Counted by the server's
// fresh ephemeral invocations (`ephemeral_invocation_attempt_total{disposition="known-fresh"}`: each new phantom
// invoked; the router's own request is one), the fewest over six requests of each kind, as other traffic only adds.
// Each to an agent that exists (otick's is made by a first request, counted apart): a request to an agent not yet
// made makes one more, its creator (`ShemCreator`, which passes it no environment: router-own-environment). The
// call's own inbox needs none from the other component's: its router made it and says so in the reply-to (`made`)
await check("other-component-no-helper-agents", async () => {
  const fresh = async () => Number(/^ephemeral_invocation_attempt_total\{disposition="known-fresh"\} (\d+)/m
    .exec(await (await fetch(`${need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")}/metrics`, { signal: AbortSignal.timeout(10000) })).text())?.[1] ?? NaN)
  const made = async (url) => {
    const before = await fresh()
    const r = await fetch(url, { method: "POST", body: JSON.stringify({ to: 1 }), signal: ownSignal(60000, routeOwn(url)) })
    const text = await r.text()
    if (r.status !== 200 || !text.includes('"result"')) throw new Error(`${url}: ${r.status} ${text.slice(0, 200)}`)
    return (await fresh()) - before
  }
  const first = [], other = [], here = []
  for (let i = 0; i < 6; i++) {
    const url = `${base}/otick/${encodeURIComponent(`arg:{"run":"h${run}-${i}"}`)}/count`
    first.push(await made(url))
    // (the first request's own work settled before the next is counted: its agent's making, by the creator, and what
    // follows it may still invoke ephemeral agents after its answer; counted as settled once the server's count holds
    // still for 1 s, within 10 s, a bound past the slowest seen)
    for (let last = await fresh(), by = Date.now() + 10_000; ; ) {
      await sleep(1000)
      const now = await fresh()
      if (now === last) break
      if (Date.now() > by) throw new Error(`the first request's ephemeral invocations still growing 10 s after it (${now})`)
      last = now
    }
    other.push(await made(url))
    here.push(await made(`${base}/ticker/${encodeURIComponent("arg:")}/count`))
  }
  if (Number.isNaN(Math.min(...first, ...other, ...here))) throw new Error("the server's metrics have no ephemeral_invocation_attempt_total")
  if (Math.min(...here) < 1) throw new Error(`a request made no fresh ephemeral invocation: ${here.join(", ")}`)
  if (Math.min(...other) !== Math.min(...here)) throw new Error(`fresh ephemeral invocations for a request to another component's actor: ${other.join(", ")}; to this component's: ${here.join(", ")}`)
  if (Math.min(...first) !== Math.min(...here) + 1) throw new Error(`fresh ephemeral invocations for a request to another component's actor not yet made: ${first.join(", ")} (its creator's one more than ${Math.min(...here)})`)
})
// a router that dies (made to, traced: `x-shem-test-die`) answers 500 with a defect, as Http.handler answers one, and
// Http.provider has the call die with it; before, effect-golem failed the router's invocation and Golem answered 502
// "Raw HTTP upstream failed", nothing of Shem's in it
await check("router-defect", async () => {
  const r = await fetch(`${base}/keyer/${encodeURIComponent(`arg:{"run":${run}}`)}/go`, { method: "POST", headers: { "x-shem-test-die": "1" }, signal: ownSignal(60000, routeOwn(`${base}/keyer/${encodeURIComponent(`arg:{"run":${run}}`)}/go`)) })
  const text = await r.text()
  if (r.status !== 500 || !text.includes('"defect"')) throw new Error(`answered ${r.status}: ${text.slice(0, 200)}`)
})
// (and its cause is kept, in the component's log, ShemLog("router"), which outlives the router, an ephemeral agent
// deleted with its own log when its request ends; the body says only what failed. The log keeps the latest 64, and
// counts those dropped: 70 failures leave 64, the latest of them last. Before, the cause was logged only in the router's
// own oplog, deleted 2 s after its request, and could be seen only by putting it into the body, ticket 32)
await check("router-failure-logged", async () => {
  const die = (i) => fetch(`${base}/keyer/${encodeURIComponent(`arg:{"run":${run}}`)}/go`, { method: "POST", headers: { "x-shem-test-die": `${run}-${i}` }, signal: ownSignal(60000, routeOwn(`${base}/keyer/${encodeURIComponent(`arg:{"run":${run}}`)}/go`)) }).then(async (r) => ({ status: r.status, text: await r.text() }))
  const read = async () => { const r = await fetch(`${base}/~log`, { method: "POST", signal: ownSignal(60000, routeOwn(`${base}/~log`)) }); const text = await r.text(); if (r.status !== 200) throw new Error(`/~log answered ${r.status}: ${text.slice(0, 200)}`); return JSON.parse(text) }
  const before = await read()
  for (let i = 0; i < 70; i++) {
    const r = await die(i)
    if (r.status !== 500 || r.text.includes("x-shem-test-die")) throw new Error(`failure ${i} answered ${r.status}: ${r.text.slice(0, 200)}`)
  }
  // (each failure's record is triggered as its router answers: until the last is in, a ceiling only so a lost one fails)
  let log = await read()
  for (const by = Date.now() + 60_000; !log.entries.some((e) => e.text.includes(`${run}-69`)) && Date.now() < by; log = await read()) await sleep(500)
  if (!log.entries.at(-1)?.text.includes("x-shem-test-die")) throw new Error(`the log's latest is not a router's cause: ${JSON.stringify(log.entries.at(-1)).slice(0, 300)}`)
  if (log.entries.length !== 64) throw new Error(`the log keeps ${log.entries.length}, not 64`)
  const mine = log.entries.filter((e) => new RegExp(`x-shem-test-die ${run}-\\d+\\b`).test(e.text)).length
  // (the latest 64 of this run's 70: 6 to 69, the latest last; and every one dropped counted, those kept before too)
  if (mine !== 64 || !log.entries.at(-1).text.includes(`${run}-69`) || log.dropped - before.dropped !== before.entries.length + 70 - 64) throw new Error(`dropped ${log.dropped - before.dropped} (before ${before.entries.length} kept), ${mine} of this run's kept`)
})
process.exit(failed ? 1 : 0)
