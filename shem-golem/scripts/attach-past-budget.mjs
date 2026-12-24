// Decision 517 on Golem: an attach whose actor is in a turn longer than its bound answers "still running" at
// ATTACH_BOUND (50 s), its invocation running on, and attached again it answers the same until the turn's end, then
// the result. (Decision 615's wait with no bound of its own is superseded for HTTP.) The router's first look goes
// through the actor's agent, queued behind the turn: it is bounded at ATTACH_BOUND, and past it the router lets the
// record go before it answers, so the actor's watch takes the router's end for a leave, not a caller gone. test.sh's
// long-turn part, on a server of its own: its turn computes for TURN, one core busy throughout.
//
// - attach-past-budget: `longturn.spin` of TURN (5 min) submitted for a receipt; once its agent is in the turn
//   (Golem's metadata says running), the receipt is attached: 202 `{"running":{"elements":0,"received":0}}`, no
//   sooner than ATTACH_BOUND and within ATTACH_BOUND + ANSWER_SLACK. It is attached again, as `Http.provider` does,
//   until it answers 200: the turn's result, after the turn's time; every answer before is that 202, each within its
//   bound. A later attach, the turn over, answers the same result. Mutants: `firstlook-unconfirmed-on-wait` (the first
//   look bounded at REQUEST_BUDGET, its expiry `Unconfirmed`: 500), `firstlook-unbounded` (no bound: one request
//   waits out the turn), `left-router-gone` (the actor's watch takes a router that left for a caller gone: the
//   invocation is interrupted, 409).
// - attach-past-bound-running: `slow.pair` (1 and 2 at once, then 3 and "done" PAIR_MILLIS later, over two bounds)
//   submitted; its actor is free, so the router's first look is answered at once and the router is admitted and
//   watched by the actor while the invocation runs. Each attach before the end answers 200 with 1, 2 and
//   `{"running":{"elements":2,"received":0}}`, at its bound; attached again until the end, the last answers 1, 2, 3
//   and "done". The router that left at its bound then ended is no caller gone (LEAVE-ORDER in src/shem-golem.ts):
//   mutants `left-router-gone` (the watch ignores the leave) and `leave-after-end` (the leave sent from a fiber
//   after the answer, so it is not at the record when the router ends): the invocation is interrupted, and the
//   end through re-attach is not "done".
//
// The attach is made with node:http, which has no timeout of its own but the one given.
//   node scripts/attach-past-budget.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure. Every request and process is bounded.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { request } from "node:http"
import { need } from "./env.mjs"

const run = Number(process.argv[2] ?? Date.now())
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
/** The router's request budget, as src/shem-golem.ts has it. */
const REQUEST_BUDGET = (() => {
  const m = /REQUEST_BUDGET = ([0-9_]+)$/m.exec(readFileSync(new URL("../src/shem-golem.ts", import.meta.url), "utf8"))
  assert.ok(m !== null, "no REQUEST_BUDGET in src/shem-golem.ts")
  return Number(m[1].replace(/_/g, ""))
})()
/** One attach's bound, as shem's internal/bounds.ts has it. */
const ATTACH_BOUND = (() => {
  const m = /ATTACH_BOUND = ([0-9_]+)$/m.exec(readFileSync(new URL("../../shem/src/shem/internal/bounds.ts", import.meta.url), "utf8"))
  assert.ok(m !== null, "no ATTACH_BOUND in shem's internal/bounds.ts")
  return Number(m[1].replace(/_/g, ""))
})()
/** The turn: 5 minutes, six bounds. A "still running" answered within ANSWER_SLACK of the bound (a look's poll, the
 *  leave's trigger, the answer; a guess until measured, the latencies said); a request cut off at twice the bound. */
