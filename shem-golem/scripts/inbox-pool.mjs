// The inbox pool's server checks (decision 591), test.sh's pool part, on a server of its own: slot-exhausted holds
// every slot of the main component's 16 pool inboxes, so nothing else may run beside it.
// - inbox-per-call: once the pool is warm (all 64 pooled workers made, by 64 latched calls of `fnlatch` at once, then
//   released: a pooled worker is made at its first run, and a slot is freed only after its call's answer, so calls one
//   at a time still reach later slots; and WARM calls of each kind), CALLS calls through the router, one at a time (an
//   actor's method, `keyer.go`, and a function, `price`, which makes no agent), make no new ShemInbox, ShemFunction or
//   ShemFunctionInput agent: each type's count, by Golem's `workers/find` listing, is the same before and after. And
//   from the first call on, before the warm, after every call: no ShemInbox but the pools' (`pool-3-<n>`,
//   `wpool-3-<n>`) and no ShemFunctionInput exists, so a call that makes its own fails at once, by count, not by the
//   latches' wait. A count that differs names each agent added, removed, or listed more than once in either listing
//   (scripts/listing-diff.mjs). Mutant `claim-own-agent` (a call's inbox an agent of its own, named by its handle, as before
//   decision 591). Each pair of calls is said as it ends, with its times (the calls, and the listing after each,
//   most of a pair), so that only a pair that is itself stuck can trip golem-server's progress deadline (decision 704).
// - receipt-gets: RECEIPT_GETS re-attaches to receipt handles never kept (random) each answer 404 `ReceiptNotFound`
//   and make no agent of any type (decision 607: a look goes through the actor, which calls no record it holds none
//   of). Mutant `empty-record-back` (the router's first look goes straight to the record's agent).
// - slot-stale: a slot of `ShemInbox("pool-3-0")` claimed by hand (`claim`, no holder), freed by its reader's `close`
//   and its writer's `letGo`, then claimed again under the same handle (a retry keeps its handle, decision 592): a
//   late `push` addressed to the first claim's generation, and one to another incarnation, are refused, never
//   delivered (the second claim's `read` has no element), and each is named in ShemLog `inbox-stale` with the agent,
//   the slot, the write's incarnation, generation and handle, the slot's own incarnation and generation, and the
//   reason (decision 604). Mutants `slot-gen-unchecked` (`viaSlot` takes the word's generation for the slot's: the
//   late push is delivered) and `stale-unlogged` (no ShemLog record).
// - slot-exhausted: every slot of the 16 pool inboxes claimed by hand (no holder, so no sweep frees them); a call of
//   `keyer.go` then ends 503 `Unavailable` `Exhausted{resource: "inbox", limit: 1024}`, `ran: false`, `Retry-After: 1`,
//   between EXHAUSTED_MIN and EXHAUSTED_MAX of its start, and no inbox agent is made for it; with one slot freed, the
//   next call answers 200. Mutants `inbox-exhausted-at-once` (the claim does not wait) and `inbox-fallback` (a full
//   pool gives the call an agent of its own).
// - slot-leak: every slot used above, by the router's calls and by hand, is free within FREED_BOUND of the last
//   call's end (each held slot freed by its two holders' last words). Mutant `slot-never-freed` (a slot's last word
//   leaves it held).
// - pool-inbox-restart: a slot of `ShemInbox("pool-3-1")` claimed by hand, freed and claimed again (so its generation
//   is past 0), held through a server restart (SHEM_GOLEM_RESTART, the pool part's --restartable server): after it, the
//   pool inbox has the same incarnation, the slot is still held by the call at its generation, a word at the earlier
//   generation is refused (`inbox-stale`, `generation`), and the call's own release frees it at the next generation.
//   Mutant `incarnation-unsnapshotted` (the pool inbox's snapshot drops its incarnation: restored from it after the
//   restart, it draws another, and the held call's words are refused).
// Bounds: as worker-pool.mjs's, said at each constant.
//   node scripts/inbox-pool.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure. Every request and process is bounded.
import { probeIds, restartServer } from "./restart-server.mjs"
import assert from "node:assert/strict"
import { listingDiff } from "./listing-diff.mjs"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, writeFileSync } from "node:fs"
import { need } from "./env.mjs"
import { envelope, answerOf, plainOf } from "./envelope.mjs"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
/** The main component's inbox pool (its default, `POOL_DEFAULTS`): 16 pool inboxes of 64 slots. */
const INBOXES = 16, SLOTS = 64
/** As worker-pool.mjs: the router's budget for a request (`REQUEST_BUDGET`), under the claim's `FIRST_START`, and the
 *  claim's longest back-off (`WATCH_PACE`): an exhausted claim ends between the budget less one back-off and the
 *  budget, plus the answer's way back, 15 s at most. */
