// What an actor sends a function call it started before the call's worker says its input slot (decision 593): kept by
// the actor, `pending`, within the bound a caller is held to (shem/internal/bounds.ts: HELD_ELEMENTS, HELD_CHARS), a
// turn past it waiting, as one past a caller's room does, so the actor's state stays bounded; and once the worker says
// the slot, every element is sent there, in order (the coordinator's requirement on decision 593).
// - early-input-bounded: `infeed.pour` (src/app.ts) is sent 12 counts of 10, each a turn sending its call of `insink`
//   10 elements of SIZE characters, its worker saying its slot 15 s late (traced, its tag holds
//   "x-shem-test-late-cancelby"). The actor's log must say that a turn waits, keeping no more than the bound; the
//   call must answer "ok 120" (every element, in order), no sooner than the worker's delay. Mutant
//   `unbounded-early-input` (receipt-retention-mutants.mjs: `pending`'s room always there): no turn waits.
// Bounds: the response within LATE + RESPONSE_SLACK; RESPONSE_SLACK is the shared part's call bound (60 s, the first
// call's, `FIRST_START`), since 120 pushes of 100 KB follow the delay.
// Run by test.sh: node scripts/early-input.mjs <run> <the main component's id>. Prints `ok - <name>` or
// `not ok - <name>: ...`; exits non-zero on a failure.
import assert from "node:assert/strict"
import { need } from "./env.mjs"
import { check, checks } from "./inspection-checks.mjs"
import { HELD_CHARS, HELD_ELEMENTS } from "shem/provider"
import { items } from "./oplog-items.mjs"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const SIZE = 100_000, TURNS = 12, PER = 10, LATE = 15_000, RESPONSE_SLACK = 60_000
const run = Number(process.argv[2] ?? Date.now())
const component = process.argv[3] ?? "none"
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
/** The log lines in an agent's oplog that include `text`: every page read, each from the one before's `next`. */
const logged = async (agent, text) => {
  const found = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}/oplog?from=${from}&count=200`, { headers: auth, signal: AbortSignal.timeout(30_000) })
    assert.equal(r.status, 200, `${agent}'s oplog from ${from}: ${r.status}`)
    const j = await r.json()
    for (const e of items(j.entries)) { const s = JSON.stringify(e.entry ?? e); if (s.includes(text)) found.push(s) }
    if (!j.next || (j.entries ?? []).length === 0) return found
    from = j.next.nextOplogIndex
  }
}
checks(async () => {
await check("early-input-bounded", async () => {
  const key = `arg:${JSON.stringify({ run })}`, agent = `ShemInfeed(${JSON.stringify(key)})`
  const body = [JSON.stringify({ argument: { tag: `x-shem-test-late-cancelby-${run}`, size: SIZE } }), ...Array.from({ length: TURNS }, () => JSON.stringify({ element: PER })), JSON.stringify({ element: 0 })].join("\n") + "\n"
  const t0 = Date.now()
  const r = await fetch(`${http}/shem/infeed/${encodeURIComponent(key)}/pour`, { method: "POST", body, headers: { "content-type": "application/x-ndjson" }, signal: ownSignal(LATE + RESPONSE_SLACK, routeOwn(`${http}/shem/infeed/${encodeURIComponent(key)}/pour`)) })
  const text = await r.text(), ms = Date.now() - t0
  assert.equal(r.status, 200, text.slice(0, 300))
  assert.equal(text, `{"result":"ok ${TURNS * PER}"}\n`, `not every element came, in order: ${text.slice(0, 300)}`)
  assert.ok(ms >= LATE, `answered in ${ms} ms, before its worker's delay of ${LATE} ms: the case was not made`)
  const lines = await logged(agent, "until the call's worker says its input slot")
  assert.ok(lines.length > 0, `no turn of ${agent} waited for what it keeps: kept without bound`)
  for (const l of lines) {
    const m = /it keeps (\d+) \((\d+) characters\)/.exec(l)
    assert.ok(m !== null && Number(m[1]) <= HELD_ELEMENTS && Number(m[2]) <= HELD_CHARS, `kept past the bound (${HELD_ELEMENTS} elements, ${HELD_CHARS} characters): ${l.slice(0, 300)}`)
  }
  const kept = /it keeps (\d+) \((\d+) characters\)/.exec(lines[0])
  console.log(`# early-input-bounded: answered in ${ms} ms; ${lines.length} waits, the first keeping ${kept[1]} elements (${kept[2]} characters)`)
})
})
