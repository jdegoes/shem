// Ticket 32, on Golem: a submitted invocation's record (its inbox agent, `ShemOtherInbox("<handle>")`) is served while
// the invocation runs and for the host's `receiptRetention` after its end (5 s, the other component's, whose router
// serves /shem-other: other/src/main.ts); an attach past that deadline fails with `Invocation.ReceiptNotFound` (404
// tagged so over HTTP), as does a receipt never submitted or holding another method's handle: the same checks, the same
// answers, as on memory, SQLite, Cluster and Cloudflare (shem/test/receipt-retention.ts). Before the fix a receipt with
// no record ended interrupted (409). The lapse is proved without deletion: ReceiptNotFound past the deadline while the
// record's agent still exists, and a slow admitted reader still reads everything. The record's deletion past its
// deadline (decision 503) is behind `deleteHelpers`, off until Golem fixes G32 and G38 (scripts/deletion.mjs): with it
// on, each record is also deleted, waited for on Golem's own answer (the agent unknown), never at a fixed time; off,
// each such tail prints its skip line, and a reader's or router's last word (`leave`) is read from the record's oplog
// instead.
// And `host` reads Golem's REST API from `cleanup` as an agent starts, where it refuses to start without it (its refusal
// is checked offline, scripts/names-check.ts): the deploy probe, an agent of the main component, says its module's
// `host` read it (host-cleanup-read-at-start).
// An agent seen Failed in Golem fails its check at once (`known`, scripts/agent-state.mjs): Failed is never kept nor
// deleted, as commit 72ccb77b's record, which triggered its own `leave`, ended.
// Run by test.sh: node scripts/receipt-retention.mjs <run> <the other component's id>.
// Prints `ok - <name>` or `not ok - <name>: ...` for each; exits non-zero on any failure.
import { need } from "./env.mjs"
import { PROTOCOL } from "./envelope.mjs"
import { everSeenFailed, noneEverFailed, notFailed } from "./agent-state.mjs"
import { deleting, skipUnlessDeleting } from "./deletion.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { Effect, Exit, Layer, Option, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, Invocation, ShemProvider } from "shem"
import { agentGone } from "../src/oplog-page.ts"
import { items } from "./oplog-items.mjs"
import { oplogEntries } from "./oplog-cursor.mjs"
import { followLog, ownSignal, untilOwn } from "./creations.mjs"
import { agentOwn, routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const run = Number(process.argv[2])
const component = process.argv[3]
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem-other`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
/** The other component's retention (other/src/main.ts), ms. */
const R = 5000
const OTick = Actor.define("otick", { make: { run: Schema.String }, methods: { count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
let failed = false
const check = async (name, f) => {
  try { await f(); noneEverFailed(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
  finally { everSeenFailed.clear() }
}
const post = async (path, body) => {
  const r = await fetch(`${base}${path}`, { method: "POST", ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text() }
}
/** Whether Golem knows the agent `name` (`Type("param")`); one Golem has
 *  Failed fails the check at once (`notFailed`: never kept nor deleted). */
const known = async (name) => {
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` } })
  const text = await r.text()
  if (r.status === 404) return false
  if (r.status === 200) {
    notFailed(name, text)
    return true
  }
  throw new Error(`Golem's REST API answered ${r.status} for ${name}`)
}
const recordOf = (handle) => `ShemOtherInbox(${JSON.stringify(handle)})`
/** Until no record of these handles is known to Golem; `ms` a ceiling far beyond the retention, only so a check that
 *  never sees it fails rather than waiting for ever. */
const gone = async (handles, what, ms = 20 * R + 120_000) => {
  let left = handles
  for (const by = Date.now() + ms; left.length > 0; await new Promise((r) => setTimeout(r, 500))) {
    if (Date.now() > by) throw new Error(`${what}: ${left.length} record(s) still kept after ${ms / 1000} s (${left.slice(0, 3).map(recordOf).join(", ")})`)
    const still = []
    for (const h of left) if (await known(recordOf(h))) still.push(h)
    left = still
  }
}
const wakerOf = (handle) => `ShemOtherWaker(${JSON.stringify(`rc:${handle}`)})`
const client = ShemProvider.remote({ actors: [OTick] }).pipe(Layer.provideMerge(Http.provider(base)))
const go = (effect) => Effect.runPromise(Effect.provide(effect, client))
const attach = (r) => Effect.exit(Effect.flatMap(Invocation.attach(OTick)(r), (call) => Ch.runCollect(call)))
/** The invocations of `fn` in an agent's oplog, of component `comp` (their start times), and whether Golem knows the
 *  agent. */
const looksIn = async (comp, agent, fn) => {
  const path = `${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}`
  let known = true
  // (read by cursor, ticket 321: a page Golem cut by size is not the last)
  const entries = await oplogEntries(async (from) => {
    const r = await fetch(`${path}/oplog?from=${from}&count=100`, { headers: { authorization: `Bearer ${token}` } })
    // (an agent Golem does not know: 404, or, for its oplog, 400 "… does not exist", G44; what was read stands)
    if (r.status !== 200) {
      const text = await r.text()
      if (agentGone(r.status, text)) { known = false; return { entries: [], next: null } }
      throw new Error(`the oplog of ${agent}: ${r.status} ${text.slice(0, 200)}`)
    }
    return r.json()
  })
  const out = []
  for (const e of entries) {
    const x = e.entry ?? { type: e.entryType, timestamp: e.timestamp }
    if (x.type === "AgentInvocationStarted" && JSON.stringify(x.invocation ?? x).includes(`"${fn}"`)) out.push(Date.parse(x.timestamp))
  }
  return { known, looks: out }
}
/** A record's deadline (ms), once it has one: its end's `finish` (which stamps it, `keptUntil`) plus its retention;
 *  undefined before. Read from Golem's own record of `finish`, the record's oplog, not a clock of this script's. */
