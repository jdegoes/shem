// Ticket 71 on Golem: a timed trigger (`Trigger-At` on `POST /<actor>/<key>/<method>` or `POST /fn/<name>` through
// the ShemHttp router, or `triggerAt` inside an agent) is kept where it runs (decision 504): an actor method's among
// the actor's own timers, by an id (`t-` and a fresh key), cancelled by the actor's `cancelTimer`; a function's in a
// timer agent (`ShemFunction("timers-<i>")`, by the id's hash, decision 599), armed with the call, its `run`
// scheduled by Golem at the call's time, cancelled by its `cancelTimed`, which removes the entry unless `run` has, and
// `run` removes it first, then claims a pooled worker for the call (Golem runs one agent's invocations one at a time:
// exactly one of them wins; Golem cannot cancel a scheduled invocation later, G55). The 202 carries the timer's reference as its body and its id in `Shem-Timer`;
// `POST .../timers/<id>/cancel` and `POST /fn/<name>/timers/<id>/cancel` drop it.
// - golem-timers-actor, golem-timers-fn: a pending timer (an actor method's, a function's) cancelled answers
//   `{"cancelled":true}`, a second cancel `{"cancelled":false}`, and the call never runs, well past its time.
// - golem-timers-fired: a timer that fired answers `{"cancelled":false}`, and its call's effect stands (it ran once).
// - golem-timers-in-agent-actor, golem-timers-in-agent-fn: the same for a timer made by `triggerAt` in a function's
//   worker (`intimer`, src/app.ts), its reference cancelled through the router: `true`, then `false`, never run;
//   golem-timers-in-agent-fired: one that fired answers `false`, and ran once.
// - golem-timers-listed: a pending router-made timer is listed: an actor method's by `GET /?calls` scoped to its
//   actor and key (a wider listing leaves it out and says so, `actorTimers`, decision 562) and by the actor's
//   `GET /<actor>/<key>` (`timers`, with its id); a function's by the unscoped listing; neither once cancelled.
// - golem-timers-refusals: an id never made answers `{"cancelled":false}` and arms nothing under it (the timed listing, with an armed-and-left control); a timer's id
//   under another target cancels nothing (that timer is still cancelled by its own); 405, 404 (no such actor, method or
//   function: a method's with `unavailable`, `ran: false`) and 400 (a key the constructor refuses, a path not
//   URI-encoded), as Http.handler answers them.
// - golem-timers-race: timers cancelled about when they fire (generated offsets, `SHEM_PROPERTY_SEED`,
//   `SHEM_PROPERTY_RUNS`): for each, exactly one holds, `cancelled: true` and its call never runs, or `false` and it
//   runs once.
// - golem-timers-cli-url: `shem trigger fn/stamp ... --at <time> --url` prints the reference; `shem timers cancel
//   <ref> --yes --url` prints `{"cancelled":true}` (exit 0), and again `{"cancelled":false}` (exit 0).
// (One known agent at a time: no agent is listed or found.) What a call did is read from `TriggerLog(<tag>)`, as
// scripts/http-trigger-at.mjs reads it (`stamp` and `marker.mark` report there).
// Run by test.sh: node scripts/timers.mjs <run> <component id>. Prints `ok - <name>` or `not ok - <name>: ...`; exits
// non-zero on a failure. SHEM_GOLEM_HTTP and SHEM_GOLEM_API_URL (required: scripts/env.mjs). Every request and
// process bounded (scripts/inspection-checks.mjs).
//
// No step races the clock (ticket 143). A request is aborted past `REQUEST_MS`, and the `shem` processes here are
// killed past it too, failing the check by name; so k steps in a row end within k × REQUEST_MS or fail.
// - A timer cancelled and then waited past is due `CANCEL_LEAD` ahead: it is made (one request), then cancelled (one
//   more), so 2 × REQUEST_MS.
// - A timer listed or cancelled but never waited past is due `PENDING_MS` (an hour) ahead: no check makes 40 steps in
//   a row (golem-timers-listed, the longest, makes 10).
// - A firing is waited for until `FIRE_MS` past its time: Golem's scheduler looks every 2 s, twice on this path (the
//   timer's fire, then its call), and the call is one request's work, so 2 × 2 s + REQUEST_MS.
// (The race's timers are cancelled about their time on purpose: either answer is checked.)
import assert from "node:assert/strict"
import { base, check, checks, command, get, REQUEST_MS, request, runShem, sleep } from "./inspection-checks.mjs"

const CANCEL_LEAD = 2 * REQUEST_MS
const PENDING_MS = 3_600_000
const FIRE_MS = 2 * 2000 + REQUEST_MS

