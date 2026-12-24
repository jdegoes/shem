// A server restart answered only once the restarted server is ready (ticket 32, window8: worker-pool was answered by
// inbox-pool's earlier `.done` and called a server still starting): two restarts in one part, each asked with a nonce
// of its own (scripts/restart-server.mjs), each followed by a first call that must answer within FIRST_CALL. The
// second is held: scripts/golem-server.mjs SIGSTOPs the restarted server for HOLD once its ports file is written, so a
// readiness that stops at the ports answers while the server cannot, and the first call, bounded under HOLD, fails.
//   FIRST_CALL (60 s) < HOLD (70 s) < START_BOUND (120 s), asserted below: the hold outlasts the first call's bound,
//   and a ready server is still answered within START_BOUND, the hold and the start both in it.
// Mutants (SHEM_GOLEM_RESTART_MUTANT, read by golem-server.mjs): `stale-done`, the first restart's `.done` left, the
// second restart fails by nonce; `ready-on-ports`, the held restart's first call fails. The control is this check as
// it is: both restarts pass. Two nets catch `ready-on-ports`: the held restart's answer coming before its hold ended
// (deterministic, first), and its first call failing within FIRST_CALL. Case `first-call-only`
// (SHEM_RESTART_CHECK_CASE) turns the first net off, so that the mutant shows the second catching it alone, by name.
//   node scripts/restart-check.mjs <run>   (under scripts/golem-server.mjs --restartable --prebuilt)
import assert from "node:assert/strict"
import { need } from "./env.mjs"
import { restartServer, START_BOUND } from "./restart-server.mjs"

// (RESTART_BOUND: the requesters' backstop, as inbox-pool's and worker-pool's; the start's bound is the server's own,
// START_BOUND from its start, which fails the run itself when passed, golem-server.mjs's serverReady)
const FIRST_CALL = 60_000, HOLD = 70_000, RESTART_BOUND = 300_000
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
let failed = false
const check = async (name, f) => { try { await f(); console.log(`ok - ${name}`) } catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) } }
const say = (s) => console.log(`# restart-check: ${s}`)
const firstCall = async () => {
  const t = Date.now()
  const r = await fetch(`${http}/deploy-probe/ping`, { method: "POST", body: "{}", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(FIRST_CALL) })
    .catch((e) => { throw new Error(`the first call after the restart did not answer within FIRST_CALL (${FIRST_CALL} ms; ${Date.now() - t} ms): ${e?.message ?? e}`) })
  const text = await r.text()
  assert.deepEqual([r.status, text.includes("pong")], [200, true], `the first call: ${r.status} ${text.slice(0, 200)}`)
  return Date.now() - t
}

await check(`restart-bounds: FIRST_CALL ${FIRST_CALL} < HOLD ${HOLD} < START_BOUND ${START_BOUND}`, () => {
  assert.ok(FIRST_CALL < HOLD && HOLD < START_BOUND)
})
for (const [k, hold] of [[1, 0], [2, HOLD]]) await check(`restart-ready ${k}: ${hold ? `held ${HOLD} ms, ` : ""}its own answer, then a first call within ${FIRST_CALL} ms`, async () => {
  const t = Date.now(), done = await restartServer(RESTART_BOUND, { hold })
  say(`restart ${k}: answered ${done.nonce} in ${Date.now() - t} ms`)
  if (hold && process.env.SHEM_RESTART_CHECK_CASE !== "first-call-only") assert.ok(Date.now() - t >= HOLD, `the held restart answered in ${Date.now() - t} ms, before its ${HOLD} ms hold ended`)
  say(`restart ${k}: first call in ${await firstCall()} ms`)
})
process.exit(failed ? 1 : 0)
