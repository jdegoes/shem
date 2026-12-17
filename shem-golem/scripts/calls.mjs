// Ticket 67 on Golem: the ShemHttp router's `GET /?calls` lists the calls this component keeps as agents (decision
// 502: one `workers/find` listing of each helper type, through Golem's REST API, behind the inspection gate; src/main.ts:
// a bearer token): a receipt (`POST .../receipts`, its inbox), running or ended with its end's tag and its `submitted`
// time; a timed call (`Trigger-At`, its `ShemTimer`) to an actor's method and to a function, with its due time, its
// idempotency key and its timer reference, until it is cancelled; scoped by actor, key and function; paged; and
// `shem calls --url` printing the same; a trigger queued in an actor agent's invocation queue (its oplog's
// `PendingAgentInvocation`), listed as triggered with its idempotency key until it runs. 401 without the token; 404
// for an unknown actor or function; 400 for a bad query.
// Run by test.sh: node scripts/calls.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a
// failure. Every request and process bounded (scripts/inspection-checks.mjs).
import assert from "node:assert/strict"
import { base, check, checks, get, getAnon, request, runShem, sleep, token, withToken } from "./inspection-checks.mjs"

const run = Number(process.argv[2] ?? Date.now())
const post = async (path, body, headers = {}) => {
  const r = await request(path, { method: "POST", headers, ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text() }
}
/** Every call `GET /?calls<query>` lists, following `next`, `limit` a page (at most 50 pages: each page is one
 *  `workers/find` listing of each helper type, so a walk is kept to a scope of a few calls). */
const all = async (query, limit = 1000) => {
  const out = []
  let after = null
  for (let i = 0; i < 50; i++) {
    const r = await get(`/?calls${query}&limit=${limit}${after === null ? "" : `&after=${encodeURIComponent(after)}`}`)
    assert.equal(r.status, 200, await r.clone().text())
    assert.equal(r.headers.get("cache-control"), "no-store")
    const body = await r.json()
    out.push(...body.calls)
    after = body.next
    if (after === null) return out
  }
  throw new Error("no last page")
}
const key = `arg:${JSON.stringify({ start: run * 10 + 9 })}`
const k = encodeURIComponent(key)
const marker = `/marker/${encodeURIComponent("arg:")}/mark`
const due = new Date(Date.now() + 3_600_000).toISOString()
let receipt, actorTimer, fnTimer
checks(async () => {
await check("golem-calls-list", async () => {
  assert.equal((await post(`/counter/${k}/next`)).status, 200)
  const submitted = await post(`/counter/${k}/next/receipts`, undefined, { "idempotency-key": `calls-${run}` })
  assert.equal(submitted.status, 202, submitted.text)
  receipt = JSON.parse(submitted.text)
  const a = await post(marker, JSON.stringify({ run: `calls-${run}`, n: 1 }), { prefer: "respond-async", "trigger-at": due, "idempotency-key": `calls-at-${run}` })
  assert.equal(a.status, 202, a.text)
  actorTimer = JSON.parse(a.text)
  const f = await post("/fn/stamp", JSON.stringify({ run: `calls-${run}`, n: 2 }), { prefer: "respond-async", "trigger-at": due })
  assert.equal(f.status, 202, f.text)
  fnTimer = JSON.parse(f.text)
  const listed = await all("&state=all")
  const mine = listed.find((c) => c.handle === receipt.handle)
  assert.ok(mine, `the receipt ${receipt.handle} listed`)
  assert.equal(mine.kind, "submitted")
  assert.deepEqual(mine.target, { actor: "counter", key, method: "next" })
  assert.deepEqual(mine.receipt, receipt)
  assert.ok(!Number.isNaN(Date.parse(mine.submitted)), `submitted: ${mine.submitted}`)
  const at = listed.find((c) => c.timer?.timer === actorTimer.timer)
  assert.ok(at, `the actor's timed call ${actorTimer.timer} listed`)
  assert.deepEqual([at.kind, at.status, at.at, at.target.actor, at.target.method, at.idempotencyKey], ["timed", "pending", due, "marker", "mark", `calls-at-${run}`])
  const ft = listed.find((c) => c.timer?.timer === fnTimer.timer)
  assert.ok(ft, `the function's timed call ${fnTimer.timer} listed`)
  assert.deepEqual([ft.kind, ft.status, ft.at, ft.target], ["timed", "pending", due, { fn: "stamp" }])
  assert.equal(new Set(listed.map((c) => `${c.kind}|${c.handle}`)).size, listed.length, "each once")
})
await check("golem-calls-ended", async () => {
  // (the receipt's call ends: then under --state ended, with its end's tag, and not under pending)
  for (let i = 0; i < 60; i++) {
    const ended = await all("&state=ended")
    const mine = ended.find((c) => c.handle === receipt.handle)
    if (mine !== undefined) {
      assert.deepEqual([mine.status, mine.end], ["ended", "result"])
      assert.ok(!(await all("")).some((c) => c.handle === receipt.handle), "not pending once ended")
      return
    }
    await sleep(500)
  }
  throw new Error("the receipt never ended")
})
await check("golem-calls-scope", async () => {
  const one = await all(`&state=all&actor=counter&key=${k}`)
  assert.ok(one.some((c) => c.handle === receipt.handle))
  assert.ok(one.every((c) => c.target.actor === "counter" && c.target.key === key), "only that actor's")
  const fn = await all("&fn=stamp")
  assert.ok(fn.some((c) => c.timer?.timer === fnTimer.timer))
  assert.ok(fn.every((c) => c.target.fn === "stamp"), "only that function's")
  const timed = await all("&kind=timed")
  assert.ok(timed.every((c) => c.kind === "timed"))
  // (paged one a page within the counter's scope, a few calls: the same calls, each once, as one page of all)
  const scope = `&state=all&actor=counter&key=${k}`
  const paged = await all(scope, 1)
  assert.deepEqual(paged.map((c) => `${c.kind}|${c.handle}`), one.map((c) => `${c.kind}|${c.handle}`))
})
await check("golem-calls-cancelled", async () => {
  // (a timed call cancelled leaves the listing)
  const r = await post(`/marker/${encodeURIComponent(actorTimer.actor.key)}/mark/timers/${encodeURIComponent(actorTimer.timer)}/cancel`)
  assert.deepEqual([r.status, JSON.parse(r.text)], [200, { cancelled: true }])
  assert.ok(!(await all("")).some((c) => c.timer?.timer === actorTimer.timer), "a cancelled timer is not listed")
  const f = await post(`/fn/stamp/timers/${encodeURIComponent(fnTimer.timer)}/cancel`)
  assert.deepEqual([f.status, JSON.parse(f.text)], [200, { cancelled: true }])
  // (an id never made: not pending, and no agent made for it)
  const never = await post(`/fn/stamp/timers/t-never-${run}/cancel`)
  assert.deepEqual([never.status, JSON.parse(never.text)], [200, { cancelled: false }])
})
await check("golem-calls-queued", async () => {
  // (calls queued in Golem's invocation queue: a turnonce actor spins about 3 s in its first turn, so the triggers
  // sent meanwhile wait in its agent's queue; the listing reads them from its oplog, as triggered calls with their
  // idempotency keys, and drops each once it has run). The first is sent alone, and its 202 awaited, so it is the one
  // that takes the turn: sent together, any of the three could, and the one the check waits for never queue.
  const t = encodeURIComponent(`arg:${JSON.stringify({ run: `calls-q-${run}` })}`)
  const trigger = (n) => post(`/turnonce/${t}/bump`, undefined, { prefer: "respond-async", "idempotency-key": `calls-q-${run}-${n}` })
  const first = await trigger(1)
  const sent = [first, ...await Promise.all([2, 3].map(trigger))]
  const keys = [2, 3].map((n) => `calls-q-${run}-${n}`)
  let seen = []
  for (let i = 0; i < 40 && !keys.every((k) => seen.some((c) => c.idempotencyKey === k)); i++) {
    const r = await get(`/?calls&actor=turnonce&key=${t}&kind=triggered`)
    assert.equal(r.status, 200, await r.clone().text())
    const listed = (await r.json()).calls
    seen = [...seen, ...listed.filter((c) => !seen.some((x) => x.handle === c.handle))]
    await sleep(100)
  }
  for (const k of keys) {
    const c = seen.find((x) => x.idempotencyKey === k)
    assert.ok(c, `the queued trigger ${k} listed (seen: ${JSON.stringify(seen)})`)
    assert.deepEqual([c.kind, c.status, c.target.actor, c.target.method], ["triggered", "pending", "turnonce", "bump"])
    assert.ok(!Number.isNaN(Date.parse(c.submitted)), `submitted: ${c.submitted}`)
  }
  for (const r of sent) assert.equal(r.status, 202, r.text)
  // (each run: none queued)
  for (let i = 0; ; i++) {
    const r = await get(`/?calls&actor=turnonce&key=${t}&kind=triggered`)
    const left = (await r.json()).calls
    if (left.length === 0) break
    if (i >= 60) throw new Error(`still queued after they ran: ${JSON.stringify(left)}`)
    await sleep(500)
  }
})
await check("golem-calls-gate", async () => {
  // (no credentials, or another token: 401 before anything, whatever the route would answer: 200, 400 or 404)
  for (const p of ["/?calls", "/?calls&actor=nosuch", "/?calls&state=x", `/?calls&actor=counter&key=${k}`]) {
    assert.equal((await getAnon(p)).status, 401, `${p} without credentials`)
    assert.equal((await withToken(p, "wrong")).status, 401, `${p} with another token`)
  }
  assert.equal((await get("/?calls&actor=nosuch")).status, 404)
  assert.equal((await get("/?calls&fn=nosuch")).status, 404)
  assert.equal((await get("/?calls&state=x")).status, 400)
  assert.equal((await get("/?calls&kind=open")).status, 400)
})
await check("golem-calls-cli", async () => {
  const r = await runShem(["calls", "counter", key, "--state", "all", "--json", "--url", base, "--header", `Authorization: Bearer ${token}`])
  assert.equal(r.status, 0, r.stderr)
  const body = JSON.parse(r.stdout)
  assert.ok(body.calls.some((c) => c.handle === receipt.handle), r.stdout)
})
})
