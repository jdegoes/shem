// What a caller holds unread is bounded on Golem as on every provider (`shem/internal/bounds.ts`): at most 10,000
// elements and 8,000,000 characters of JSON. The checks code/shem-cluster/test/held-bound.ts and held-bound-http.ts
// make on Cluster:
//
// - HB-C1, HB-C2: a function run called from a function's worker (`hbreader` calling `hbgen`) runs ahead of its
//   caller until the caller holds 10,000, then waits for a read; one waiting whose caller goes away is interrupted.
//   `hbgen` adds what it has made to a tally and notes its pooled worker, whose claim slot holds the run's handle while
//   it waits, which names its caller's inbox slot for it (decisions 591, 598), so the check reads that inbox's `held`
//   (`waits`: the run waits for room); the interruption is the run's channel
//   closing before its end. Before (main at 77d05e2), neither check saw the run wait: each timed out at 3 minutes;
// - HB-C3 to HB-C6: an actor's turn that would leave its caller in Effect code (`hbreader`, a function's worker, which
//   reports what it reads) holding more is not applied: it waits, kept with the actor's state, until the caller reads
//   (the actor's other wires go on); a whole turn, or one element, is admitted where nothing is held; a caller that
//   goes away releases the actor at once. Before, the call's inbox kept every element, and every turn was applied at
//   once;
// - HB-CH1: over HTTP, with the client's response paused, the actor's turn waits until the router has said it has
//   room for it: the router counts what Golem has taken of its response, and says so with each poll and touch.
//   Golem (1.6.1, read in its source; 1.6.4 the same in this check) takes a router's whole response whether or not the client reads, and keeps it for the client (no
//   flow control: README, "What a caller holds"), so the bound Shem keeps over HTTP is on what Golem has taken: the
//   check is that the turn waits while that leaves no room, is never applied before the router has said it has room,
//   and waited across three of the router's touches. Before, every turn was applied at once;
// - HB-CH2: a client paused 90 s after the first element of a 20,000,000-character turn, which Golem takes for about
//   80 s, then resumed, gets every element once, in order, and the end. Before, the router awaited its call's
//   promise aside, and Golem killed it 60 s into the response ("Ephemeral sleep too long").
//
// Handshakes, not times: a turn waits once the actor says it keeps a wire waiting for room (its `waiting`), and is
// applied once the tally its turns add to says so; over HTTP, what the router has said it read is the call's inbox's
// `held`, read after the tally each time (it only grows).
//   node scripts/held-bound.mjs <run> [<check>,...]   (HB_TRACE=1: each step said)
// Prints `ok - <name>` or `not ok - <name>: ...` for each; exits non-zero on any failure.
import { need } from "./env.mjs"
import { poolOrder, workerSlot } from "./pool-slots.mjs"
import { slotCallOf } from "./call-judges.mjs"
import { execFile } from "node:child_process"
import { request as httpRequest } from "node:http"
import { Effect, Exit, Layer, Queue, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Http, ShemProvider } from "shem"