const deadlineIn = async (comp, record, retention) => {
  const l = await looksIn(comp, record, "finish")
  if (!l.known) throw new Error(`${record} is not known to Golem before its deadline`)
  return l.looks.length > 0 ? l.looks[0] + retention : undefined
}
/** Until `f` answers something other than undefined; a ceiling only, so a check that never sees it fails. Given
 *  `own`, the agents the wait is on (the record, or the reader's request: scripts/route-own.mjs), the ceiling is net of
 *  Golem's creation of them (scripts/creations.mjs, ticket 494 part b). */
const until = async (what, f, ms = 120_000, own) => {
  if (own !== undefined) return untilOwn(what, f, ms, own)
  for (const by = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 250))) {
    const v = await f()
    if (v !== undefined) return v
    if (Date.now() > by) throw new Error(`${what}: not within ${ms / 1000} s`)
  }
}
/** Until `ms` (a time), the script's own wait. */
const sleepUntil = (ms) => new Promise((ok) => setTimeout(ok, Math.max(0, ms - Date.now())))
const notFound = (exit, what) => {
  const e = Exit.findErrorOption(exit)
  assert.ok(Option.isSome(e) && e.value instanceof Invocation.ReceiptNotFound, `${what}: ${String(exit)}`)
  return e.value
}

await check("host-cleanup-read-at-start", async () => {
  const r = await fetch(`${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/deploy-probe/startup`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } })
  const text = await r.text()
  assert.ok(r.status === 200 && text.includes('"read"') && !text.includes("not read"), `the deploy probe answered ${r.status} ${text}`)
})

await check("receipt-retention-bounded", () => go(Effect.gen(function* () {
  const c = Actor.client(OTick)({ run: `rr-${run}` })
  const receipts = []
  for (let i = 0; i < 8; i++) receipts.push(yield* c.count.submit({ to: 2 }))
  // (each attached before its deadline: its elements and its end)
  for (const r of receipts) { const x = yield* attach(r); assert.ok(Exit.isSuccess(x) && Array.from(x.value).join() === "1,2", String(x)) }
  const kept = []
  for (const r of receipts) if (yield* Effect.promise(() => known(recordOf(r.handle)))) kept.push(r.handle)
  assert.ok(kept.length > 0, "the records are kept before their deadline")
  // (past each one's deadline, its end's `finish` plus R: an attach hears ReceiptNotFound while the record's agent is
  // still there, the lapse itself, not its deletion)
  const deadlines = []
  for (const r of receipts) deadlines.push(yield* Effect.promise(() => until(`the end of ${recordOf(r.handle)}`, () => deadlineIn(component, recordOf(r.handle), R), undefined, agentOwn(recordOf(r.handle)))))
  yield* Effect.promise(() => sleepUntil(Math.max(...deadlines) + 1000))
  const lapsedAt = Date.now()
  for (const r of receipts.slice(0, 2)) {
    if (!deleting) assert.ok(yield* Effect.promise(() => known(recordOf(r.handle))), `the record ${r.handle} is not there past its deadline, its deletion off`)
    notFound(yield* attach(r), "an attach past the deadline")
  }
  // (and the attach past the deadline looked at no record (Q-receipt, Invariant Q's step 2d): its first look goes
  // through the actor's agent, which answers ReceiptNotFound itself past the deadline, so no look reaches the record
  // (`admit` or `attach` in its oplog after the deadline), and none makes it again once deleted. The
  // `direct-first-look` mutant, a reader's first look sent straight to the record's `attach`, reaches it)
  for (const r of receipts.slice(0, 2)) for (const fn of ["admit", "attach"]) {
    const l = yield* Effect.promise(() => looksIn(component, recordOf(r.handle), fn))
    const late = l.looks.filter((t) => t >= lapsedAt)
    assert.equal(late.length, 0, `${recordOf(r.handle)} had ${late.length} ${fn} look(s) after its deadline`)
  }
  if (!skipUnlessDeleting("receipt-retention-bounded-gone")) {
    // (every record deleted once its retention has passed: none is kept for ever)
    yield* Effect.promise(() => gone(receipts.map((r) => r.handle), "the records past their retention"))
    for (const r of receipts.slice(0, 2)) notFound(yield* attach(r), "an attach after the deletion")
    for (const r of receipts.slice(0, 2)) assert.ok(!(yield* Effect.promise(() => known(recordOf(r.handle)))), `the record ${r.handle} was made again by an attach after its deletion`)
  }
})))

await check("receipt-retention-not-found", async () => {
  const key = encodeURIComponent(`arg:${JSON.stringify({ run: `rr-${run}` })}`)
  const one = await post(`/otick/${key}/count/receipts/never-${run}`)
  assert.equal(one.status, 404, one.text)
  assert.deepEqual(JSON.parse(one.text).error, { _tag: "ReceiptNotFound", actor: { actor: "otick", key: `arg:${JSON.stringify({ run: `rr-${run}` })}` }, method: "count", handle: `never-${run}` })
  await go(Effect.gen(function* () {
    const c = Actor.client(OTick)({ run: `rr-${run}` })
    const e = notFound(yield* attach({ actor: Actor.idOf(c), method: "count", handle: `c-never-${run}` }), "never submitted, through Http.provider")
    assert.deepEqual([e.actor.actor, e.method, e.handle], ["otick", "count", `c-never-${run}`])
  }))
  // (none made: the actor's agent answers for a handle it holds no record of)
  for (const h of [`never-${run}`, `c-never-${run}`]) assert.ok(!(await known(recordOf(h))), `an attach to a receipt never submitted made ${recordOf(h)}`)
})

