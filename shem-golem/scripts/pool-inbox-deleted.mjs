// A pool inbox deleted by hand (decision 592), test.sh's pool-deleted part, on a server of its own: it deletes a pool
// inbox shared by calls, so nothing else may run beside it.
// - pool-inbox-deleted: every slot of the main component's other 15 pool inboxes claimed by hand (no holder, so no
//   sweep frees them), three calls of `fnlatch` through the router all hold slots of `ShemInbox("pool-3-<N>")`, each
//   on its latch; that pool inbox is deleted by hand (REST DELETE). Each of the three requests ends within
//   DELETED_BOUND of the deletion `Unavailable` `Unconfirmed`, `ran: true`, its detail naming the inbox and the deleted
//   incarnation (decision 613), as a call whose worker is deleted mid-run ends: never 200, never the router's 500
//   "the router failed", never interrupted (t19 met both). Or, for a call whose poll and re-ask both met the inbox
//   mid-deletion (Golem shows no deleting state, G72; decision 709), its detail names the poll's failure and Golem's
//   cause instead: no other detail passes, and how many took each form is said. As many calls as named the deletion
//   are named in ShemLog `inbox-stale` with the reason `incarnation` and the deleted inbox's incarnation (its
//   router's poll, or its writer's word, to the inbox Golem made again); the inbox
//   made again has another incarnation; and a new call, which can only claim a slot there, answers 200 and frees its
//   slot. Mutants `incarnation-unchecked` (a word's incarnation is not compared: the refusals say `generation`, and
//   the calls end interrupted), `deleted-pool-call-hangs` (a router's stale poll does not end its call: the requests
//   do not end) and `deleted-inbox-interrupted` (the calls end interrupted). On a failure, the router's ShemLog
//   (`router`, which keeps each 500's cause) is printed.
// Bounds: measured on a server running this alone, said at each constant.
//   node scripts/pool-inbox-deleted.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure. Every request and process is bounded.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { need } from "./env.mjs"
import { envelope, answerOf, plainOf } from "./envelope.mjs"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
/** The main component's inbox pool (its default): 16 pool inboxes of 64 slots; the one deleted. */
const INBOXES = 16, SLOTS = 64, N = 5
/** From the deletion to each request's end: the router polls its slot every `POLL_MAX` (250 ms), and its first poll
 *  after the deletion has Golem make the inbox again; provisional, 15 s, until measured on a server running this
 *  alone. */
const DELETED_BOUND = 15_000
/** A latch's worker starting (worker-pool.mjs's LATCHED_BOUND), and a slot freed after its call (inbox-pool.mjs's
 *  FREED_BOUND). */
const LATCHED_BOUND = 180_000, FREED_BOUND = 60_000

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) {
    failed = true
    console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").slice(0, 6).join(" ")}`)
    // (the router's own failures, each 500's cause, kept in its ShemLog, which outlives the router: for the finding)
    const r = await post("/~log/router", undefined, {}, 30_000)
    say(`ShemLog router: ${r.status} ${r.text.slice(0, 20_000)}`)
  }
}
const say = (s) => console.log(`# pool-inbox-deleted: ${s}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms, f) => {
  for (const by = Date.now() + ms; ; await sleep(250)) {
    const v = await f()
    if (v !== undefined && v !== false) return v
    if (Date.now() > by) throw new Error(`${what}: not within ${ms} ms`)
  }
}
const golem = (args, ms = 60_000) => new Promise((done) => execFile("golem", args, { encoding: "utf8", timeout: ms, maxBuffer: 256 * 1024 * 1024 }, (e, out, err) => done({ ok: !e, out: out ?? "", err: `${err ?? ""}${e?.message ?? ""}` })))
const component = await (async () => { const r = await golem(["component", "get", "-L", "shemgolem:effect-main", "--format", "json"]); return JSON.parse(r.out.slice(r.out.indexOf("{"))).componentId })()
const post = async (path, body, headers = {}, ms = 120_000) => {
  const t = Date.now()
  try {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(ms) })
    return { status: r.status, text: await r.text(), at: Date.now(), ms: Date.now() - t }
  } catch (e) { return { status: 0, text: String(e), at: Date.now(), ms: Date.now() - t } }
}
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
const noteOf = async (name) => {
  const r = await post(`/hbnote/${encodeURIComponent(`arg:{"name":${JSON.stringify(name)}}`)}/get`, undefined, {}, 60_000)
  if (r.status === 503) return undefined
  assert.equal(r.status, 200, `hbnote get ${name}: ${r.status} ${r.text.slice(0, 200)}`)
  const v = JSON.parse(r.text)
  return v === "" ? undefined : v
}
/** A latch's promise completed through Golem's REST API (worker-pool.mjs's `releaseFromOutside`). */
const releaseLatch = async (note) => {
  const o = JSON.parse(await noteOf(`${note}-latch`))
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(o.agent)}/complete`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ oplogIdx: Number(o.at), data: [] }), signal: AbortSignal.timeout(30_000) })
  assert.equal(r.status, 200, `the REST complete of ${note}'s latch: ${(await r.text()).slice(0, 300)}`)
}
const keyer = `/keyer/${encodeURIComponent(`arg:{"run":${Number(run) * 10 + 3}}`)}/go`

