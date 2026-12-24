// A router's polls of its call's inbox, bounded and typed (decisions 614, 615), test.sh's poll-bounded part, on a
// server of its own: router-poll-bounded holds a pool inbox, which stalls every call in it.
// - router-poll-failed: a call of `keyer.go` whose router's first poll fails as a host call would (traced only:
//   `x-shem-test-poll-fail: 1`) ends `Unavailable` `Unconfirmed`, `ran: true`, its detail the poll's own failure
//   ("a poll of its inbox, Shem's ShemInbox("pool-3-<n>"), failed: ..."): never the router's 500 "the router failed".
//   Its slot is freed after it. Mutant `poll-failure-500` (a failed poll re-raised: the router's 500).
// - router-poll-bounded: a call of `keyer.go` whose router holds its pool inbox past POLL_BOUND before its first poll
//   (traced only: `x-shem-test-poll-held: 1`, the inbox's `hold`, as router-unconfirmed's `fence-held` holds a fence)
//   ends `Unconfirmed` "did not answer a poll within POLL_BOUND ms", no sooner than POLL_BOUND and within POLL_BOUND +
//   MARGIN: the router abandons its wait and does not hang. Every slot is free once the hold is over. Mutant
//   `poll-unbounded` (an unanswered poll asked again for good, each wait within POLL_BOUND, so Golem's ephemeral
//   limit, G27, never traps it, decision 703: the held poll is answered once the hold is released, and the call ends
//   then, "ended after its hold released (at T ms, release at R ms), not Unconfirmed within the poll
//   bound"). R is when the hold is released at the earliest: HOLD ms after the request began, since the router
//   holds its inbox only after the request reaches it. The request's own limit is HOLD + 60000 ms (170000 ms at
//   POLL_BOUND 50 s, decision 705), the client's harness limit, raised so the mutant's own behaviour can show: such a
//   call is seen ending, not cut off,
//   and a call cut off by that limit is a hang, never this mutant's catch. The bound under test, POLL_BOUND +
//   MARGIN, is unchanged. A 110 s awaited call in an ephemeral router is firstLook's stop condition: should Golem
//   trap it, that is a Golem finding for John's G-report folder, never a catch.
// Bounds: POLL_BOUND read from src/shem-golem.ts; MARGIN provisional, said at its constant.
//   node scripts/router-poll-bounded.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure. Every request and process is bounded.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { need } from "./env.mjs"
import { bound } from "./src-bounds.mjs"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
/** The router's bound on one poll, as src/shem-golem.ts has it. */
const POLL_BOUND = bound("POLL_BOUND")
/** From POLL_BOUND to the request's end: the router's close of the inbox (a trigger, queued behind the hold) and its
 *  answer; provisional, 15 s, until measured on a server running this alone. */
const MARGIN = 15_000
/** The hold the router puts on the inbox (src/poll-within.ts's `pollWithin`, as src/shem-golem.ts asks it), and a slot freed after its call
 *  (inbox-pool.mjs's FREED_BOUND). */