/** The invocations Golem started on the agent `name` from `since` (ms) to `to`, read from its oplog through the REST
 *  API, a page of 100 at a time. */
const invocations = async (name, since, to) => {
  const path = `${api}/v1/components/${component}/workers/${encodeURIComponent(name)}`
  // (read by cursor, ticket 321)
  const entries = await oplogEntries(async (from) => {
    const r = await fetch(`${path}/oplog?from=${from}&count=100`, { headers: { authorization: `Bearer ${token}` } })
    if (r.status !== 200) throw new Error(`the oplog of ${name}: ${r.status} ${(await r.text()).slice(0, 200)}`)
    return r.json()
  })
  let n = 0
  for (const e of entries) {
    const x = e.entry ?? { type: e.entryType, timestamp: e.timestamp }
    const at = Date.parse(x.timestamp)
    if (x.type === "AgentInvocationStarted" && at >= since && at <= to) n++
  }
  return n
}

/** A record's deadline waker (Invariant Q, step 2d), in the other component. */
// (nothing is scheduled into a record, and nothing invokes it after its end but its holders: asked 130 s and never
// attached, it is invoked by nothing between 30 s and 125 s after its submission (before step 2b, a look every 60 s,
// `KEPT_LOOK`, 1,440 invocations of a record kept 24 hours); past its deadline an attach hears ReceiptNotFound. With
// deletion on, at its deadline its waker, `ShemOtherWaker("rc:<handle>")`, triggers its `expire`, and the record
// deletes itself; the waker then deletes itself too (the coordinator's ruling, point 2: no waker remains once its
// record has expired), each within 60 s of the deadline. Mutants: `record-no-expire` (the waker never triggers
// `expire`: the record is kept), `record-waker-kept` (the waker does not delete itself: it is left). With deletion off
// no waker is made at all, the record's deadline judged by its looks alone (`keptUntil`); the `waker-without-switch`
// mutant makes one all the same)
await check("receipt-retention-deadline-waker", () => go(Effect.gen(function* () {
  const c = Actor.client(OTick)({ run: `rl-${run}` })
  const t0 = Date.now()
  const r = yield* Invocation.withRetention(c.count.submit({ to: 2 }), "130 seconds")
  yield* Effect.promise(() => new Promise((ok) => setTimeout(ok, 125_000 - (Date.now() - t0))))
  assert.ok(yield* Effect.promise(() => known(recordOf(r.handle))), "the record is kept before its deadline")
  assert.equal(yield* Effect.promise(() => known(wakerOf(r.handle))), deleting, deleting ? "the record's waker does not sleep before its deadline" : "a waker was made for the record, its deletion off")
  const n = yield* Effect.promise(() => invocations(recordOf(r.handle), t0 + 30_000, Date.now()))
  assert.equal(n, 0, `the record was invoked ${n} times between 30 s and 125 s after its submission, its deadline at 130 s`)
  const deadline = yield* Effect.promise(() => until("the record's end", () => deadlineIn(component, recordOf(r.handle), 130_000), undefined, agentOwn(recordOf(r.handle))))
  yield* Effect.promise(() => sleepUntil(deadline + 1000))
  if (!deleting) assert.ok(yield* Effect.promise(() => known(recordOf(r.handle))), "the record is not there past its deadline, its deletion off")
  notFound(yield* attach(r), "an attach past the deadline")
  if (!skipUnlessDeleting("receipt-retention-deadline-waker-gone")) {
    yield* Effect.promise(() => gone([r.handle], "the record past its deadline", 60_000))
    yield* Effect.promise(async () => {
      for (const by = Date.now() + 60_000; await known(wakerOf(r.handle)); await new Promise((ok) => setTimeout(ok, 500)))
        if (Date.now() > by) throw new Error(`the record's waker ${wakerOf(r.handle)} is still there 60 s after the record went`)
    })
  } else assert.ok(!(yield* Effect.promise(() => known(wakerOf(r.handle)))), "a waker was made for the record, its deletion off")
})))

// (per submission: `Invocation.withRetention`, over HTTP the `Receipt-Retention` header; the host's 5 s otherwise)
await check("receipt-retention-per-submit", () => go(Effect.gen(function* () {
  const c = Actor.client(OTick)({ run: `rs-${run}` })
  const long = yield* Invocation.withRetention(c.count.submit({ to: 1 }), "40 seconds")
  const short = yield* c.count.submit({ to: 1 })
  const shortBy = yield* Effect.promise(() => until("the short record's end", () => deadlineIn(component, recordOf(short.handle), R), undefined, agentOwn(recordOf(short.handle))))
  yield* Effect.promise(() => sleepUntil(shortBy + 1000))
  notFound(yield* attach(short), "an attach past the host's 5 s")
  if (!skipUnlessDeleting("receipt-retention-per-submit-gone")) yield* Effect.promise(() => gone([short.handle], "the record kept the host's 5 s"))
  assert.ok(yield* Effect.promise(() => known(recordOf(long.handle))), "the record asked 40 s is kept past 5 s")
  const x = yield* attach(long)
  assert.ok(Exit.isSuccess(x) && Array.from(x.value).join() === "1", String(x))
  const key = encodeURIComponent(`arg:${JSON.stringify({ run: `rs-${run}` })}`)
  const bad = yield* Effect.promise(async () => {
    const r = await fetch(`${base}/otick/${key}/count/receipts`, { method: "POST", body: JSON.stringify({ to: 1 }), headers: { "receipt-retention": "soon" } })
    return { status: r.status, text: await r.text() }
  })
  assert.equal(bad.status, 400, bad.text)
})))