const TURN = 300_000, ANSWER_SLACK = 10_000, REQUEST_CUT = 2 * ATTACH_BOUND, CALIBRATION = 4
/** The turn's agent running, from the submit's answer (its invoke is sent before it). */
const RUNNING_BOUND = 60_000

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").slice(0, 6).join(" ")}`) }
}
const say = (s) => console.log(`# attach-past-budget: ${s}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const golem = (args, ms = 60_000) => new Promise((done) => execFile("golem", args, { encoding: "utf8", timeout: ms, maxBuffer: 64 * 1024 * 1024 }, (e, out, err) => done({ ok: !e, out: out ?? "", err: `${err ?? ""}${e?.message ?? ""}` })))
const component = await (async () => { const r = await golem(["component", "get", "-L", "shemgolem:effect-main", "--format", "json"]); return JSON.parse(r.out.slice(r.out.indexOf("{"))).componentId })()
/** A POST through the router with node:http (no timeout but `ms`): its status, body and time taken. */
const post = (path, body, ms) => new Promise((done) => {
  const t = Date.now(), url = new URL(`${http}/shem${path}`), text = body === undefined ? "" : JSON.stringify(body)
  const req = request({ hostname: "127.0.0.1", port: url.port, path: url.pathname, method: "POST", headers: { host: url.host, "content-type": "application/json", "content-length": Buffer.byteLength(text) } }, (res) => {
    let got = ""
    res.setEncoding("utf8")
    res.on("data", (c) => { got += c })
    res.on("end", () => done({ status: res.statusCode, text: got, ms: Date.now() - t, at: Date.now() }))
  })
  const timer = setTimeout(() => req.destroy(new Error(`no answer within ${ms} ms`)), ms)
  req.on("error", (e) => { clearTimeout(timer); done({ status: 0, text: String(e), ms: Date.now() - t, at: Date.now() }) })
  req.on("close", () => clearTimeout(timer))
  req.end(text)
})
/** The main component's agents of a type, by Golem's `workers/find` listing (tests only). */
const agentsOf = async (type) => {
  const out = []
  for (let cursor, n = 0; ; n++) {
    assert.ok(n < 1000, "the listing did not end within 1000 pages")
    const r = await fetch(`${api}/v1/components/${component}/workers/find`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ count: 100, precise: true, ...(cursor ? { cursor } : {}) }), signal: AbortSignal.timeout(30_000) })
    const text = await r.text()
    assert.equal(r.status, 200, `the listing's page ${n}: ${text.slice(0, 300)}`)
    const page = JSON.parse(text)
    for (const w of page.workers ?? []) if (String(w.agentId?.agentId).startsWith(`${type}(`)) out.push(w.agentId.agentId)
    cursor = page.cursor
    if (cursor === undefined || cursor === null || (page.workers ?? []).length === 0) return out
  }
}
const statusOf = async (agent) => {
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}`, { headers: auth, signal: AbortSignal.timeout(30_000) })
  const text = await r.text()
  assert.equal(r.status, 200, `${agent}'s metadata: ${text.slice(0, 300)}`)
  return String(JSON.parse(text).status ?? "")
}
const actor = `/longturn/${encodeURIComponent(`arg:{"run":${run}}`)}`

await check(`attach-past-budget: an attach whose actor is in a turn of ${TURN} ms answers still running at ATTACH_BOUND (${ATTACH_BOUND} ms), and attached again, the result at the turn's end`, async () => {
  assert.ok(TURN > 2 * ATTACH_BOUND && ATTACH_BOUND > REQUEST_BUDGET, `the turn ${TURN} ms, ATTACH_BOUND ${ATTACH_BOUND} ms, REQUEST_BUDGET ${REQUEST_BUDGET} ms`)
  // (the actor's agent made, and found: the one longturn agent this call adds)
  const before = new Set(await agentsOf("ShemLongturn"))
  const made = await post(`${actor}/next`, undefined, 120_000)
  assert.deepEqual([made.status, made.text], [200, "1"], `longturn.next: ${made.status} ${made.text.slice(0, 300)}`)
  const added = (await agentsOf("ShemLongturn")).filter((a) => !before.has(a))
  assert.equal(added.length, 1, `longturn.next added ${JSON.stringify(added)}`)
  const agent = added[0]
  // (the spin computes `rounds` rounds, pure, reading no clock (6996b19b: a handler may be evaluated more than once a
  // turn); so the turn is sized from outside, as attach-long-turn.mjs sizes its own: a spin of CALIBRATION rounds timed
  // from the caller, every evaluation included, then the rounds for TURN. Before, this check sent `{ millis }`, the
  // argument 6996b19b removed, and the submit answered 400, window8)
  const t0 = Date.now()
  const cal = await post(`${actor}/spin`, { rounds: CALIBRATION }, 120_000)
  assert.deepEqual([cal.status, cal.text], [200, String(CALIBRATION)], `the calibrating spin: ${cal.status} ${cal.text.slice(0, 300)}`)
  const perRound = Math.max((Date.now() - t0) / CALIBRATION, 1), rounds = Math.ceil(TURN / perRound)
  say(`a spin's round: ${perRound.toFixed(1)} ms as a caller sees it (${CALIBRATION} rounds); the turn ${rounds} rounds`)
  const sub = await post(`${actor}/spin/receipts`, { rounds }, 120_000)
  const submitted = Date.now()
  assert.equal(sub.status, 202, `the spin's submit: ${sub.status} ${sub.text.slice(0, 300)}`)
  const handle = JSON.parse(sub.text).handle
  // (in the turn: the attach's first look is then queued behind it)
  for (const by = Date.now() + RUNNING_BOUND; ; await sleep(250)) {
    const status = await statusOf(agent)
    if (/^running$/i.test(status)) break
    assert.ok(Date.now() <= by, `${agent} not running within ${RUNNING_BOUND} ms of the submit: ${status}`)
  }
  const attachPath = `${actor}/spin/receipts/${encodeURIComponent(handle)}`
  // (attached as Http.provider does: again on each "still running", until the end)
  const running = JSON.stringify({ running: { elements: 0, received: 0 } })
  let r, n = 0
  for (;; n++) {
    r = await post(attachPath, undefined, REQUEST_CUT)
    say(`attach ${n} during the turn: ${r.status} in ${r.ms} ms: ${r.text.slice(0, 300)}`)
    assert.notEqual(r.status, 0, `attach ${n} had no answer within ${REQUEST_CUT} ms, not still running at its bound: ${r.text.slice(0, 300)}`)
    if (r.status !== 202) break
    assert.equal(r.text, running, `attach ${n}'s 202`)
    assert.ok(r.ms >= ATTACH_BOUND && r.ms <= ATTACH_BOUND + ANSWER_SLACK, `attach ${n} answered still running in ${r.ms} ms, not at its bound (${ATTACH_BOUND} ms, slack ${ANSWER_SLACK} ms)`)
    assert.ok(n < TURN / ATTACH_BOUND + 2, `${n + 1} attaches answered still running, past the turn`)
  }
  assert.ok(n >= 1, `the first attach answered ${r.status} in ${r.ms} ms, not still running at its bound: ${r.text.slice(0, 300)}`)
  assert.equal(r.status, 200, `the end through re-attach, attach ${n}: ${r.status} ${r.text.slice(0, 300)}`)
  assert.deepEqual([r.status, r.text], [200, String(rounds)], `the end through re-attach: ${r.status} ${r.text.slice(0, 300)}`)
  // (the turn, measured from outside, outlasted two bounds: the premise of every "still running" above, so a short turn
  // fails by name here and never passes as a turn with nothing to answer still running about)
  assert.ok(r.at - submitted >= 2 * ATTACH_BOUND, `the turn ended ${r.at - submitted} ms after the submit, not past two ATTACH_BOUNDs (${2 * ATTACH_BOUND} ms): a round measured ${perRound.toFixed(1)} ms`)
  assert.ok(r.ms <= ATTACH_BOUND + ANSWER_SLACK, `the last attach took ${r.ms} ms, past its bound`)
  const again = await post(attachPath, undefined, 120_000)
  say(`a later attach, the turn over: ${again.status} in ${again.ms} ms`)
  assert.deepEqual([again.status, again.text], [200, String(rounds)], `the later attach: ${again.status} ${again.text.slice(0, 300)}`)
})