const REQUEST_BUDGET = 40_000, WATCH_PACE = 3_000
const EXHAUSTED_MIN = REQUEST_BUDGET - WATCH_PACE - 2_000, EXHAUSTED_MAX = REQUEST_BUDGET + 15_000
/** Every slot freed after the last call: its writer's `letGo` follows its watch's next look at the lease (every
 *  `WATCH_PACE`), as worker-pool.mjs's FREED_BOUND. */
const FREED_BOUND = 60_000
const WARM = 10, CALLS = 50, RECEIPT_GETS = 100
/** The restarted server's start (worker-pool.mjs's RESTART_BOUND, golem-server's START_BOUND). */
const RESTART_BOUND = 300_000
/** The main component's pooled workers (its default), and a latch's worker starting (worker-pool.mjs's LATCHED_BOUND). */
const WORKERS = 64, LATCHED_BOUND = 180_000
/** Claims by hand at once: Golem runs one invocation per agent at a time, so one at a time per pool inbox. */
const CLAIMING = INBOXES

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").slice(0, 6).join(" ")}`) }
}
const say = (s) => console.log(`# inbox-pool: ${s}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const golem = (args, ms = 60_000) => new Promise((done) => execFile("golem", args, { encoding: "utf8", timeout: ms, maxBuffer: 256 * 1024 * 1024 }, (e, out, err) => done({ ok: !e, out: out ?? "", err: `${err ?? ""}${e?.message ?? ""}` })))
const component = await (async () => { const r = await golem(["component", "get", "-L", "shemgolem:effect-main", "--format", "json"]); return JSON.parse(r.out.slice(r.out.indexOf("{"))).componentId })()
const post = async (path, body, headers = {}, ms = 120_000) => {
  const t = Date.now()
  try {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(ms) })
    return { status: r.status, text: await r.text(), headers: r.headers, ms: Date.now() - t }
  } catch (e) { return { status: 0, text: String(e), headers: new Headers(), ms: Date.now() - t } }
}
/** The main component's agents by Golem's `workers/find` listing (paged; tests only, never `golem agent list`): their
 *  ids, `Type("name")`. A page that fails throws. */
const agents = async () => {
  const out = []
  for (let cursor, n = 0; ; n++) {
    assert.ok(n < 1000, "the listing did not end within 1000 pages")
    const r = await fetch(`${api}/v1/components/${component}/workers/find`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ count: 100, precise: true, ...(cursor ? { cursor } : {}) }), signal: AbortSignal.timeout(120_000) })
    const text = await r.text()
    assert.equal(r.status, 200, `the listing's page ${n}: ${text.slice(0, 300)}`)
    const page = JSON.parse(text)
    for (const w of page.workers ?? []) {
      const id = w.agentId?.agentId
      assert.equal(typeof id, "string", `a listed agent with no id: ${JSON.stringify(w).slice(0, 300)}`)
      out.push(id)
    }
    cursor = page.cursor
    if (cursor === undefined || cursor === null || (page.workers ?? []).length === 0) return out
  }
}
const until = async (what, ms, f) => {
  for (const by = Date.now() + ms; ; await sleep(250)) {
    const v = await f()
    if (v !== undefined && v !== false) return v
    if (Date.now() > by) throw new Error(`${what}: not within ${ms} ms`)
  }
}
// (a note's read, asked again by `until` while it has no answer: a 503, or a 409 `{"interrupted":true}`, the
// router's designed end for a call that ran out of its request's budget (REQUEST_BUDGET), which is no read of the
// note. Ticket 452: on a slow server one read took 45 s, was answered 409, and failed inbox-per-call, where asking
// again within the poll's own bound is what the poll is for)
const noteOf = async (name) => {
  const r = await post(`/hbnote/${encodeURIComponent(`arg:{"name":${JSON.stringify(name)}}`)}/get`, undefined, {}, 60_000)
  if (r.status === 503) return undefined
  if (r.status === 409 && r.text.includes('"interrupted":true')) { say(`hbnote get ${name}: 409 interrupted after ${r.ms} ms (its router's budget), asked again`); return undefined }
  assert.equal(r.status, 200, `hbnote get ${name}: ${r.status} ${r.text.slice(0, 200)}`)
  const v = JSON.parse(r.text)
  return v === "" ? undefined : v
}
/** A latch's promise completed through Golem's REST API (worker-pool.mjs's `releaseFromOutside`). */
const releaseLatch = async (note) => {
  const o = JSON.parse(await until(`${note} on its latch`, LATCHED_BOUND, () => noteOf(`${note}-latch`)))
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(o.agent)}/complete`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ oplogIdx: Number(o.at), data: [] }), signal: AbortSignal.timeout(30_000) })
  assert.equal(r.status, 200, `the REST complete of ${note}'s latch: ${(await r.text()).slice(0, 300)}`)
}
const typeOf = (id) => id.slice(0, id.indexOf("("))
const countBy = (ids, types) => Object.fromEntries(types.map((t) => [t, ids.filter((i) => typeOf(i) === t).length]))
const keyer = (k) => `/keyer/${encodeURIComponent(`arg:{"run":${k}}`)}/go`
const keyerKey = Number(run) * 10 + 7
/** A pool inbox's method through the CLI, `args` its parameters (Shem's own enveloped, decision 566): its answer; a
 *  test method's (`raw`) as it is. */