const run = Number(process.argv[2]) * 10 + 3
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const base = `${http}/shem`
const HbTally = Actor.define("hbtally", { make: { name: Schema.String }, methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const HbTap = Actor.define("hbtap", { make: { run: Schema.Number }, methods: {
  pour: { argument: { name: Schema.String, first: Schema.Number, size: Schema.Number }, receives: Schema.Struct({ count: Schema.Number, size: Schema.Number }), emits: Schema.String, result: Schema.Number },
  ping: { result: Schema.String } } })
const HbReader = Fn.define("hbreader", { receives: Schema.String, emits: Schema.String, result: Schema.Number })
const HbNote = Actor.define("hbnote", { make: { name: Schema.String }, methods: { set: { argument: { text: Schema.String } }, get: { result: Schema.String } } })
const env = ShemProvider.remote({ actors: [HbTally, HbTap, HbNote], functions: [HbReader] }).pipe(Layer.provideMerge(Http.provider(base)))

let failed = false
const only = process.argv[3]?.split(",")   // (some checks, by their numbers: HB-C3,HB-CH1, ...)
const check = async (name, body) => {
  if (only !== undefined && !only.some((o) => name.startsWith(`${o} `))) return
  const exit = await Effect.runPromiseExit(Effect.timeout(Effect.provide(body, env), "180 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}: ${String(exit.cause).split("\n").slice(0, 6).join(" ")}`) }
}
const assert = (ok, why) => ok ? Effect.void : Effect.die(new Error(why))
/** (HB_TRACE=1: each step said as it starts) */
const step = (what) => process.env.HB_TRACE ? Effect.sync(() => console.log(`# ${new Date().toISOString()} ${what}`)) : Effect.void

/** A method of a Shem agent, through Golem's CLI, its result as JSON. */
const invoke = (agent, ...args) => Effect.callback((resume) => {
  execFile("golem", ["agent", "invoke", "-L", "--format", "json", agent, ...args], { encoding: "utf8", maxBuffer: 1 << 24 }, (e, out, err) => {
    const line = out?.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
    resume(e || line === undefined ? Effect.die(new Error(`${agent} ${args.join(" ")}: ${String(err || e || out).replace(/\s+/g, " ").slice(-400)}`)) : Effect.succeed(JSON.parse(JSON.parse(line).resultJson.value.value)))
  })
})
/** What a call's caller has read, from the pool inbox whose slot the call holds (decision 591): an Effect read again on
 *  each yield, null once the slot is freed. The agent is found once, probing in the reader's order, and kept: a freed slot's
 *  call is held by no other. The first look finding no pool inbox that holds the call fails at once, naming the handle
 *  and the inboxes probed: the call is held open when it is asked (never a poll to the check's timeout, as HB-C1 and
 *  HB-C2 did on a worker's name taken for the handle, window7c). */
const heldOfCall = (handle) => {
  let agent
  return Effect.gen(function* () {
    if (agent !== undefined) return yield* invoke(agent, "held", JSON.stringify(handle))
    for (const a of poolOrder(handle)) {
      const h = yield* invoke(a, "held", JSON.stringify(handle))
      if (h !== null) { agent = a; return h }
    }
    return yield* Effect.die(new Error(`no pool inbox holds a slot for ${handle}, a call held open (probed ${poolOrder(handle).join(", ")})`))
  })
}
const tap = `ShemHbtap(${JSON.stringify(`arg:${JSON.stringify({ run })}`)})`
/** The wires the tap keeps waiting for room, and the calls whose callers they wait on. */
const waiting = invoke(tap, "waiting")
const total = (name) => Actor.client(HbTally)({ name }).total()
const ping = Actor.client(HbTap)({ run }).ping()
/** The tally named `name` reaches `n` (the turns that add to it applied). */
const applied = (name, n) => Effect.gen(function* () {
  yield* step(`applied ${name} ${n}`)
  for (;;) { const t = yield* total(name); if (t === n) return; yield* assert(t < n, `${t} answered, past ${n}`) }
})
/** A wire of the tap waits for room (none applied meanwhile: the tally stays at `n`). */
const waits = (name, n) => Effect.gen(function* () {
  yield* step(`waits ${name} ${n}`)
  for (;;) {
    const w = yield* waiting
    if (w.parked > 0) break
    yield* assert((yield* total(name)) === n, `applied while it should wait (${yield* total(name)}, not ${n})`)
  }
  yield* assert((yield* total(name)) === n, "applied while it should wait")
})
/** `hbreader` opened in `scope`: each command sent, and its answer read. */
const reader = (scope) => Effect.gen(function* () {
  const q = yield* Queue.unbounded()
  const pull = yield* Ch.toTransform(Fn.client(HbReader)())(Queue.take(q), scope)
  const cmd = (c) => Effect.andThen(step(JSON.stringify(c)), Effect.andThen(Queue.offer(q, JSON.stringify(c)), pull))
  return {
    open: (name, first, size) => cmd({ op: "open", run, name, first, size }),
    read: (n = 1) => cmd({ op: "read", n }),
    send: (count, size) => cmd({ op: "send", count, size }),
    close: cmd({ op: "close" }),
    gopen: (name) => cmd({ op: "gopen", name }),
    gread: (n = 1) => cmd({ op: "gread", n }),
    gclose: cmd({ op: "gclose" })
  }
})
const named = (what) => `${what}-${run}`
/** The inbox of the run of `hbgen` that noted its worker under `name`: what its caller has read, and whether the run
 *  waits for room. The worker is pooled and reused (decision 598), so its id names no call: the run's handle is read
 *  from the worker's claim slot while the run waits for room, held open (scripts/call-judges.mjs's slotCallOf); an
 *  empty slot, or one holding another call, fails at once, naming it. */
const genHeld = (name) => Effect.gen(function* () {
  const worker = String(yield* Actor.client(HbNote)({ name }).get()).replace(/^[^/]*\//, "")
  const slot = yield* Effect.tryPromise({ try: () => workerSlot(worker), catch: (e) => e }).pipe(Effect.orDie)
  const got = slotCallOf(worker, "hbgen", slot, `the run noted under ${name} waits for room`)
  yield* assert(got.refusal === undefined, got.refusal)
  return heldOfCall(got.handle)
})
/** The run made `n` and now waits for room (its caller's inbox says so), having made no more meanwhile. */
const genWaits = (name, held, n) => Effect.gen(function* () {
  yield* step(`gen waits ${name} ${n}`)
  for (;;) {
    const h = yield* held
    yield* assert((yield* total(name)) === n, `the run made ${yield* total(name)}, not ${n}`)
    if (h?.waits === true) return
  }
})

await check("HB-C1 a function run called from a function's worker runs ahead until its caller holds 10,000, then waits for a read", Effect.scoped(Effect.gen(function* () {
  const name = named("gen"), s = yield* reader(yield* Effect.scope)
  yield* s.gopen(name)
  yield* applied(name, 10_002)   // (one read, 10,000 held by its caller, one made and waiting to be sent)
  const held = yield* genHeld(name)
  yield* genWaits(name, held, 10_002)
  yield* s.gread()
  yield* applied(name, 10_003)
  yield* genWaits(name, held, 10_003)
})))
await check("HB-C2 a function run waiting for room is interrupted once its caller goes away", Effect.scoped(Effect.gen(function* () {
  const name = named("genaway"), s = yield* reader(yield* Effect.scope)
  yield* s.gopen(name)
  yield* applied(name, 10_002)
  yield* genWaits(name, yield* genHeld(name), 10_002)
  yield* s.gclose
  yield* applied(`${name}-interrupted`, 1)
  yield* assert((yield* total(name)) === 10_002, "the run made no more")
})))

await check("HB-C3 an actor's turn waits while its caller holds 10,000 elements unread, other wires go on, and it is applied once the caller reads", Effect.scoped(Effect.gen(function* () {
  const name = named("bound"), s = yield* reader(yield* Effect.scope)
  yield* s.open(name, 10_001, 1)
  yield* s.read()
  yield* applied(name, 10_001)
  yield* s.send(1, 1)
  yield* waits(name, 10_001)
  yield* assert((yield* ping) === "pong", "the actor's other wires go on meanwhile")
  yield* s.read()
  yield* applied(name, 10_002)
  yield* s.send(2, 1)
  yield* s.read()
  yield* waits(name, 10_002)   // (a turn of 2 while its caller holds 9,999)
  yield* s.read()
  yield* applied(name, 10_004)
})))
await check("HB-C4 a whole turn, and a single element, is admitted where nothing is held", Effect.scoped(Effect.gen(function* () {
  const name = named("whole"), s = yield* reader(yield* Effect.scope)
  yield* s.open(name, 12_001, 1)
  yield* s.read()
  yield* applied(name, 12_001)   // (a turn of 12,001, admitted whole where nothing is held)
  yield* s.send(1, 1)
  yield* s.read(2_000)
  yield* waits(name, 12_001)   // (its caller holds 10,000)
  yield* s.read()
  yield* applied(name, 12_002)
  yield* s.close
  const big = named("big")
  yield* s.open(big, 2, 9_000_000)
  yield* s.read()
  yield* applied(big, 2)   // (18,000,000 characters, whole)
  yield* s.send(1, 1)
  yield* waits(big, 2)   // (one element longer than 8,000,000 characters held, alone)
  yield* s.read()
  yield* applied(big, 3)
})))
await check("HB-C5 the 8,000,000-character bound", Effect.scoped(Effect.gen(function* () {
  const name = named("chars"), s = yield* reader(yield* Effect.scope)
  yield* s.open(name, 2, 5_000_000)
  yield* s.read()
  yield* s.send(1, 2_999_990)
  yield* applied(name, 3)   // (5,000,002 + 2,999,992 characters)
  yield* s.send(1, 7)
  yield* waits(name, 3)   // (past 8,000,000 by 3)
  yield* s.read()
  yield* applied(name, 4)
})))
await check("HB-C6 a caller that goes away releases the actor at once", Effect.scoped(Effect.gen(function* () {
  const name = named("away"), s = yield* reader(yield* Effect.scope)
  yield* s.open(name, 10_001, 1)
  yield* s.read()
  yield* applied(name, 10_001)
  yield* s.send(1, 1)
  yield* waits(name, 10_001)
  yield* s.close
  // (its caller gone, its invocation interrupted: the wire that waited goes on, to an invocation that has ended)
  for (;;) { if ((yield* waiting).parked === 0) break }
  yield* assert((yield* ping) === "pong", "the actor answers")
  yield* assert((yield* total(name)) === 10_001, "the wire that waited is not applied to the ended invocation")
  const after = named("after")
  yield* s.open(after, 3, 1)
  yield* s.read(3)
  yield* s.send(1, 1)
  yield* applied(after, 4)
})))

const FIRST = 16, SIZE = 1_000_000
await check("HB-CH1 a client over HTTP that does not read holds the actor's turn back, and lets it go on as it reads", Effect.scoped(Effect.gen(function* () {
  const name = named("http")
  // the call: its request's body streams the elements sent; its answer is not read (paused) until told
  const u = new URL(`${base}/hbtap/${encodeURIComponent(`arg:${JSON.stringify({ run })}`)}/pour`)
  const req = httpRequest({ host: u.hostname, port: Number(u.port || 80), method: "POST", path: u.pathname, headers: { "content-type": "application/x-ndjson" } })
  yield* Effect.addFinalizer(() => Effect.sync(() => { req.destroy() }))
  let response
  const answered = new Promise((resolve, reject) => { req.on("response", (r) => { r.pause(); response = r; resolve(r) }); req.on("error", reject) })
  req.write(JSON.stringify({ argument: { name, first: FIRST, size: SIZE } }) + "\n")
  yield* Effect.promise(() => answered)
  yield* step(`answered: ${response.headers["x-shem-trace"] ?? "untraced"}`)
  yield* applied(name, FIRST)   // (a turn of 16,000,000 characters, admitted whole where nothing is held)
  req.write(JSON.stringify({ element: { count: 1, size: 1 } }) + "\n")
  // (either it waits, or it is applied)
  let w
  for (;;) { w = yield* waiting; if (w.parked > 0 || (yield* total(name)) === FIRST + 1) break }
  yield* assert(w.parked === 1 && w.calls.length === 1, `the turn waits while the client reads nothing (${JSON.stringify(w)}, ${yield* total(name)} applied)`)
  // (what the router has said Golem took of the paused response, read after the tally each time: what Golem took only
  // grows, so a tally read while the router had not yet said it took enough must not have the turn applied; Golem
  // takes the whole response whether or not its client reads, about 220,000 characters a second (1.6.4), so the turn is
  // applied once it has taken enough, and the check is that it never comes before)
  const handle = w.calls[0]
  yield* step(`waiting ${JSON.stringify(w)}`)
  // (the call's inbox is a slot of a pool inbox, which the router claimed before it sent the call, decision 591)
  const held = heldOfCall(handle)
  const sent = FIRST * (SIZE + 2), more = 3   // (each element's JSON: its characters and two quotes)
  let waited = 0, touches = new Set()
  for (;;) {
    const t = yield* total(name), h = yield* held
    yield* step(`total ${t}, held ${JSON.stringify(h)}`)
    // (the call's inbox lets it go once the turn is applied and the call ends: between the tally read and this one)
    if (h === null && response.isPaused() === false && (yield* total(name)) === FIRST + 1) break
    yield* assert(h !== null, `the call's inbox has it (${t} applied)`)
    const room = sent - h.readChars + more <= 8_000_000
    yield* assert(t === FIRST || room, `the turn was applied before the router had room for it (read ${h.read} of ${FIRST}, ${h.readChars} characters)`)
    if (t === FIRST + 1) break
    if (!room) { waited++; touches.add(h.lastPoll) }
    // (it waited across three of the router's touches: the client now reads everything)
    if (touches.size >= 3 && response.isPaused()) { yield* step("resumed"); response.resume() }
  }
  yield* assert(touches.size >= 3, `the turn waited across ${touches.size} of the router's touches (${waited} looks)`)
})))
const LONG = 20, PAUSED = 90
await check(`HB-CH2 a client over HTTP paused ${PAUSED} s, then resumed, gets every element once`, Effect.scoped(Effect.gen(function* () {
  // (a turn of 20,000,000 characters, which Golem takes from the router at its own pace, about 80 s: the router's
  // invocation lasts past Golem's 60 s limit on an ephemeral agent's single wait, with its end not yet polled)
  const abort = new AbortController()
  yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()))
  const r = yield* Effect.promise(() => fetch(`${base}/hbtap/${encodeURIComponent(`arg:${JSON.stringify({ run })}`)}/burst`, {
    method: "POST", body: JSON.stringify({ n: LONG, size: SIZE }), headers: { accept: "application/x-ndjson" }, signal: abort.signal }))
  yield* assert(r.status === 200, `answered ${r.status}`)
  const reader = r.body.getReader(), decoder = new TextDecoder()
  const lines = []
  let buffered = "", paused = false
  const read = Effect.promise(async () => {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      buffered += decoder.decode(value, { stream: true })
      let nl
      while ((nl = buffered.indexOf("\n")) >= 0) { lines.push(JSON.parse(buffered.slice(0, nl))); buffered = buffered.slice(nl + 1) }
      // (paused once the first element has come, for `PAUSED` s: nothing read meanwhile)
      if (lines.length >= 1 && !paused) { paused = true; await new Promise((resolve) => setTimeout(resolve, PAUSED * 1000)) }
    }
  })
  yield* step(`reading, to pause ${PAUSED} s after the first element`)
  yield* read
  const elements = lines.filter((o) => "element" in o).map((o) => o.element)
  yield* assert(elements.length === LONG && elements.every((e, i) => e.length === SIZE && e.startsWith(`${i}:`)), `${elements.length} elements of ${LONG}, in order: ${elements.map((e) => e.slice(0, e.indexOf(":"))).join(",")}`)
  yield* assert(JSON.stringify(lines.at(-1)) === JSON.stringify({ result: LONG }), `the end: ${JSON.stringify(lines.at(-1))}`)
})))
process.exit(failed ? 1 : 0)