const PAIR_MILLIS = 2 * ATTACH_BOUND + 20_000
await check(`attach-past-bound-running: a stream running past two bounds (${PAIR_MILLIS} ms), its actor free, answers still running at each bound, its invocation running on, then its end`, async () => {
  const slowActor = `/slow/${encodeURIComponent(`arg:{"run":${run}}`)}`
  const sub = await post(`${slowActor}/pair/receipts`, { millis: PAIR_MILLIS }, 120_000)
  assert.equal(sub.status, 202, `the pair's submit: ${sub.status} ${sub.text.slice(0, 300)}`)
  const submitted = Date.now()
  const attachPath = `${slowActor}/pair/receipts/${encodeURIComponent(JSON.parse(sub.text).handle)}`
  let lines, n = 0
  for (;; n++) {
    const r = await post(attachPath, undefined, REQUEST_CUT)
    say(`pair attach ${n}: ${r.status} in ${r.ms} ms: ${r.text.slice(0, 300)}`)
    assert.notEqual(r.status, 0, `pair attach ${n} had no answer within ${REQUEST_CUT} ms`)
    assert.equal(r.status, 200, `pair attach ${n}: ${r.status} ${r.text.slice(0, 300)}`)
    lines = r.text.trim().split("\n").map((l) => JSON.parse(l))
    const last = lines.at(-1)
    if (last?.running === undefined) break
    assert.deepEqual(lines, [{ element: 1 }, { element: 2 }, { running: { elements: 2, received: 0 } }], `pair attach ${n} before the end`)
    assert.ok(r.ms >= ATTACH_BOUND && r.ms <= ATTACH_BOUND + ANSWER_SLACK, `pair attach ${n} answered still running in ${r.ms} ms, not at its bound (${ATTACH_BOUND} ms, slack ${ANSWER_SLACK} ms)`)
    assert.ok(n < PAIR_MILLIS / ATTACH_BOUND + 2, `${n + 1} pair attaches answered still running, past its time`)
  }
  assert.ok(n >= 2, `only ${n} attaches answered still running before the end of a call of ${PAIR_MILLIS} ms`)
  assert.deepEqual(lines.slice(0, 3), [{ element: 1 }, { element: 2 }, { element: 3 }], `the end through re-attach: ${JSON.stringify(lines).slice(0, 300)}`)
  assert.ok(lines.length === 4 && JSON.stringify(lines[3]).includes('"done"'), `the end through re-attach is not "done": ${JSON.stringify(lines).slice(0, 300)}`)
  assert.ok(Date.now() - submitted >= PAIR_MILLIS, `the end came ${Date.now() - submitted} ms after the submit, within its ${PAIR_MILLIS} ms`)
})

process.exit(failed ? 1 : 0)