const invoke = async (agent, method, args, raw = false) => {
  const r = await golem(["agent", "invoke", "-L", "--format", "json", agent, method, ...args], 120_000)
  const line = r.out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  assert.ok(r.ok && line !== undefined, `${agent} ${method}: ${(r.err || r.out).replace(/\s+/g, " ").slice(-300)}`)
  const v = JSON.parse(line).resultJson
  return raw ? v?.value?.value ?? v?.value : plainOf(answerOf(v?.value))
}
/** A claim's answer, `{ inc, i, gen }`, each undefined where the pool inbox has no free slot. */
const claimed = (fields) => {
  assert.ok(Array.isArray(fields) && fields.length === 3, `a claim answered ${JSON.stringify(fields)}`)
  return { inc: fields[0], i: fields[1], gen: fields[2] }
}
const pool = (n) => `ShemInbox("pool-3-${n}")`
const slotsOf = async (n) => JSON.parse(await invoke(pool(n), "slots", [], true))
/** A slot claimed by hand: no holder, so no sweep frees it; its reader a live agent of the main component's. */
const claim = async (n, handle, reader) => claimed(await invoke(pool(n), "claim", envelope({ handle, reader, holder: "" })))
const release = async (n, at) => {
  await invoke(pool(n), "close", envelope({ holder: "", slot: at }))
  await invoke(pool(n), "letGo", envelope({ holder: "", gone: false, slot: at }))
}
/** The slots still held in the 16 pool inboxes, each named. */
const heldSlots = async () => (await Promise.all(Array.from({ length: INBOXES }, async (_, n) => Object.entries((await slotsOf(n)).slots)
  .filter(([, s]) => s.handle !== undefined).map(([i, s]) => `${pool(n)} slot ${i}: ${s.handle} at generation ${s.gen}`)))).flat()
/** Every slot free within FREED_BOUND (the calls before freed theirs), or throws naming those still held. */
const allFree = async (what) => {
  let still = []
  for (const by = Date.now() + FREED_BOUND; ; await sleep(1_000)) {
    still = await heldSlots()
    if (still.length === 0) return
    if (Date.now() > by) throw new Error(`${what}: ${still.length} slots still held ${FREED_BOUND} ms on: ${still.slice(0, 5).join("; ")}`)
  }
}
const staleLog = async () => {
  const r = await post("/~log/inbox-stale", undefined, {}, 30_000)
  assert.equal(r.status, 200, `ShemLog inbox-stale: ${r.text.slice(0, 300)}`)
  return JSON.parse(r.text).entries
}

// (the actor's agent made first, so no call below makes it)
{
  const r = await post(keyer(keyerKey), undefined, {}, 120_000)
  assert.equal(r.status, 200, `the first keyer call: ${r.status} ${r.text.slice(0, 300)}`)
}
const reader = `ShemKeyer(${JSON.stringify(`arg:{"run":${keyerKey}}`)})`

