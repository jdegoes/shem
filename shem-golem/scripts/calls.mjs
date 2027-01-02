// Ticket 67 on Golem: the ShemHttp router's `GET /?calls` lists the calls this component keeps as agents (decision
// 502: one `workers/find` listing of each helper type, through Golem's REST API, behind the inspection gate; src/main.ts:
// a bearer token): a receipt (`POST .../receipts`, its inbox), running or ended with its end's tag and its `submitted`
// time; a timed call (`Trigger-At`) to an actor's method (among the actor's own timers, listed one actor at a time: a
// wider listing leaves it out and says so, `actorTimers`, decision 562) and to a function (its timed worker), with its
// due time, its idempotency key and its timer reference, until it is cancelled; scoped by actor, key and function;
// paged; and
// `shem calls --url` printing the same; a trigger queued in an actor agent's invocation queue (its oplog's
// `PendingAgentInvocation`), listed as triggered with its idempotency key until it runs; a `triggerAt` made inside an
// agent (`intimer`, in a function's worker), to an actor's method (among its own timers) and to a function (in a timer
// agent, decision 599), listed with its timer reference until it is cancelled or fires. 401 without the token; 404
// for an unknown actor or function; 400 for a bad query. The listings' mutants are the core's (test/cli-calls.ts
// CALLS15).
// Run by test.sh: node scripts/calls.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a
// failure. Every request and process bounded (scripts/inspection-checks.mjs), but its listings (`getListing`, decision
// 1412): a listing that never answers is stopped by the step's hang guard, as a silence.
import assert from "node:assert/strict"
import { base, check, checks, cliOwn, get, getAnon, getListing, request, runShem, sleep, token, withToken } from "./inspection-checks.mjs"
import { spawnSync } from "node:child_process"
import "./env.mjs"

/** golem-calls-queued's held turn: `QUEUED_SPINS` million rounds, about 10 min in Golem's runtime (src/app.ts's
 *  turnhold), a cap never waited out on a pass (the agent is deleted once both triggers are listed); and the check's
 *  own cap on its polling, `QUEUED_CAP`, past which the turn is taken to have ended first. */