const HOLD = 2 * POLL_BOUND + 10_000, FREED_BOUND = 60_000
/** The main component's inbox pool (its default). */
const INBOXES = 16

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) {
    failed = true
    console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").slice(0, 6).join(" ")}`)
    // (the router's own failures, each 500's cause, kept in its ShemLog: for the finding)
    const r = await post("/~log/router", undefined, {}, 30_000)
    say(`ShemLog router: ${r.status} ${r.text.slice(0, 20_000)}`)
  }
}
const say = (s) => console.log(`# router-poll-bounded: ${s}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const golem = (args, ms = 60_000) => new Promise((done) => execFile("golem", args, { encoding: "utf8", timeout: ms, maxBuffer: 64 * 1024 * 1024 }, (e, out, err) => done({ ok: !e, out: out ?? "", err: `${err ?? ""}${e?.message ?? ""}` })))
const post = async (path, body, headers = {}, ms = 120_000) => {
  const t = Date.now()
  try {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(ms) })
    return { status: r.status, text: await r.text(), ms: Date.now() - t }
  } catch (e) { return { status: 0, text: String(e), ms: Date.now() - t } }
}
const pool = (n) => `ShemInbox("pool-3-${n}")`
const slotsOf = async (n) => {
  const r = await golem(["agent", "invoke", "-L", "--format", "json", pool(n), "slots"], 120_000)
  const line = r.out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  assert.ok(r.ok && line !== undefined, `${pool(n)} slots: ${(r.err || r.out).replace(/\s+/g, " ").slice(-300)}`)
  const v = JSON.parse(line).resultJson
  return JSON.parse(v?.value?.value ?? v?.value)
}
/** Every slot of the pool free within `ms`, or throws naming those still held. */
const allFree = async (what, ms) => {
  let still = []
  for (const by = Date.now() + ms; ; await sleep(1_000)) {
    still = (await Promise.all(Array.from({ length: INBOXES }, async (_, n) => Object.entries((await slotsOf(n)).slots)
      .filter(([, s]) => s.handle !== undefined).map(([i, s]) => `${pool(n)} slot ${i}: ${s.handle}`)))).flat()
    if (still.length === 0) return
    if (Date.now() > by) throw new Error(`${what}: ${still.length} slots still held ${ms} ms on: ${still.slice(0, 5).join("; ")}`)
  }
}
const keyer = (k) => `/keyer/${encodeURIComponent(`arg:{"run":${k}}`)}/go`
const unconfirmed = (r) => {
  let body
  try { body = JSON.parse(r.text) } catch { body = undefined }
  assert.ok(!r.text.includes('"the router failed"'), `the router's 500: ${r.status} ${r.text.slice(0, 300)}`)
  const u = body?.unavailable
  assert.deepEqual([r.status, u?.kind, u?.name, u?.reason?._tag, u?.ran], [500, "actor", "keyer", "Unconfirmed", true], `${r.status} ${r.text.slice(0, 300)}`)
  return u.reason.detail
}

await check("router-poll-failed: a router's poll that fails ends its call Unconfirmed with the failure, never its 500", async () => {
  const warm = await post(keyer(Number(run) * 10 + 1))
  assert.equal(warm.status, 200, `the first keyer call: ${warm.status} ${warm.text.slice(0, 300)}`)
  const r = await post(keyer(Number(run) * 10 + 1), undefined, { "x-shem-test-poll-fail": "1" })
  say(`a poll failed: ${r.status} in ${r.ms} ms: ${r.text.slice(0, 300)}`)
  const detail = unconfirmed(r)
  assert.match(detail, /^a poll of its inbox, Shem's ShemInbox\("pool-3-\d+"\), failed: .*an injected host error/, detail)
  await allFree("the failed poll's slot freed", FREED_BOUND)
})

await check(`router-poll-bounded: a poll its inbox does not answer within ${POLL_BOUND} ms ends its call Unconfirmed, and the router does not hang`, async () => {
  const LIMIT = HOLD + 60_000
  const r = await post(keyer(Number(run) * 10 + 2), undefined, { "x-shem-test-poll-held": "1" }, LIMIT)
  say(`a poll held: ${r.status} in ${r.ms} ms (the hold released ${HOLD} ms in at the earliest): ${r.text.slice(0, 300)}`)
  assert.notEqual(r.status, 0, `the request did not end within ${LIMIT} ms: ${r.text.slice(0, 200)}`)
  // (the bound first: a call that waited past it ends however the held poll's answer says, once the hold is released)
  assert.ok(r.ms < HOLD || r.ms <= POLL_BOUND + MARGIN, `ended after its hold released (at ${r.ms} ms, release at ${HOLD} ms), not Unconfirmed within the poll bound: ${r.status} ${r.text.slice(0, 200)}`)
  assert.ok(r.ms <= POLL_BOUND + MARGIN, `ended ${r.ms} ms in, before its hold's release (${HOLD} ms) but over POLL_BOUND + MARGIN, ${POLL_BOUND + MARGIN} ms`)
  const detail = unconfirmed(r)
  assert.match(detail, new RegExp(`^its inbox, Shem's ShemInbox\\("pool-3-\\d+"\\), did not answer a poll within ${POLL_BOUND} ms$`), detail)
  assert.ok(r.ms >= POLL_BOUND, `ended ${r.ms} ms in, before POLL_BOUND, ${POLL_BOUND} ms`)
  await allFree("every slot freed once the hold is over", HOLD + FREED_BOUND)
})

process.exit(failed ? 1 : 0)