await check(`inbox-per-call: ${2 * CALLS} calls once the pool is warm make no inbox, worker or input agent`, async () => {
  const types = ["ShemInbox", "ShemFunction", "ShemFunctionInput"]
  // (after each call: no agent of a call's own, a ShemInbox not of the pools' or a ShemFunctionInput, by count)
  const ownless = async (what) => {
    const own = (await agents()).filter((i) => (typeOf(i) === "ShemInbox" && !/^ShemInbox\("w?pool-3-\d+"\)$/.test(i)) || typeOf(i) === "ShemFunctionInput")
    assert.deepEqual(own, [], `after ${what}, ${own.length} agents of a call's own: ${JSON.stringify(own.slice(0, 5))}`)
  }
  const calls = async (n, tag) => {
    for (let k = 0; k < n; k++) {
      const t0 = Date.now()
      const a = await post(keyer(keyerKey), undefined, {}, 120_000)
      const t1 = Date.now()
      assert.equal(a.status, 200, `keyer.go ${tag} ${k}: ${a.status} ${a.text.slice(0, 300)}`)
      await ownless(`keyer.go ${tag} ${k}`)
      const t2 = Date.now()
      const item = `ipc-${tag}-${k}`
      const f = await post("/fn/price", { item }, {}, 120_000)
      const t3 = Date.now()
      assert.deepEqual([f.status, f.text], [200, String(item.length * 100)], `price ${tag} ${k}: ${f.status} ${f.text.slice(0, 300)}`)
      await ownless(`price ${tag} ${k}`)
      // (said after every pair, decision 704: the calls take about 8 min in all, near golem-server's progress deadline,
      // so only a pair that is itself stuck may trip it; the listing is most of a pair, ticket 32's (i))
      say(`${tag} pair ${k + 1} of ${n}: keyer.go ${t1 - t0} ms, listing ${t2 - t1} ms, price ${t3 - t2} ms, listing ${Date.now() - t3} ms`)
    }
  }
  // (first, before the warm: a call that makes an agent of its own fails here, by count)
  await calls(1, "first")
  // (every pooled worker made: 64 calls holding their latches at once, then released through Golem's REST API)
  const notes = Array.from({ length: WORKERS }, (_, k) => `ipw-${run}-${k}`)
  // (every latch released, on a failure too: a latch left held keeps its pooled worker, and its call's slot, for good,
  // durable through the part's restart, so every check after this one fails on a full pool. Ticket 452: one note's
  // read failed here, the 64 latches were never released, and slot-stale, slot-exhausted, slot-leak,
  // pool-workers-held and timers-pending failed on them. A release that fails is said, the first failure kept)
  const latched = notes.map((note) => post("/fn/fnlatch", { note }, {}, LATCHED_BOUND + 120_000))
  const released = new Set()
  try {
    for (const note of notes) await until(`${note} on its latch`, LATCHED_BOUND, () => noteOf(`${note}-latch`))
    for (const note of notes) { await releaseLatch(note); released.add(note) }
    for (const [k, r] of (await Promise.all(latched)).entries()) assert.equal(r.status, 200, `${notes[k]}: ${r.status} ${r.text.slice(0, 300)}`)
  } finally {
    const held = notes.filter((note) => !released.has(note))
    if (held.length > 0) {
      const left = (await Promise.all(held.map((note) => releaseLatch(note).then(() => undefined, (e) => `${note}: ${String(e?.message ?? e).split("\n")[0]}`)))).filter((x) => x !== undefined)
      say(`inbox-per-call failed with ${held.length} latches held: ${held.length - left.length} released after it${left.length > 0 ? `; not released: ${left.slice(0, 4).join("; ")}` : ""}`)
    }
  }
  await calls(WARM, "warm")
  const beforeIds = await agents()
  await calls(CALLS, "counted")
  const afterIds = await agents()
  const before = countBy(beforeIds, types), after = countBy(afterIds, types)
  say(`agents before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`)
  // (the listings' difference by name, each id counted as often as it is listed: an agent made, and one listed twice
  // on a page boundary, are each named)
  const diff = listingDiff(beforeIds.filter((i) => types.includes(typeOf(i))), afterIds.filter((i) => types.includes(typeOf(i))))
  for (const line of diff.lines) say(line)
  assert.deepEqual(after, before, `${2 * CALLS} calls made agents: ${diff.lines.join("; ")}`)
  assert.equal(after.ShemFunctionInput, 0, "an input agent exists")
})