// (a caller attached from Effect code in an agent, before the deadline, that reads slowly: it hears every element
// and the end, however long after the deadline it reads them, as every provider's caller does. Invariant Q, step 2d:
// its first look goes through the actor's agent, which admits it to the record as a holder, and the record is deleted
// only once it has left, its release, whatever its deadline. No clock decides it, only latches and what Golem records:
// `gate.latched`, submitted here with a 2 s retention, emits 1 and 2 and parks on its gate's `wait`; the main
// component's `slowreader` (src/app.ts) attaches by its receipt and parks in its handling of 1 on a second gate, holding
// 2 unread, so its port only touches the record. Once the reader is parked (that gate's `parked`), the first gate is
// opened: 3 and the end come. Once the record's waker has brought its deadline (`expire` in the record's oplog), the
// second is opened, and the reader reads on. The `record-closes-on-expire` mutant (the record closes at `expire` without
// waiting for its readers) deletes it under the reader)
const mainBase = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const mainComponent = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()
/** The invocations of `fn` in an agent's oplog, of the main component (their start times), and whether Golem knows it. */
const looksOf = (agent, fn) => looksIn(mainComponent, agent, fn)
/** The record's deadline, once it has come: its waker's `expire` with deletion on, else its end's `finish` plus its
 *  2 s retention (`gate.latched`'s, `parkedReader`), once past. */
const deadlineCame = async (record) => {
  if (deleting) { const l = await looksOf(record, "expire"); if (!l.known) throw new Error("the record was deleted before its deadline was seen"); return l.looks.length > 0 ? l.looks[0] : undefined }
  const d = await deadlineIn(mainComponent, record, 2000)
  return d !== undefined && Date.now() >= d ? d : undefined
}
/** Until the reader's last word to the record (`leave`, Invariant Q) is in the record's oplog: what its deletion,
 *  with deletion on, waits for; with it off, what the check reads instead. */