await check(`pool-inbox-deleted: three calls in ${pool(N)}, deleted by hand, each end named within ${DELETED_BOUND} ms, and the inbox made again serves`, async () => {
  const warm = await post(keyer)
  assert.equal(warm.status, 200, `the first keyer call: ${warm.status} ${warm.text.slice(0, 300)}`)
  // (every slot free first: one the warm call still held would be freed under the claims, a free slot elsewhere)
  for (const by = Date.now() + FREED_BOUND; ; await sleep(1_000)) {
    const still = (await Promise.all(Array.from({ length: INBOXES }, async (_, n) => Object.values((await slotsOf(n)).slots).filter((x) => x.handle !== undefined)))).flat()
    if (still.length === 0) break
    assert.ok(Date.now() <= by, `${still.length} slots still held ${FREED_BOUND} ms after the warm call: ${JSON.stringify(still).slice(0, 300)}`)
  }
  const held = []
  const notes = [0, 1, 2].map((k) => `pid-${run}-${k}`)
  const calls = []
  try {
    await Promise.all(Array.from({ length: INBOXES }, async (_, n) => {
      if (n === N) return
      for (let k = 0; k < SLOTS; k++) {
        const handle = `pid-fill-${run}-${n}-${k}`
        const at = claimed(await invoke(pool(n), "claim", envelope({ handle, reader: "", holder: "" })))
        assert.ok(at.inc !== undefined, `${pool(n)} refused claim ${k}: ${JSON.stringify(at)}`)
        held.push({ n, at: { inc: at.inc, i: at.i, gen: at.gen, handle } })
      }
    }))
    say(`${held.length} slots of the other pool inboxes claimed by hand`)
    for (const note of notes) calls.push(post("/fn/fnlatch", { note }, {}, LATCHED_BOUND + DELETED_BOUND + 120_000))
    for (const note of notes) await until(`${note} on its latch`, LATCHED_BOUND, () => noteOf(`${note}-latch`))
    // (the latch notes' reads went through the router too, so their slots are freed after them: then only the three)
    let before, handles = []
    await until(`${pool(N)} holding the three calls alone`, FREED_BOUND, async () => {
      before = await slotsOf(N)
      handles = Object.values(before.slots).map((s) => s.handle).filter((h) => h !== undefined)
      return handles.length === 3
    }).catch((e) => { throw new Error(`${e.message}: it holds ${JSON.stringify(handles)}`) })
    say(`${pool(N)}, incarnation ${before.incarnation}, holds ${JSON.stringify(handles)}`)
    const del = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(pool(N))}`, { method: "DELETE", headers: auth, signal: AbortSignal.timeout(30_000) })
    const t0 = Date.now()
    assert.ok(del.status >= 200 && del.status < 300, `the REST DELETE of ${pool(N)}: ${del.status} ${await del.text()}`)
    const ended = await Promise.all(calls.map((c) => Promise.race([c, sleep(DELETED_BOUND + 60_000).then(() => undefined)])))
    for (const [k, e] of ended.entries()) {
      assert.ok(e !== undefined, `${notes[k]}'s request did not end within ${DELETED_BOUND + 60_000} ms of the deletion`)
      say(`${notes[k]}: ${e.status} ${e.at - t0} ms after the deletion: ${e.text.slice(0, 200)}`)
    }
    // (each `Unconfirmed`, its inbox named, decision 613: a 500 of the router's own, or interrupted, fails by name. Its
    // detail one of exactly two forms, decision 709: the deletion named with its incarnation, or, for a poll that met
    // the inbox mid-deletion both times (Golem shows no deleting state, G72), the poll's failure with Golem's cause;
    // which one is said, so how often the window is hit is seen)
    const deleted = `its inbox, Shem's ${pool(N)} incarnation ${before.incarnation}, was deleted`
    const pollFailed = `a poll of its inbox, Shem's ${pool(N)}, failed: `
    const forms = { named: 0, "poll-failed": 0 }
    for (const [k, e] of ended.entries()) {
      assert.notEqual(e.status, 0, `${notes[k]}: ${e.text.slice(0, 200)}`)
      assert.ok(!e.text.includes('"the router failed"'), `${notes[k]} ended the router's 500, ${e.status} ${e.text.slice(0, 200)}`)
      assert.ok(!e.text.includes('"interrupted":true'), `${notes[k]} ended interrupted, ${e.status} ${e.text.slice(0, 200)}`)
      let body
      try { body = JSON.parse(e.text) } catch { body = undefined }
      const u = body?.unavailable
      assert.deepEqual([u?.kind, u?.name, u?.reason?._tag, u?.ran], ["function", "fnlatch", "Unconfirmed", true], `${notes[k]} did not end Unconfirmed: ${e.status} ${e.text.slice(0, 300)}`)
      const detail = String(u?.reason?.detail ?? "")
      const form = detail === deleted ? "named" : detail.startsWith(pollFailed) && detail.length > pollFailed.length ? "poll-failed" : undefined
      assert.ok(form !== undefined, `${notes[k]}'s Unconfirmed is neither form, its inbox's deletion named (${JSON.stringify(deleted)}) nor its poll's failure (${JSON.stringify(pollFailed)}<Golem's cause>): ${JSON.stringify(detail).slice(0, 300)}`)
      forms[form]++
      assert.ok(e.at - t0 <= DELETED_BOUND, `${notes[k]} ended ${e.at - t0} ms after the deletion, over ${DELETED_BOUND} ms`)
    }
    say(`forms: ${forms.named} named the deletion, ${forms["poll-failed"]} named the poll's failure (the deleting window, G72)`)
    // (each call that named the deletion named: a word of its, to the inbox made again, refused for its incarnation. A
    // call whose poll and re-ask both met the deleting inbox cannot have reached the inbox made again, so "at least as
    // many as named the deletion" is the exact claim)
    let entries = []
    await until(`${forms.named} or more calls named in ShemLog inbox-stale for its incarnation`, DELETED_BOUND, async () => {
      const r = await post("/~log/inbox-stale", undefined, {}, 30_000)
      assert.equal(r.status, 200, `ShemLog inbox-stale: ${r.text.slice(0, 300)}`)
      entries = JSON.parse(r.text).entries.filter((e) => handles.some((h) => e.text.includes(`for ${h} `)))
      return handles.filter((h) => entries.some((e) => e.text.includes(`for ${h} at incarnation ${before.incarnation} `) && e.text.includes("reason: incarnation"))).length >= forms.named
    }).catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(entries.map((x) => x.text)).slice(0, 900)}`) })
    say(`named: ${JSON.stringify(entries.map((x) => x.text)).slice(0, 900)}`)
    const after = await slotsOf(N)
    assert.notEqual(after.incarnation, before.incarnation, "the inbox made again has the deleted one's incarnation")
    const next = await post(keyer)
    say(`a new call into ${pool(N)}, incarnation ${after.incarnation}: ${next.status} in ${next.ms} ms`)
    assert.equal(next.status, 200, `${next.status} ${next.text.slice(0, 300)}`)
    await until(`the new call's slot of ${pool(N)} freed`, FREED_BOUND, async () => {
      const s = (await slotsOf(N)).slots
      return Object.values(s).every((x) => x.handle === undefined) && Object.values(s).some((x) => x.gen > 0) ? true : undefined
    })
  } finally {
    await Promise.all(notes.map((n) => releaseLatch(n).catch((e) => say(`${n}'s latch: ${e.message}`))))
    await Promise.all(Array.from({ length: INBOXES }, async (_, n) => {
      for (const h of held.filter((x) => x.n === n)) {
        await invoke(pool(n), "close", envelope({ holder: "", slot: h.at }))
        await invoke(pool(n), "letGo", envelope({ holder: "", gone: false, slot: h.at }))
      }
    }))
    await Promise.all(calls)
  }
})

process.exit(failed ? 1 : 0)