await check(`receipt-gets: ${RECEIPT_GETS} re-attaches to receipt handles never kept answer 404 and make no agent`, async () => {
  const before = await agents()
  for (let k = 0; k < RECEIPT_GETS; k++) {
    const r = await post(`${keyer(keyerKey)}/receipts/${encodeURIComponent(`rc-${randomUUID()}`)}`, undefined, {}, 60_000)
    assert.equal(r.status, 404, `get ${k}: ${r.status} ${r.text.slice(0, 300)}`)
    assert.equal(JSON.parse(r.text).error?._tag, "ReceiptNotFound", `get ${k}: ${r.text.slice(0, 300)}`)
  }
  const after = await agents()
  const made = after.filter((a) => !before.includes(a))
  say(`agents before ${before.length}, after ${after.length}`)
  assert.deepEqual(made, [], `${made.length} agents made`)
})

await check("slot-stale: a late word to a slot's earlier call, or to another incarnation, is refused and named in ShemLog inbox-stale", async () => {
  // (every slot free first, so that each claim below takes the lowest, the same slot)
  await allFree("before the claims")
  const handle = `stale-${run}`
  const first = await claim(0, handle, reader)
  assert.ok(first.inc !== undefined && first.i !== undefined, `the claim: ${JSON.stringify(first)}`)
  const at1 = { inc: first.inc, i: first.i, gen: first.gen, handle }
  await release(0, at1)
  const second = await claim(0, handle, reader)
  const at2 = { inc: second.inc, i: second.i, gen: second.gen, handle }
  say(`claimed slot ${at1.i} at generation ${at1.gen}, freed, claimed again: slot ${at2.i} at generation ${at2.gen}`)
  assert.equal(at2.i, at1.i, "the second claim took another slot")
  assert.equal(at2.gen, at1.gen + 1, "freeing did not raise the slot's generation")
  await invoke(pool(0), "push", envelope({ value: "late", i: 0, holder: "", slot: at1 }))
  const otherInc = `x${first.inc}`
  await invoke(pool(0), "push", envelope({ value: "elsewhere", i: 0, holder: "", slot: { ...at2, inc: otherInc } }))
  const got = await invoke(pool(0), "read", envelope({ from: 0, slot: at2 }))
  assert.deepEqual(got, [], `the slot's call was given ${JSON.stringify(got)}`)
  const mine = (await staleLog()).filter((e) => e.text.includes(`for ${handle} `))
  say(`ShemLog inbox-stale: ${JSON.stringify(mine.map((e) => e.text)).slice(0, 800)}`)
  const agent = pool(0)
  const gen = mine.find((e) => e.text.includes(`at incarnation ${at1.inc} generation ${at1.gen};`))
  assert.ok(gen !== undefined, "no entry for the late push")
  assert.ok(gen.agent.includes(agent), `named by ${gen.agent}`)
  assert.match(gen.text, new RegExp(`^push to slot ${at1.i} of [^ ]*pool-3-0[^ ]* for ${handle} at incarnation ${at1.inc} generation ${at1.gen}; the slot: incarnation ${at1.inc}, held by ${handle} at generation ${at2.gen}; reason: generation: refused, not delivered$`))
  const inc = mine.find((e) => e.text.includes(`at incarnation ${otherInc} `))
  assert.ok(inc !== undefined, "no entry for the other incarnation's push")
  assert.match(inc.text, new RegExp(`the slot: incarnation ${at1.inc}, held by ${handle} at generation ${at2.gen}; reason: incarnation: refused, not delivered$`))
  await release(0, at2)
})