const leftBy = (record, what) => until(`the record left by its ${what} (a leave in its oplog)`, async () => (await looksOf(record, "leave")).looks.length > 0 ? true : undefined, 60_000, agentOwn(record))
const gateKey = (n) => encodeURIComponent(`arg:{"run":${n}}`)
const gatePost = async (n, m) => { const r = await fetch(`${mainBase}/gate/${gateKey(n)}/${m}`, { method: "POST", signal: ownSignal(60_000, routeOwn(`${mainBase}/gate/${gateKey(n)}/${m}`)) }); const text = await r.text(); if (r.status !== 200) throw new Error(`gate ${m}: ${r.status} ${text.slice(0, 200)}`); return JSON.parse(text) }
/** An `hbnote`'s text. */
const noteOf = async (name) => {
  const r = await fetch(`${mainBase}/hbnote/${encodeURIComponent(`arg:{"name":${JSON.stringify(name)}}`)}/get`, { method: "POST", signal: ownSignal(60_000, routeOwn(`${mainBase}/hbnote/${encodeURIComponent(`arg:{"name":${JSON.stringify(name)}}`)}/get`)) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`hbnote get: ${r.status} ${text.slice(0, 200)}`)
  return JSON.parse(text)
}
/** `gate.latched` on gate `g`, submitted with a 2 s retention, and `slowreader` attached to it and parked holding 2
 *  unread: on gate `latch`, or (`note`: the `hbnote` it sets to its agent's id) on a Golem promise of its own, noted in
 *  `<note>-promise`; then gate `g` opened, so 3 and the end come. Its record, the reader's answer to come, and when `g`
 *  was opened. */
const parkedReader = async (g, latch, note, open = true) => {
  const sent = await fetch(`${mainBase}/gate/${gateKey(g)}/latched/receipts`, { method: "POST", headers: { "receipt-retention": "2000" }, signal: ownSignal(60_000, routeOwn(`${mainBase}/gate/${gateKey(g)}/latched/receipts`)) })
  const receipt = JSON.parse(await sent.text())
  assert.equal(sent.status, 202, JSON.stringify(receipt))
  const record = `ShemInbox(${JSON.stringify(receipt.handle)})`
  const reader = fetch(`${mainBase}/fn/slowreader`, { method: "POST", body: JSON.stringify({ key: receipt.actor.key, handle: receipt.handle, latch, note }), headers: { "content-type": "application/json" }, signal: ownSignal(300_000, routeOwn(`${mainBase}/fn/slowreader`)) })
    .then(async (r) => ({ status: r.status, text: await r.text() }))
  // (a reader that answers before it parks says why: its answer fails the waits below at once)
  let answered
  void reader.then((x) => { answered = x }, (e) => { answered = { status: 0, text: String(e) } })
  const early = () => { if (answered !== undefined) throw new Error(`the reader answered before it was released: ${answered.status} ${answered.text.slice(0, 300)}`) }
  try { await until("the reader parked, holding its first elements", async () => { early(); return (note === "" ? (await gatePost(latch, "parked")).length === 1 : (await noteOf(`${note}-promise`)) !== "") ? true : undefined }, undefined, routeOwn(`${mainBase}/fn/slowreader`)) }
  catch (e) {
    // (what else is known: whether the invocation is parked on its latch, and the reader's own answer, at its ceiling)
    const own = await gatePost(g, "parked").catch((x) => String(x))
    const ans = await Promise.race([reader, new Promise((r) => setTimeout(() => r({ status: 0, text: "no answer within 300 s" }), 300_000))])
    throw new Error(`${e.message} (the invocation parked on its latch: ${own}; the reader answered ${ans.status} ${String(ans.text).slice(0, 400)})`)
  }
  const openGate = async () => assert.equal(await gatePost(g, "open"), 1, "the invocation was not parked on its latch")
  const opened = Date.now()
  if (open) await openGate()
  return { record, reader, opened, openGate }
}
await check("receipt-retention-reader-lease", async () => {
  const latch = run * 10 + 7
  const { record, reader } = await parkedReader(run, latch, "")
  // (its deadline come: the end after the gate opened plus its 2 s retention (with deletion on, the record's `expire`);
  // the record still there, held by its reader)
  await until("the record's deadline", () => deadlineCame(record), undefined, agentOwn(record))
  assert.ok((await looksOf(record, "finish")).known, "the record was deleted at its deadline though its reader was attached")
  await gatePost(latch, "open")
  const heard = await reader
  assert.equal(heard.status, 200, heard.text)
  assert.equal(JSON.parse(heard.text), "1,2,3 done", `the slow reader heard ${heard.text}`)
  await leftBy(record, "reader")
  // (then deleted, once its reader has left: within 60 s, `receipt-retention-deadline-waker`'s bound)
  if (!skipUnlessDeleting("receipt-retention-reader-lease-gone")) await until("the record deleted after its reader left", async () => (await looksOf(record, "expire")).known ? undefined : true, 60_000, agentOwn(record))
})

// (a live reader parked longer than `CALLER_LEASE` (10 s), not stalled, keeps reading its record past the deadline:
// its runtime renews its lease whether or not it reads, and a look past the deadline finds it lapsed only if its last
// look was a lease ago. The reader parks holding 2 unread, the invocation ends, its deadline comes; two leases after
// that (by Golem's own record of `finish`, or with deletion on of `expire`), the record still known, the reader is released and hears
// every element and the end. The `lapse-without-lease` mutant (a look past the deadline taken for lapsed whatever the
// reader's last look) has it hear ReceiptNotFound)
await check("receipt-retention-reader-parked", async () => {
  const latch = run * 10 + 6
  const { record, reader } = await parkedReader(run * 10 + 5, latch, "")
  const expired = await until("the record's deadline", () => deadlineCame(record), undefined, agentOwn(record))
  await until("two leases past the deadline, the record kept", async () => {
    const l = await looksOf(record, "finish")
    if (!l.known) throw new Error("the record was deleted though its reader was alive, parked")
    return Date.now() - expired >= 2 * 10_000 ? true : undefined
  }, 180_000, agentOwn(record))
  await gatePost(latch, "open")
  const heard = await reader
  assert.equal(heard.status, 200, heard.text)
  assert.equal(JSON.parse(heard.text), "1,2,3 done", `the reader parked past its lease heard ${heard.text}`)
})

// (a reader whose lease lapsed, its agent stalled longer than `CALLER_LEASE` (10 s), is let go as a reader past the
// deadline; looking again, it hears `ReceiptNotFound` at once, as an attach after the deadline does, is never failed
// by Golem, and sends its `leave` (the `lapsed-no-leave` mutant sends none). With deletion on, Invariant Q, step 2d: the record is deleted only once its readers have left, so at its deadline (its
// waker's `expire`) it "holds back its deletion until its reader leaves", counted by `/~held`, until the reader, which
// has heard, leaves; then it deletes itself after the reader's last word (the `record-reader-unheld` mutant counts an
// interrupted reader as away: the record is deleted with the reader stopped, and its look under way, made again, fails
// the reader for good, "RPC target activation fingerprint changed during replay", rr10, 2026-12-16). So the stall comes
// with a look under way: the record's inbox held (its `hold`, a test hook), the reader's next touch waits on it, read
// from Golem's count of the inbox's pending invocations; then the reader's agent is interrupted, as LS-4 stalls a
// worker, and resumed once the record is held back and a lease has passed since its deadline. The reader, parked on a Golem promise of its own meanwhile, is then
// released, and must answer within 60 s, a ceiling only, so a reader that waits for ever, or one Golem failed, fails)
/** The inboxes whose deletion waits for a holder, as the main component's log "held-back" counts them (`/~held`). */
const heldNow = async () => {
  const r = await fetch(`${mainBase}/~held`, { method: "POST", signal: ownSignal(60_000, routeOwn(`${mainBase}/~held`)) })
  const text = await r.text()
  assert.equal(r.status, 200, `~held: ${text.slice(0, 200)}`)
  return JSON.parse(text).held
}
const pendingAt = async (agent) => {
  const r = await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(agent)}`, { headers: { authorization: `Bearer ${token}` } })
  if (r.status !== 200) throw new Error(`the metadata of ${agent}: ${r.status} ${(await r.text()).slice(0, 200)}`)
  const j = await r.json()
  return Number(j.pendingInvocationCount ?? j.metadata?.pendingInvocationCount ?? 0)
}
await check("receipt-retention-reader-lapsed", async () => {
  const latch = run * 10 + 8
  const note = `lapsed-${run}`
  const { record, reader, openGate } = await parkedReader(run * 10 + 9, latch, note, false)
  const worker = await noteOf(note)
  // (held 15 s: time for the reader's next touch to queue behind the hold, and for the stall to begin, before the
  // inbox takes it; the invocation's end, sent meanwhile, queues behind that touch)
  execFileSync("golem", ["agent", "invoke", "-L", "--no-stream", "--trigger", record, "hold", "15000"], { stdio: "ignore", timeout: 60_000 })
  await until("a look of the reader's under way, waiting on the held record", async () => (await pendingAt(record)) >= 1 ? true : undefined, 30_000, agentOwn(record))
  execFileSync("golem", ["agent", "interrupt", "-L", worker], { stdio: "ignore" })
  try {
    await openGate()
    let deadline
    if (deleting) {
      // (its deadline brought by its waker, then held back for its reader, which has not left)
      await until("the record held back for its stalled reader", async () => (await heldNow()).includes(record) ? true : undefined, 120_000, agentOwn(record))
      const expired = await looksOf(record, "expire")
      assert.ok(expired.known && expired.looks.length > 0, "the record was deleted with its reader stalled")
      deadline = expired.looks[0]
    } else deadline = await until("the record's deadline", () => deadlineCame(record), undefined, agentOwn(record))
    // (stalled a lease past the deadline, `CALLER_LEASE`, 10 s: its last look, the touch held above, came before the
    // end, so before the deadline; a look of its own after this finds its lease lapsed)
    await sleepUntil(deadline + 10_000 + 1000)
  } finally { execFileSync("golem", ["agent", "resume", "-L", worker], { stdio: "ignore" }) }
  const released = await fetch(`${mainBase}/fn/releasepromise`, { method: "POST", body: JSON.stringify({ id: await noteOf(`${note}-promise`) }), headers: { "content-type": "application/json" }, signal: ownSignal(60_000, routeOwn(`${mainBase}/fn/releasepromise`)) })
  assert.equal(released.status, 200, `releasepromise: ${await released.text()}`)
  const heard = await Promise.race([reader, new Promise((r) => setTimeout(() => r({ status: 0, text: "no answer within 60 s of its release" }), 60_000))])
  if (heard.status !== 200) throw new Error(`${heard.text} (its stage: ${JSON.stringify(await noteOf(`${note}-stage`))})`)
  const text = JSON.parse(heard.text)
  assert.ok(/^1(,2)? failed: .*ReceiptNotFound/.test(text), `the reader stalled past its lease heard ${heard.text}, not ReceiptNotFound`)
  // (left by its reader, then, with deletion on, deleted after its last word: within 60 s)
  if (!skipUnlessDeleting("receipt-retention-reader-lapsed-gone")) {
    await until("the record deleted, left by its reader", async () => (await looksOf(record, "expire")).known ? undefined : true, 60_000, agentOwn(record))
    assert.ok(!(await heldNow()).includes(record), "the record is still counted as held back")
  } else await leftBy(record, "reader")
})

// (decision 391's parity: a router re-attached to a stream whose record goes under it mid-stream answers as
// `Http.handler` does on every provider (code/shem's RR17): 200, the elements it had, then the 404's body as its end
// line, `{"error":{"_tag":"ReceiptNotFound",...}}`; and the router, told so, sends its `leave`, its last word (in the
// record's oplog), so that, with deletion on, the record is deleted once its deadline has come and its writer let it go. `gate.latched` (2 s retention) emits 1 and 2
// and parks; a router streams them to this request; then the record's traced `lapse` takes its readers' later looks as
// lapsed (as past the deadline a lease after their last look: what a stalled router meets, without stalling one), and
// the router's next look hears it. Mutants: `router-lost-interrupted` (the stream ends `{"interrupted":true}`, as
// 3600b571 had it) and `router-lost-no-close` (no `leave`: the record is kept))
await check("receipt-retention-router-lapsed", async () => {
  const g = run * 10 + 4
  const sent = await fetch(`${mainBase}/gate/${gateKey(g)}/latched/receipts`, { method: "POST", headers: { "receipt-retention": "2000" }, signal: ownSignal(60_000, routeOwn(`${mainBase}/gate/${gateKey(g)}/latched/receipts`)) })
  const receipt = JSON.parse(await sent.text())
  assert.equal(sent.status, 202, JSON.stringify(receipt))
  const record = `ShemInbox(${JSON.stringify(receipt.handle)})`
  const res = await fetch(`${mainBase}/gate/${encodeURIComponent(receipt.actor.key)}/latched/receipts/${encodeURIComponent(receipt.handle)}`, { method: "POST", signal: ownSignal(180_000, routeOwn(`${mainBase}/gate/${encodeURIComponent(receipt.actor.key)}/latched/receipts/${encodeURIComponent(receipt.handle)}`)) })
  assert.equal(res.status, 200, `the router's re-attach: ${res.status}`)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  const got = []
  let rest = "", done = false
  const more = async () => {
    const { done: d, value } = await reader.read()
    if (d) { done = true; return }
    const ls = (rest + value).split("\n")
    rest = ls.pop() ?? ""
    for (const l of ls) if (l !== "") got.push(JSON.parse(l))
  }
  for (const by = Date.now() + 60_000; got.length < 2 && !done;) { if (Date.now() > by) throw new Error(`the router streamed ${JSON.stringify(got)} in 60 s`); await more() }
  assert.deepEqual(got, [{ element: 1 }, { element: 2 }], "the elements before the lapse")
  execFileSync("golem", ["agent", "invoke", "-L", "--no-stream", record, "lapse"], { stdio: "ignore", timeout: 60_000 })
  while (!done) await more()
  assert.deepEqual(got.slice(2), [{ error: { _tag: "ReceiptNotFound", actor: { actor: "gate", key: receipt.actor.key }, method: "latched", handle: receipt.handle } }],
    `the router's stream after the lapse: ${JSON.stringify(got.slice(2))}`)
  // (the invocation ends; the record, left by its router, deleted after its deadline, never Failed)
  await gatePost(g, "open")
  if (skipUnlessDeleting("receipt-retention-router-lapsed-gone")) {
    await leftBy(record, "router")
    notFailed(record, await (await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(record)}`, { headers: { authorization: `Bearer ${token}` } })).text())
    return
  }
  await until("the record deleted, left by its router", async () => {
    const r = await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(record)}`, { headers: { authorization: `Bearer ${token}` } })
    const text = await r.text()
    if (r.status === 404) return true
    notFailed(record, text)
    return undefined
  }, 90_000, agentOwn(record))
})