const QUEUED_SPINS = 6_000
const QUEUED_CAP = 600_000
/** How often golem-calls-queued asks whether its held turn is still running (`heldOn`). */
const HELD_LOOK_MS = 10_000
const golemCli = (args) => {
  const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
  const r = spawnSync("golem", [...args.slice(0, 2), ...where, ...args.slice(2)], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", timeout: 120_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 })
  const said = String(r.error?.message ?? `${r.stdout ?? ""}${r.stderr ?? ""}`).replace(/\s+/g, " ")
  if (r.status !== 0) throw new Error(`golem ${args.join(" ")}: ${said.slice(-300)}`)
  return r.stdout
}
/** Deletes the agent `name` of this app's main component (`golem agent delete`, its answer said on failure). */
const deleteAgent = (name) => { golemCli(["agent", "delete", name]) }
/** Whether the agent `name` still holds its turn or has invocations queued (its metadata: `Running`, or a pending
 *  invocation), with what its metadata said. */
const heldOn = (name) => {
  const out = golemCli(["agent", "get", name, "--format", "json"])
  const status = /"status"\s*:\s*"(\w+)"/.exec(out)?.[1], pending = Number(/"pendingInvocationCount"\s*:\s*(\d+)/.exec(out)?.[1] ?? 0)
  return { held: status === "Running" || pending > 0, said: `status ${status}, ${pending} pending` }
}

// (the run's id: a whole number, as its keys and the counter's `start` are made of it; anything else refused at once,
// as "m<epoch>" once gave NaN, which broke every check at once and read as a mutant's catch, cf2, 2026-12-26)
const run = Number(process.argv[2] ?? Date.now())
if (!Number.isSafeInteger(run)) {
  console.error(`calls.mjs: the run id must be a whole number, not ${JSON.stringify(process.argv[2])}`)
  process.exit(2)
}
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
    const r = await getListing(`/?calls${query}&limit=${limit}${after === null ? "" : `&after=${encodeURIComponent(after)}`}`)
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
  assert.ok(!listed.some((c) => c.timer?.timer === actorTimer.timer), "an actor's timed call left out of a wider listing")
  const wide = await (await getListing("/?calls&state=all")).json()
  assert.equal(typeof wide.actorTimers, "string", `a wider listing says it leaves actors' timed calls out: ${JSON.stringify(wide).slice(0, 300)}`)
  const at = (await all(`&state=all&actor=marker&key=${encodeURIComponent(actorTimer.actor.key)}`)).find((c) => c.timer?.timer === actorTimer.timer)
  assert.ok(at, `the actor's timed call ${actorTimer.timer} listed in its actor's scope`)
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
  assert.ok(!(await all(`&actor=marker&key=${encodeURIComponent(actorTimer.actor.key)}`)).some((c) => c.timer?.timer === actorTimer.timer), "a cancelled timer is not listed")
  const f = await post(`/fn/stamp/timers/${encodeURIComponent(fnTimer.timer)}/cancel`)
  assert.deepEqual([f.status, JSON.parse(f.text)], [200, { cancelled: true }])
  // (an id never made: not pending, and no agent made for it)
  const never = await post(`/fn/stamp/timers/t-never-${run}/cancel`)
  assert.deepEqual([never.status, JSON.parse(never.text)], [200, { cancelled: false }])
})
await check("golem-calls-queued", async () => {
  // (calls queued in Golem's invocation queue, ticket 602: a turnhold actor's first turn spins QUEUED_SPINS million
  // rounds, about 10 min, a cap never waited out, so the triggers sent meanwhile wait in its agent's queue;
  // the listing reads them from its oplog, as triggered calls with their idempotency keys. The first is sent alone,
  // and its 202 awaited, so it is the one that takes the turn. The check polls the listing until both later triggers
  // are listed, saying each listing answered (so listings that answer keep it from the step's silence deadline, and
  // one that never answers is stopped as hung there, its last line the last listing answered), then deletes the agent, ending the held turn and its
  // queue at once: interrupting would not do, as the next invocation Golem finds queued starts an interrupted agent
  // again and replays the turn to its cap. It fails if the cap passes first, the turn having ended before both were
  // listed.)
  const t = encodeURIComponent(`arg:${JSON.stringify({ run: `calls-q-${run}` })}`)
  const until = Date.now() + QUEUED_CAP
  const trigger = (n) => post(`/turnhold/${t}/bump`, JSON.stringify({ spins: QUEUED_SPINS }), { prefer: "respond-async", "idempotency-key": `calls-q-${run}-${n}` })
  const first = await trigger(1)
  const sent = [first, ...await Promise.all([2, 3].map(trigger))]
  for (const r of sent) assert.equal(r.status, 202, r.text)
  const keys = [2, 3].map((n) => `calls-q-${run}-${n}`)
  const agent = `ShemTurnhold(${JSON.stringify(`arg:${JSON.stringify({ run: `calls-q-${run}` })}`)})`
  let seen = [], looked = Date.now()
  try {
    for (let i = 1; !keys.every((k) => seen.some((c) => c.idempotencyKey === k)); i++) {
      if (Date.now() > until) throw new Error(`the held turn's cap (${QUEUED_CAP} ms) passed with ${seen.length} of 2 triggers listed after ${i - 1} listings: the turn ended first (seen: ${JSON.stringify(seen)})`)
      if (Date.now() - looked >= HELD_LOOK_MS) {
        looked = Date.now()
        const h = heldOn(agent)
        if (!h.held) throw new Error(`the held turn ended before both triggers were listed (${h.said}), after ${i - 1} listings (seen: ${JSON.stringify(seen)})`)
      }
      const at = Date.now()
      const r = await getListing(`/?calls&actor=turnhold&key=${t}&kind=triggered`)
      assert.equal(r.status, 200, await r.clone().text())
      const listed = (await r.json()).calls
      seen = [...seen, ...listed.filter((c) => !seen.some((x) => x.handle === c.handle))]
      console.log(`# golem-calls-queued: listing ${i} answered in ${Date.now() - at} ms, ${keys.filter((k) => seen.some((c) => c.idempotencyKey === k)).length} of 2 triggers listed`)
      await sleep(100)
    }
  } finally { deleteAgent(agent) }
  for (const k of keys) {
    const c = seen.find((x) => x.idempotencyKey === k)
    assert.deepEqual([c.kind, c.status, c.target.actor, c.target.method], ["triggered", "pending", "turnhold", "bump"])
    assert.ok(!Number.isNaN(Date.parse(c.submitted)), `submitted: ${c.submitted}`)
  }
  // (deleted, the agent has nothing queued: no trigger of this check runs on into the next)
  const after = (await (await getListing(`/?calls&actor=turnhold&key=${t}&kind=triggered`)).json()).calls
  assert.deepEqual(after, [], `still queued once the agent was deleted: ${JSON.stringify(after)}`)
})
await check("golem-calls-queued-ran", async () => {
  // (queued calls leave the listing once they run: a turnhold held briefly, 30 million rounds, then let run, its three
  // triggers counted, 1 each, the spin counting nothing (src/app.ts), and none listed once they ran)
  const t = encodeURIComponent(`arg:${JSON.stringify({ run: `calls-qr-${run}` })}`)
  const trigger = (n) => post(`/turnhold/${t}/bump`, JSON.stringify({ spins: 30 }), { prefer: "respond-async", "idempotency-key": `calls-qr-${run}-${n}` })
  const first = await trigger(1)
  const sent = [first, ...await Promise.all([2, 3].map(trigger))]
  for (const r of sent) assert.equal(r.status, 202, r.text)
  for (let i = 0; ; i++) {
    const left = (await (await getListing(`/?calls&actor=turnhold&key=${t}&kind=triggered`)).json()).calls
    const count = left.length === 0 ? await post(`/turnhold/${t}/count`) : undefined
    if (count !== undefined && count.status === 200 && JSON.parse(count.text) === 3) break
    if (i >= 60) throw new Error(`not all run and unlisted: listed ${JSON.stringify(left)}, count ${count?.status} ${count?.text}`)
    await sleep(500)
  }
})
/** A timed call made by `triggerAt` inside a function's worker (`intimer`): its reference, as the agent answered it. */
const inAgent = async (to, n, delay) => {
  const r = await post("/fn/intimer", JSON.stringify({ run: `calls-ia-${run}`, n, delay, to }))
  assert.equal(r.status, 200, r.text)
  const ref = JSON.parse(JSON.parse(r.text))
  assert.ok(typeof ref.timer === "string" && /^t-./.test(ref.timer), `no timer id: ${r.text}`)
  return ref
}
/** The timed calls listed in an actor's scope or a function's. */
const timedOf = (ref) => all(`&kind=timed${ref.function !== undefined ? `&fn=${ref.function}` : `&actor=${ref.actor.actor}&key=${encodeURIComponent(ref.actor.key)}`}`)
await check("golem-calls-in-agent", async () => {
  // (made inside an agent, an hour ahead: listed with their references, each in its own scope; gone once cancelled)
  const actor = await inAgent("actor", 1, 3_600_000), fn = await inAgent("fn", 2, 3_600_000)
  for (const ref of [actor, fn]) {
    const c = (await timedOf(ref)).find((x) => x.timer?.timer === ref.timer)
    assert.ok(c, `the triggerAt ${ref.timer} listed`)
    assert.deepEqual([c.kind, c.status, c.timer], ["timed", "pending", ref])
  }
  const a = await post(`/marker/${encodeURIComponent(actor.actor.key)}/mark/timers/${encodeURIComponent(actor.timer)}/cancel`)
  assert.deepEqual([a.status, JSON.parse(a.text)], [200, { cancelled: true }])
  const f = await post(`/fn/stamp/timers/${encodeURIComponent(fn.timer)}/cancel`)
  assert.deepEqual([f.status, JSON.parse(f.text)], [200, { cancelled: true }])
  for (const ref of [actor, fn]) assert.ok(!(await timedOf(ref)).some((x) => x.timer?.timer === ref.timer), `${ref.timer} not listed once cancelled`)
})
await check("golem-calls-in-agent-fired", async () => {
  // (made inside an agent, due in 6 s: listed, then gone once it has fired; Golem's scheduler hands it on within a
  // round, about 2 s, decision 509)
  const refs = [await inAgent("actor", 3, 6_000), await inAgent("fn", 4, 6_000)]
  for (const ref of refs) assert.ok((await timedOf(ref)).some((x) => x.timer?.timer === ref.timer), `the triggerAt ${ref.timer} listed before its time`)
  for (const ref of refs) {
    for (let i = 0; ; i++) {
      if (!(await timedOf(ref)).some((x) => x.timer?.timer === ref.timer)) break
      if (i >= 60) throw new Error(`${ref.timer} still listed 30 s after its time`)
      await sleep(500)
    }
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
  // (ticket 467: killed at its bound net of Golem's creation of the routers of its requests)
  const r = await runShem(["calls", "counter", key, "--state", "all", "--json", "--url", base, "--header", `Authorization: Bearer ${token}`], { own: cliOwn(`/?calls&state=all&actor=counter&key=${encodeURIComponent(key)}`) })
  assert.equal(r.status, 0, r.stderr)
  const body = JSON.parse(r.stdout)
  assert.ok(body.calls.some((c) => c.handle === receipt.handle), r.stdout)
})
})