await check(`slot-exhausted: with all ${INBOXES * SLOTS} slots held, a call ends 503 Exhausted after its bound, and runs once one is freed`, async () => {
  // (every slot free first: one a call before still held would be freed under the claims, and the call would get it)
  await allFree("before the claims")
  const held = []
  await Promise.all(Array.from({ length: CLAIMING }, async (_, n) => {
    for (let k = 0; k < SLOTS; k++) {
      const handle = `fill-${run}-${n}-${k}`
      const at = await claim(n, handle, reader)
      assert.ok(at.inc !== undefined, `${pool(n)} refused claim ${k}: ${JSON.stringify(at)}`)
      held.push({ n, at: { inc: at.inc, i: at.i, gen: at.gen, handle } })
    }
    assert.equal((await claim(n, `over-${run}-${n}`, reader)).inc, undefined, `${pool(n)} has more than ${SLOTS} slots`)
  }))
  say(`${held.length} slots claimed by hand`)
  const inboxesBefore = countBy(await agents(), ["ShemInbox"]).ShemInbox
  try {
    const r = await post(keyer(keyerKey), undefined, {}, EXHAUSTED_MAX + 30_000)
    say(`with every slot held: ${r.status} in ${r.ms} ms, Retry-After ${r.headers.get("retry-after")}: ${r.text.slice(0, 300)}`)
    assert.equal(r.status, 503, `with every slot held, the call was not refused 503: ${r.status} ${r.text.slice(0, 300)}`)
    const u = JSON.parse(r.text).unavailable
    assert.deepEqual(u.reason, { _tag: "Exhausted", resource: "inbox", limit: INBOXES * SLOTS })
    assert.equal(u.ran, false)
    assert.equal(r.headers.get("retry-after"), "1")
    assert.ok(r.ms >= EXHAUSTED_MIN && r.ms <= EXHAUSTED_MAX, `ended ${r.ms} ms after its start, not within [${EXHAUSTED_MIN}, ${EXHAUSTED_MAX}] ms`)
    assert.equal(countBy(await agents(), ["ShemInbox"]).ShemInbox, inboxesBefore, "an inbox agent was made for the call")
    const one = held.pop()
    await release(one.n, one.at)
    const ok = await post(keyer(keyerKey), undefined, {}, 120_000)
    say(`one slot freed: ${ok.status} in ${ok.ms} ms`)
    assert.equal(ok.status, 200, `${ok.status} ${ok.text.slice(0, 300)}`)
  } finally {
    await Promise.all(Array.from({ length: CLAIMING }, async (_, n) => { for (const h of held.filter((x) => x.n === n)) await release(n, h.at) }))
  }
})

await check(`slot-leak: every slot is free within ${FREED_BOUND} ms of the last call`, async () => {
  await allFree("after the last call")
})

await check("pool-inbox-restart: through a server restart, a pool inbox keeps its incarnation and its slots' generations", async () => {
  const restart = process.env.SHEM_GOLEM_RESTART
  assert.ok(restart, "no SHEM_GOLEM_RESTART: run it under scripts/golem-server.mjs --restartable")
  const handle = `restart-${run}`
  const first = await claim(1, handle, reader)
  await release(1, { inc: first.inc, i: first.i, gen: first.gen, handle })
  const held = await claim(1, handle, reader)
  const at = { inc: held.inc, i: held.i, gen: held.gen, handle }
  assert.ok(at.gen > 0, `the second claim's generation: ${at.gen}`)
  say(`${pool(1)}, incarnation ${at.inc}: slot ${at.i} held at generation ${at.gen} through the restart`)
  await restartServer(RESTART_BOUND)
  // (the restart's readiness probe made agents of its own, DeployProbe ones, scripts/golem-server.mjs's serverReady:
  // this check's counts must count none of them)
  const probes = probeIds(), listed = await agents(), counted = ["ShemInbox", "ShemFunction", "ShemFunctionInput"]
  assert.deepEqual(listed.filter((id) => probes.includes(id) && counted.includes(typeOf(id))), [], `a probe's agent among the counted types: ${probes.join(", ")}`)
  say(`the restart's probe made ${probes.length} agent(s), ${probes.filter((id) => listed.includes(id)).length} listed, none of a counted type`)
  const after = await slotsOf(1)
  assert.equal(after.incarnation, at.inc, "the pool inbox's incarnation changed through the restart")
  assert.deepEqual(after.slots[String(at.i)], { gen: at.gen, handle }, `slot ${at.i} after the restart`)
  await invoke(pool(1), "push", envelope({ value: "before", i: 0, holder: "", slot: { ...at, gen: at.gen - 1 } }))
  const named = (await staleLog()).find((e) => e.text.includes(`for ${handle} at incarnation ${at.inc} generation ${at.gen - 1};`))
  assert.ok(named !== undefined && named.text.includes("reason: generation"), `the earlier generation's word not refused by name: ${named?.text}`)
  await release(1, at)
  assert.deepEqual((await slotsOf(1)).slots[String(at.i)], { gen: at.gen + 1 }, "the release did not free the slot at the next generation")
})

process.exit(failed ? 1 : 0)