// (an empty record: a look straight at a record's agent that finds no record (`attach`, `!x.kept`: a handle never
// kept, or a record already deleted) makes the agent. No reader of Shem's looks so (its first look goes through the
// actor's agent, which answers for a handle it holds no record of, `receipt-retention-not-found`, checked first here
// again, n at once), so these looks are made through Golem's REST API, each by a looker of its own, a throwaway
// actor's agent named as a durable holder. Each look is answered no record and registers its looker; the empty record
// is reclaimed, with deletion on, by the record's own rule: once each looker has left (its `leave`, the last word a
// reader sends after its noRecord), never on the first leave alone, another looker's look perhaps under way (G32). 2,
// then 6, lookers at once; the record still there once the first has left, then, with deletion on, gone within
// `gone`'s bound once all have left; never seen Failed (`known`). Mutants (deletion on): `empty-record-kept` (its
// leave never closes it: kept) and `empty-delete-on-first-leave` (it deletes itself on the first leave: gone too soon))
await check("receipt-retention-empty-record", async () => {
  const other = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-other", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))) })()
  const rest = async (path, o = {}) => {
    const r = await fetch(`${api}/v1/${path}`, { ...o, headers: { authorization: `Bearer ${token}`, ...(o.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(60_000) })
    return { status: r.status, text: await r.text() }
  }
  const envName = JSON.parse((await rest(`envs/${other.environmentId}`)).text).name
  const invoke = (handle, m, fields, mode) => rest("agents/invoke-agent", { method: "POST", body: JSON.stringify({
    appName: "shemgolem", envName, agentTypeName: "ShemOtherInbox", mode, methodName: m,
    parameters: { kind: "record", value: { fields: [{ kind: "string", value: handle }] } }, methodParameters: { kind: "record", value: { fields } } }) })
  const hex = component.replace(/-/g, "")
  const uuid = { highBits: { $bigint: BigInt(`0x${hex.slice(0, 16)}`).toString() }, lowBits: { $bigint: BigInt(`0x${hex.slice(16)}`).toString() } }
  // (an inbox method's parameters: its envelope, decision 566, the body as its fields, no origin to tell)
  const enveloped = (body) => [{ kind: "f64", value: PROTOCOL }, { kind: "string", value: JSON.stringify(body) }, { kind: "string", value: "" }]
  /** An enveloped answer read by its type graph (Golem's invoke-agent `result`: `graph` and `value`): `{ tag: "err",
   *  fields: { refused } }` for a refusal (decision 566), else `{ tag: "ok", fields }`, the ok record's fields by name. */
  const answerOf = (text) => {
    const res = JSON.parse(text).result
    const spec = res?.graph?.root?.value?.spec, v = res?.value
    assert.ok(res?.graph?.root?.kind === "result" && v?.kind === "result" && spec !== undefined, `not an enveloped answer: ${text.slice(0, 300)}`)
    const tag = v.value.tag, side = tag === "err" ? spec.err : spec.ok
    const values = v.value.value?.value?.fields ?? []
    return { tag, fields: Object.fromEntries(side.value.fields.map((f, i) => [f.name, values[i]])) }
  }
  /** An answer's ok fields; a refusal fails the check, with its reason. */
  const answered = (r) => {
    const a = answerOf(r.text)
    assert.ok(a.tag === "ok", `refused: ${JSON.stringify(a.fields.refused?.value ?? a.fields)}`)
    return a.fields
  }
  // (the reader on answers as Golem gives them: the answer's type graph names its `refused` case whatever the answer, so
  // a reader that matched the text, as before full run 5, took every answer for a refusal; mutant `regex-refused`)
  {
    const graph = { root: { kind: "result", value: { spec: {
      err: { kind: "record", value: { fields: [{ body: { kind: "string", value: {} }, name: "refused" }] } },
      ok: { kind: "record", value: { fields: [{ body: { kind: "option", value: {} }, name: "kept" }, { body: { kind: "list", value: {} }, name: "elements" }] } } } } } }
    const answer = (tag, fields) => JSON.stringify({ result: { graph, value: { kind: "result", value: { tag, value: { kind: "record", value: { fields } } } } } })
    const none = answer("ok", [{ kind: "option", value: { inner: null } }, { kind: "list", value: { elements: [] } }])
    const some = answer("ok", [{ kind: "option", value: { inner: { kind: "record", value: { fields: [] } } } }, { kind: "list", value: { elements: [] } }])
    const refusal = answer("err", [{ kind: "string", value: "protocol 4, refused" }])
    const readers = {
      graph: (t) => { const a = answerOf(t); return { refused: a.tag === "err", kept: a.tag === "ok" && a.fields.kept?.value?.inner !== null } },
      "regex-refused": (t) => { const u = t.replace(/\\"/g, '"'); return { refused: /"refused"/.test(u), kept: /"kept"\s*:\s*\{/.test(u) } }
    }
    const want = [[none, { refused: false, kept: false }], [some, { refused: false, kept: true }], [refusal, { refused: true, kept: false }]]
    const right = (read) => want.every(([t, w]) => JSON.stringify(read(t)) === JSON.stringify(w))
    assert.ok(right(readers.graph), "receipt-retention-answer-reader: the reader misreads an answer")
    assert.ok(!right(readers["regex-refused"]), "receipt-retention-answer-reader: mutant regex-refused not caught")
    console.log("ok - receipt-retention-answer-reader: answers read by their type graph (no record, a record kept, a refusal); mutant regex-refused caught")
  }
  const holderOf = (name) => JSON.stringify({ id: JSON.stringify({ componentId: { uuid }, agentId: name }), component, name, durable: true, reads: false })
  /** The record's metadata, or undefined once Golem has it no more. */
  const metaOf = async (name) => {
    const r = await rest(`components/${component}/workers/${encodeURIComponent(name)}`)
    if (r.status === 404) return undefined
    assert.equal(r.status, 200, `${name}: ${r.text.slice(0, 200)}`)
    notFailed(name, r.text)
    return JSON.parse(r.text)
  }
  /** Whether its oplog has a `leave` invocation started. */
  const leaveStarted = async (name) => {
    // (read by cursor, ticket 321; a page not read, its status not 200, ends the read with what was read)
    const entries = await oplogEntries(async (from) => {
      const r = await rest(`components/${component}/workers/${encodeURIComponent(name)}/oplog?from=${from}&count=100`)
      return r.status !== 200 ? { entries: [], next: null } : JSON.parse(r.text)
    })
    return entries.some((e) => (e.entry ?? { type: e.entryType }).type === "AgentInvocationStarted" && JSON.stringify(e.entry ?? {}).includes('"leave"'))
  }
  for (const n of [2, 6]) {
    const handle = `rc-empty-${run}-${n}`, record = recordOf(handle)
    // (through Shem's client, n at once: each ReceiptNotFound, and no record's agent made)
    await go(Effect.gen(function* () {
      const c = Actor.client(OTick)({ run: `re-${run}` })
      const exits = yield* Effect.all(Array.from({ length: n }, () => attach({ actor: Actor.idOf(c), method: "count", handle })), { concurrency: "unbounded" })
      for (const x of exits) notFound(x, "an attach of a receipt never kept")
    }))
    assert.ok(!(await known(record)), `an attach through Shem's client made ${record}`)
    // (its lookers: throwaway actors' agents, made by a call each)
    const lookers = []
    for (let i = 0; i < n; i++) {
      const key = `arg:${JSON.stringify({ run: `re-${run}-${n}-${i}` })}`
      const made = await post(`/otick/${encodeURIComponent(key)}/count`, JSON.stringify({ to: 0 }))
      assert.equal(made.status, 200, `the looker's actor: ${made.text.slice(0, 200)}`)
      const name = `ShemOtick(${JSON.stringify(key)})`
      assert.ok(await known(name), `the looker ${name} is not known to Golem`)
      lookers.push(name)
    }
    // (n looks at once, each answered no record)
    const looks = await Promise.all(lookers.map((l) => invoke(handle, "attach", enveloped({ from: 0, holder: holderOf(l) }), "await")))
    for (const r of looks) assert.ok(r.status === 200 && answered(r).kept?.value?.inner === null, `a look at the empty record: ${r.status} ${r.text.slice(0, 300)}`)
    assert.ok(await known(record), `${record} not made by the looks`)
    // (the first looker leaves: the record waits for the others)
    const first = await invoke(handle, "leave", enveloped({ holder: holderOf(lookers[0]) }), "schedule")
    assert.equal(first.status, 200, `the first leave: ${first.text.slice(0, 200)}`)
    await until("the first leave handled", async () => {
      const m = await metaOf(record)
      if (m === undefined) throw new Error(`${record} deleted on its first looker's leave, ${n - 1} other looker(s) not left`)
      return String(m.status).toLowerCase() === "idle" && Number(m.pendingInvocationCount ?? m.metadata?.pendingInvocationCount ?? 0) === 0 && (await leaveStarted(record)) ? true : undefined
    }, 60_000, agentOwn(record))
    assert.ok(await known(record), `${record} deleted on its first looker's leave`)
    // (the others leave, their agents then deleted by this script (throwaway agents): with deletion on, the record gone,
    // never Failed)
    for (const l of lookers.slice(1)) {
      const r = await invoke(handle, "leave", enveloped({ holder: holderOf(l) }), "schedule")
      assert.equal(r.status, 200, `a leave: ${r.text.slice(0, 200)}`)
    }
    for (const l of lookers) {
      const r = await rest(`components/${component}/workers/${encodeURIComponent(l)}`, { method: "DELETE" })
      assert.ok(r.status === 200 || r.status === 404, `deleting the looker ${l}: ${r.status} ${r.text.slice(0, 200)}`)
    }
    if (deleting) {
      await gone([handle], `the empty record, left by its ${n} lookers`)
      console.log(`# receipt-retention-empty-record-reclaimed: ${n} lookers at once, the empty record reclaimed`)
    } else {
      await until(`every leave handled by ${record}`, async () => (await looksIn(component, record, "leave")).looks.length >= n ? true : undefined, 60_000, agentOwn(record))
      assert.ok(await known(record), `${record} deleted, its deletion off`)
    }
  }
})

skipUnlessDeleting("receipt-retention-empty-record-reclaimed")
process.exit(failed ? 1 : 0)
