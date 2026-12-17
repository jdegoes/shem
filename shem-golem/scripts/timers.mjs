// Ticket 71 on Golem: a timed trigger through the ShemHttp router (`Trigger-At` on `POST /<actor>/<key>/<method>` or
// `POST /fn/<name>`) is kept by a timer agent of its own (`ShemTimer("<id>")`, the id `t-` and a UUID), whose Golem
// scheduled `fire` forwards the call at its time unless its `cancel` came first (Golem runs one agent's invocations
// one at a time: exactly one of them finds the timer pending). The 202 carries the timer's reference as its body and
// its id in `Shem-Timer`; `POST .../timers/<id>/cancel` and `POST /fn/<name>/timers/<id>/cancel` drop it.
// - golem-timers-actor, golem-timers-fn: a pending timer (an actor method's, a function's) cancelled answers
//   `{"cancelled":true}`, a second cancel `{"cancelled":false}`, and the call never runs, well past its time.
// - golem-timers-fired: a timer that fired answers `{"cancelled":false}`, and its call's effect stands (it ran once).
// - golem-timers-refusals: an id never made answers `{"cancelled":false}` and leaves no agent behind; a timer's id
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
import assert from "node:assert/strict"
import { join } from "node:path"
import { base, check, checks, command, request, runShem, sleep } from "./inspection-checks.mjs"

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
/** Not run by `due` + 20 s (Golem's scheduler looks every 2 s, twice on this path: the timer's fire, then its call). */
const neverRan = async (tag, due) => {
  while (Date.now() < due + 20_000) { assert.deepEqual(await log(tag), [], `a cancelled timer's call ran`); await sleep(2000) }
}

// (the checks run side by side: each its own tags and timers)
checks(async () => {
const pending = []
for (const route of ["actor", "fn"]) {
  pending.push(check(`golem-timers-${route}`, async () => {
    const tag = `${run}-t71-${route}`, due = Date.now() + 15_000
    const ref = await timed(route, tag, due, `t71-${route}-${run}`)
    assert.deepEqual(await cancel(ref), yes)
    assert.deepEqual(await cancel(ref), no, "a second cancel")
    await neverRan(tag, due)
    assert.deepEqual(await cancel(ref), no, "a cancel after its time")
  }))
}

pending.push(check("golem-timers-fired", async () => {
  const tag = `${run}-t71-fired`, due = Date.now() + 3000
  const ref = await timed("actor", tag, due)
  await until("it did not run", 30_000, async () => (await log(tag)).length > 0)
  assert.deepEqual(await cancel(ref), no)
  await sleep(3000)
  assert.equal((await log(tag)).length, 1, "its call ran once, and stands")
}))

pending.push(check("golem-timers-refusals", async () => {
  const never = `t-never-${run}`
  assert.deepEqual(await cancel({ actor: { actor: "marker", key: "arg:" }, method: "mark", timer: never }), no, "an id never made, an actor method's")
  assert.deepEqual(await cancel({ function: "stamp", timer: `${never}-fn` }), no, "an id never made, a function's")
  // (the agents Golem made to answer them are deleted)
  const gone = await command(process.execPath, [join(import.meta.dirname, "helpers-gone.mjs"), component, "40", `ShemTimer("${never}")`, `ShemTimer("${never}-fn")`], { timeout: 120_000 })
  assert.equal(gone.status, 0, `the agents an unknown id made are left: ${gone.stdout} ${gone.stderr}`)
  // (a timer's id under another target cancels nothing: the timer is still its own target's to cancel)
  const tag = `${run}-t71-other`, due = Date.now() + 15_000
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
  await neverRan(tag, due)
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
  await sleep(Math.max(0, due + 25_000 - Date.now()))
  const wrong = (await Promise.all(cases.map(async (c) => ({ ...c, ran: (await log(c.tag)).length })))).filter((c) => c.answer.cancelled ? c.ran !== 0 : c.ran !== 1)
  assert.deepEqual(wrong, [], `cancelled and ran, or not cancelled and not run once (seed ${seed})`)
  console.log(`# golem-timers-race: ${cases.filter((c) => c.answer.cancelled).length} of ${n} cancelled (seed ${seed})`)
}))

pending.push(check("golem-timers-cli-url", async () => {
  const tag = `${run}-t71-cli`, due = new Date(Date.now() + 20_000).toISOString()
  const t = await runShem(["trigger", "fn/stamp", `run=${tag}`, "n:=1", "--at", due, "--url", base])
  assert.equal(t.status, 0, t.stderr)
  const ref = JSON.parse(t.stdout)
  assert.deepEqual(ref, { function: "stamp", timer: ref.timer })
  const c = await runShem(["timers", "cancel", t.stdout.trim(), "--yes", "--url", base])
  assert.deepEqual([c.status, c.stdout.trim()], [0, JSON.stringify(yes)], c.stderr)
  const again = await runShem(["timers", "cancel", t.stdout.trim(), "--yes", "--url", base])
  assert.deepEqual([again.status, again.stdout.trim()], [0, JSON.stringify(no)], again.stderr)
  await neverRan(tag, Date.parse(due))
}))
await Promise.all(pending)
})