const run = Number(process.argv[2] ?? Date.now())
const component = process.argv[3] ?? "none"
/** What `stamp`'s runs (and `marker.mark`'s, through it) reported to `TriggerLog(<tag>)`. */
const log = async (tag) => {
  const { status, stdout: out, stderr } = await command("golem", ["agent", "invoke", "-L", "--format", "json", `TriggerLog("${tag}")`, "list"], { timeout: 60_000 })
  const line = out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`no result (golem exit ${status}) in: ${out.slice(0, 300)} ${stderr.slice(-300)}`)
  return JSON.parse(JSON.parse(line).resultJson.value.value)
}
const until = async (what, ms, f) => {
  const deadline = Date.now() + ms
  while (!(await f())) { if (Date.now() > deadline) throw new Error(`${what}, after ${ms} ms`); await sleep(500) }
}
const post = async (path, body, headers = {}) => {
  const r = await request(path, { method: "POST", headers, ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text(), headers: r.headers }
}
const marker = `/marker/${encodeURIComponent("arg:")}/mark`
const argument = (tag) => JSON.stringify({ run: tag, n: 1 })
/** A call at `due` through the router (`/fn/stamp` or `marker.mark`), checked as kept: its reference. */
const timed = async (route, tag, due, key) => {
  const r = await post(route === "fn" ? "/fn/stamp" : marker, argument(tag), { prefer: "respond-async", "trigger-at": new Date(due).toISOString(), ...(key ? { "idempotency-key": key } : {}) })
  assert.equal(r.status, 202, r.text)
  const ref = JSON.parse(r.text)
  assert.ok(typeof ref.timer === "string" && /^t-./.test(ref.timer), `no timer id: ${r.text}`)
  assert.deepEqual([r.headers.get("shem-timer"), r.headers.get("preference-applied"), r.headers.get("trigger-at")], [ref.timer, "respond-async", new Date(due).toISOString()])
  if (route === "fn") assert.deepEqual(ref, { function: "stamp", timer: ref.timer })
  else assert.deepEqual([ref.actor?.actor, typeof ref.actor?.key, ref.method], ["marker", "string", "mark"], r.text)
  return ref
}
const cancelPath = (ref) => "function" in ref ? `/fn/${encodeURIComponent(ref.function)}/timers/${encodeURIComponent(ref.timer)}/cancel`
  : `/${encodeURIComponent(ref.actor.actor)}/${encodeURIComponent(ref.actor.key)}/${encodeURIComponent(ref.method)}/timers/${encodeURIComponent(ref.timer)}/cancel`
const cancel = async (ref) => {
  const r = await post(cancelPath(ref))
  assert.equal(r.status, 200, r.text)
  return JSON.parse(r.text)
}
const yes = { cancelled: true }, no = { cancelled: false }
/** Not run by `due` + FIRE_MS, the bound a call left alone is given to run (`until` below). */
const neverRan = async (tag, due) => {
  while (Date.now() < due + FIRE_MS) { assert.deepEqual(await log(tag), [], `a cancelled timer's call ran`); await sleep(2000) }
}

// (the checks run side by side: each its own tags and timers)
checks(async () => {
const pending = []
for (const route of ["actor", "fn"]) {
  pending.push(check(`golem-timers-${route}`, async () => {
    const tag = `${run}-t71-${route}`, due = Date.now() + CANCEL_LEAD
    const ref = await timed(route, tag, due, `t71-${route}-${run}`)
    assert.deepEqual(await cancel(ref), yes)
    assert.ok(Date.now() < due, "the cancel ended before the time")
    assert.deepEqual(await cancel(ref), no, "a second cancel")
    await neverRan(tag, due)
    assert.deepEqual(await cancel(ref), no, "a cancel after its time")
  }))
}

/** A timed call made by `triggerAt` inside a function's worker (`intimer`): its reference, as the agent answered it. */
const inAgent = async (to, tag, delay) => {
  const r = await post("/fn/intimer", JSON.stringify({ run: tag, n: 1, delay, to }))
  assert.equal(r.status, 200, r.text)
  const ref = JSON.parse(JSON.parse(r.text))
  assert.ok(typeof ref.timer === "string" && /^t-./.test(ref.timer), `no timer id: ${r.text}`)
  return ref
}
for (const to of ["actor", "fn"]) {
  pending.push(check(`golem-timers-in-agent-${to}`, async () => {
    const tag = `${run}-t71-in-${to}`, made = Date.now()
    const ref = await inAgent(to, tag, CANCEL_LEAD)
    assert.deepEqual(await cancel(ref), yes)
    assert.ok(Date.now() < made + CANCEL_LEAD, "the cancel ended before the time")
    assert.deepEqual(await cancel(ref), no, "a second cancel")
    await neverRan(tag, made + CANCEL_LEAD)
  }))
}
pending.push(check("golem-timers-in-agent-fired", async () => {
  const tag = `${run}-t71-in-fired`, made = Date.now()
  const ref = await inAgent("fn", tag, 2000)
  await until("it did not run", made + 2000 + FIRE_MS - Date.now(), async () => (await log(tag)).length > 0)
  assert.deepEqual(await cancel(ref), no)
  await sleep(3000)
  assert.equal((await log(tag)).length, 1, "its call ran once, and stands")
}))

pending.push(check("golem-timers-listed", async () => {
  const tag = `${run}-t71-listed`, due = Date.now() + PENDING_MS
  const a = await timed("actor", tag, due), f = await timed("fn", tag, due)
  const page = async (query) => { const r = await get(`/?calls&kind=timed&limit=1000${query}`); assert.equal(r.status, 200, await r.clone().text()); return r.json() }
  const one = await page(`&actor=marker&key=${encodeURIComponent(a.actor.key)}`)
  assert.ok(one.calls.some((c) => c.timer?.timer === a.timer && c.status === "pending"), `the actor's timer listed in its scope: ${JSON.stringify(one).slice(0, 400)}`)
  const wide = await page("")
  assert.ok(!wide.calls.some((c) => c.timer?.timer === a.timer), "an actor's timer left out of a wider listing")
  assert.equal(typeof wide.actorTimers, "string", "a wider listing says it leaves actors' timers out")
  assert.ok(wide.calls.some((c) => c.timer?.timer === f.timer && c.status === "pending"), "the function's timer listed")
  // (an agent that holds only timers holds no actor yet, and inspection answers 404 for it, as for any actor never
  // started: the marker is started first, by a call of its own, logged under another tag)
  assert.equal((await post(marker, argument(`${tag}-warm`))).status, 200, "the marker's warm-up call")
  const inspected = await get(`/marker/${encodeURIComponent(a.actor.key)}`)
  const doc = await inspected.json()
  assert.ok(inspected.status === 200 && (doc.timers ?? []).some((t) => t.timer === a.timer && t.method === "mark"), `the actor's inspection shows its timer: ${inspected.status} ${JSON.stringify(doc).slice(0, 400)}`)
  assert.deepEqual([await cancel(a), await cancel(f)], [yes, yes])
  assert.ok(!(await page(`&actor=marker&key=${encodeURIComponent(a.actor.key)}`)).calls.some((c) => c.timer?.timer === a.timer), "not listed once cancelled")
  assert.ok(!(await page("")).calls.some((c) => c.timer?.timer === f.timer), "not listed once cancelled")
}))

pending.push(check("golem-timers-fired", async () => {
  const tag = `${run}-t71-fired`, due = Date.now() + 3000
  const ref = await timed("actor", tag, due)
  await until("it did not run", due + FIRE_MS - Date.now(), async () => (await log(tag)).length > 0)
  assert.deepEqual(await cancel(ref), no)
  await sleep(3000)
  assert.equal((await log(tag)).length, 1, "its call ran once, and stands")
}))

pending.push(check("golem-timers-refusals", async () => {
  const never = `t-never-${run}`
  assert.deepEqual(await cancel({ actor: { actor: "marker", key: "arg:" }, method: "mark", timer: never }), no, "an id never made, an actor method's")
  assert.deepEqual(await cancel({ function: "stamp", timer: `${never}-fn` }), no, "an id never made, a function's")
  // (nothing armed under an unknown id: a function's timers are kept in the timer agents, `timers-<i>`, never deleted,
  // decision 599, so no agent of the id's own is made or left to look for; the timed listing, by id, is the proof.
  // Its control: a timer armed and left must be seen by the same look, or the look proves nothing, and is said so)
  const armed = async (id, query = "") => { const r = await get(`/?calls&kind=timed&limit=1000${query}`); assert.equal(r.status, 200, await r.clone().text()); return (await r.json()).calls.filter((c) => c.timer?.timer === id) }
  const leftTag = `${run}-t71-left`, left = await timed("fn", leftTag, Date.now() + PENDING_MS)
  assert.ok((await armed(left.timer)).length === 1, `the control: a function timer armed and left (${left.timer}) not seen by the look for one armed`)
  assert.deepEqual(await cancel(left), yes, "the control's timer cancelled")
  assert.deepEqual(await armed(`${never}-fn`), [], `a function timer armed under the unknown id ${never}-fn`)
  assert.deepEqual(await armed(never, `&actor=marker&key=${encodeURIComponent("arg:")}`), [], `an actor timer armed under the unknown id ${never}`)
  // (a timer's id under another target cancels nothing: the timer is still its own target's to cancel. That a timer
  // cancelled never runs is golem-timers-fn's: this one is never waited past)
  const tag = `${run}-t71-other`, due = Date.now() + PENDING_MS
  const ref = await timed("fn", tag, due)
  assert.deepEqual(await cancel({ actor: { actor: "marker", key: "arg:" }, method: "mark", timer: ref.timer }), no, "another target's")
  assert.deepEqual(await cancel(ref), yes, "its own target's, after")
  assert.equal((await request(cancelPath(ref))).status, 405)
  assert.equal((await post(`/markerz/${encodeURIComponent("arg:")}/mark/timers/${never}/cancel`)).status, 404, "no such actor")
  const nm = await post(`/marker/${encodeURIComponent("arg:")}/mrk/timers/${never}/cancel`)
  assert.equal(nm.status, 404, "no such method")
  assert.deepEqual([JSON.parse(nm.text).unavailable?.reason?._tag, JSON.parse(nm.text).unavailable?.ran], ["NoSuchMethod", false], nm.text)
  assert.equal((await post(`/fn/nosuch${run}/timers/${never}/cancel`)).status, 404, "no such function")
  assert.equal((await post(`/hrcounter/${encodeURIComponent('arg:{"start":"x"}')}/next/timers/${never}/cancel`)).status, 400, "a key the constructor refuses")
  assert.equal((await post(`/marker/${encodeURIComponent("arg:")}/mark/timers/%E0%A4%A/cancel`)).status, 400, "a path not URI-encoded")
}))

// (generated: SHEM_PROPERTY_SEED, SHEM_PROPERTY_RUNS timers, each cancelled at an offset from its time)
pending.push(check("golem-timers-race", async () => {
  const seed = process.env.SHEM_PROPERTY_SEED ?? "shem"
  let a = [...`${seed}:golem-timers-race`].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261)
  const r = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const n = (() => { const k = Number(process.env.SHEM_PROPERTY_RUNS); return Number.isFinite(k) && k > 0 ? Math.floor(k) : 8 })()
  const due = Date.now() + 8000
  const cases = await Promise.all(Array.from({ length: n }, async (_, i) => {
    const tag = `${run}-t71-race-${i}`, offset = Math.round(r() * 6000) - 1500
    const ref = await timed(i % 2 === 0 ? "actor" : "fn", tag, due)
    await sleep(Math.max(0, due + offset - Date.now()))
    return { tag, offset, answer: await cancel(ref) }
  }))
  await sleep(Math.max(0, due + FIRE_MS - Date.now()))
  const wrong = (await Promise.all(cases.map(async (c) => ({ ...c, ran: (await log(c.tag)).length })))).filter((c) => c.answer.cancelled ? c.ran !== 0 : c.ran !== 1)
  assert.deepEqual(wrong, [], `cancelled and ran, or not cancelled and not run once (seed ${seed})`)
  console.log(`# golem-timers-race: ${cases.filter((c) => c.answer.cancelled).length} of ${n} cancelled (seed ${seed})`)
}))

pending.push(check("golem-timers-cli-url", async () => {
  const tag = `${run}-t71-cli`, due = new Date(Date.now() + CANCEL_LEAD).toISOString()
  const t = await runShem(["trigger", "fn/stamp", `run=${tag}`, "n:=1", "--at", due, "--url", base], { timeout: REQUEST_MS })
  assert.equal(t.status, 0, t.stderr)
  const ref = JSON.parse(t.stdout)
  assert.deepEqual(ref, { function: "stamp", timer: ref.timer })
  const c = await runShem(["timers", "cancel", t.stdout.trim(), "--yes", "--url", base], { timeout: REQUEST_MS })
  assert.deepEqual([c.status, c.stdout.trim()], [0, JSON.stringify(yes)], c.stderr)
  assert.ok(Date.now() < Date.parse(due), "the cancel ended before the time")
  const again = await runShem(["timers", "cancel", t.stdout.trim(), "--yes", "--url", base])
  assert.deepEqual([again.status, again.stdout.trim()], [0, JSON.stringify(no)], again.stderr)
  await neverRan(tag, Date.parse(due))
}))
await Promise.all(pending)
})
