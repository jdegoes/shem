// Agents made by an earlier revision of the Golem provider (scripts/old-revision/shem-golem.ts, from before tickets 20
// and 26): Golem keeps an agent on the revision it was made with until it is updated. Such an agent kept completing a
// router request's promise (and hung for good once the request's caller had gone, ticket 26) and left a receipt
// interrupted by its attach without an end (ticket 20). An agent behind serves on its old code until the deploy's
// move reaches it (decisions 509 and 512, ticket 102): the current router serves it where it is, moving nothing, and
// the deploy's move (`shem-golem/deploy`'s step 5, scripts/update-agents.mjs) moves it, then its new code answers;
// one hung in its old code's call cannot take its update, and the move says so. test.sh runs `create` with the old
// revision deployed, builds, deploys and loads the current one (`--skip-agent-updates`: the old agents left behind),
// rolls traffic back to the old deployment, starts `long` (a call through the old router), waits with `long-seen`
// until that call is in its actor's agent, rolls forward, and at the end runs `check`.
//   node scripts/old-agents.mjs create <run>   makes the agents (some hung, as before the fix), notes them in golem-temp
//   node scripts/old-agents.mjs long <run>     a ring of 50 s through the old router; writes its answer to golem-temp
//   node scripts/old-agents.mjs long-seen <run>   waits (at most 60 s) until that ring's invocation is in its actor's
//                                              oplog, notes whether the old router sent it, in golem-temp
//   node scripts/old-agents.mjs check <run> <main component id> <other component id>   checks them
// Prints `ok - <name>` or `not ok - <name>: ...` for each check; exits non-zero on any failure.
import { need } from "./env.mjs"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Http, Invocation, ShemProvider } from "shem"

const [mode, runText, main, otherComponent] = process.argv.slice(2)
const run = Number(runText)
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const notes = new URL(`../golem-temp/old-agents-${run}.json`, import.meta.url)
const longAnswer = new URL(`../golem-temp/old-agents-long-${run}.json`, import.meta.url)
const LONG = 50000   // (under the 60 s Golem gives a router request)
const alarm = (r) => `ShemAlarmrun("arg:{\\"run\\":${r}}")`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HrCounter = Actor.define("hrcounter", {
  make: { start: Schema.Number },
  methods: { next: { result: Schema.Number }, hang: { result: Schema.Number }, open: { result: Schema.Number } }
})
const go = (effect) => Effect.runPromise(Effect.provide(effect, ShemProvider.remote({ actors: [HrCounter] }).pipe(Layer.provideMerge(Http.provider(base)))))
const ring = (r, millis, ms) => fetch(`${base}/alarmrun/${encodeURIComponent(`arg:{"run":${r}}`)}/ring`, { method: "POST", body: JSON.stringify({ millis }), signal: AbortSignal.timeout(ms) })
  .then(async (x) => `${x.status} ${await x.text()}`)
  // (a body cut off after its headers, as a router that ends mid-answer leaves it, is no answer too)
  .catch((e) => `no answer: ${e.name}`)
/** A call left by its caller at 0.7 s that ends at 2 s, with no caller (what hung an agent of the old revision). */
const leave = async (r) => { await ring(r, 2000, 700); await sleep(3500) }
/** A Golem agent's metadata, through the REST API. */
const agent = async (component, name) => {
  const c = await (await fetch(`${api}/v1/components/${component}`, { headers: { authorization: `Bearer ${token}` } })).json()
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` } })
  return { current: c.revision, ...(r.status === 200 ? await r.json() : {}) }
}
/** An agent's oplog, through the REST API. */
const oplog = async (component, name) => {
  const all = []
  for (let from = 1; ;) {
    const j = await (await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}/oplog?count=100&from=${from}`, { headers: { authorization: `Bearer ${token}` } })).json()
    all.push(...j.entries)
    if (!j.next || j.entries.length === 0) return all
    from = j.next.nextOplogIndex
  }
}
/** Hang an agent of the old revision: a call left by its caller, then ended (again if the router outlived the call, so
 *  the end found its promise open: up to three times). */
const hang = async (r) => {
  // the agent must first exist and answer: Golem may hold the first request after a deploy past its caller's wait,
  // and a hang counted from that timeout made no agent at all (the check then made a fresh one on the current
  // revision, with no update to find)
  let first
  for (const deadline = Date.now() + 180000; Date.now() < deadline;) {
    first = await ring(r, 100, 90000)
    if (first === '200 "rang"') break
    await sleep(2000)
  }
  if (first !== '200 "rang"') throw new Error(`the old revision's agent did not answer: ${first}`)
  let stuck
  for (let attempt = 0; attempt < 3; attempt++) {
    await leave(r)
    stuck = await ring(r, 100, 5000)
    if (stuck === "no answer: TimeoutError") return
    // (a connection cut, not a timeout, is neither: try again)
    if (!stuck.startsWith("200") && !stuck.startsWith("no answer: ")) throw new Error(`the old revision neither answered nor hung: ${stuck}`)
  }
  throw new Error(`the old revision did not hang: ${stuck}`)
}
let failed = false
// (ONLY: a comma-separated list of the checks to run, for a quick rerun of some)
const only = process.env.ONLY?.split(",")
const check = async (name, f) => {
  if (only !== undefined && !only.includes(name)) return
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}

if (mode === "create") {
  // (a) an agent hung on the old revision: a call left by its caller, then ended; the deploy's move cannot move it
  await hang(run + 1)
  // (g) an agent hung on the old revision whose router has ended: a settler left so, as `watch` sees it
  await hang(run + 7)
  // (e) an idle agent, which `long` calls through the old router
  await ring(run + 4, 100, 30000)
  // (b) an idle agent of the old revision, served there, then moved, then left a call (ticket 26 on an agent made
  // before it)
  await ring(run + 2, 100, 30000)
  // (c) a receipt submitted to an agent of the old revision (its keeper's address has no `record`, ticket 20)
  const made = await go(Effect.gen(function* () {
    const c = yield* Actor.create(HrCounter)({ start: 0 })
    const r = yield* c.hang.submit()
    return { id: Actor.idOf(c), receipt: r }
  }))
  // (d) another component's actor type, made on the old revision
  const other = await fetch(`${base}/otick/${encodeURIComponent(`arg:{"run":"old${run}"}`)}/count`, { method: "POST", body: JSON.stringify({ to: 1 }) }).then((x) => x.text())
  assert.ok(other.includes('"result"'), other)
  writeFileSync(notes, JSON.stringify(made))
  console.log(`made old agents for ${run}`)
  process.exit(0)
}
if (mode === "long") {
  const started = Date.now()
  const answer = await ring(run + 4, LONG, LONG + 240000)
  writeFileSync(longAnswer, JSON.stringify({ answer, started, ended: Date.now() }))
  process.exit(0)
}
/** The invocation of `long`'s ring (50 s) in its actor's oplog, if there: its entry and its wire. */
const longInvoke = (entries) => {
  for (const e of entries.filter((x) => x.entry.type === "AgentInvocationStarted")) {
    const strings = []
    const walk = (x) => { if (typeof x === "string") strings.push(x); else if (x && typeof x === "object") for (const v of Object.values(x)) walk(v) }
    walk(e.entry)
    for (const text of strings) {
      try {
        let w = JSON.parse(text)
        if (w?.t === "~keyed") w = JSON.parse(w.wire)
        if (w?.t === "invoke" && w.method === "ring" && w.argument?.millis === LONG) return { entry: e, wire: w }
      } catch { /* not a wire */ }
    }
  }
  return undefined
}
const longSeen = new URL(`../golem-temp/old-agents-long-seen-${run}.json`, import.meta.url)
if (mode === "long-seen") {
  // `long`'s call, in flight: its invocation started in its actor's agent, sent by a router of the old revision (whose
  // reply-to has no `endTo`: the current router's says its end goes to its inbox), looked for every 200 ms for 60 s
  const comp = execFileSync("golem", ["component", "get", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const component = JSON.parse(comp.slice(comp.indexOf("{"))).componentId
  let found
  for (const deadline = Date.now() + 60000; found === undefined && Date.now() < deadline; await sleep(200)) {
    try { found = longInvoke(await oplog(component, alarm(run + 4))) } catch { /* not readable yet */ }
  }
  const seen = found === undefined ? { at: Date.now(), found: false } : { at: Date.now(), found: true, started: found.entry.entry.timestamp, endTo: JSON.parse(found.wire.replyTo.id).endTo ?? null }
  writeFileSync(longSeen, JSON.stringify(seen))
  console.log(JSON.stringify(seen))
  process.exit(found === undefined ? 1 : 0)
}

const made = JSON.parse(readFileSync(notes, "utf8"))
const otherName = `ShemOtick("arg:{\\"run\\":\\"old${run}\\"}")`
/** Whether an agent of the main component is gone, looked at every second for `ms`: true, or its last status. */
const goneWithin = async (name, ms) => {
  let status
  for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(1000)) {
    status = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` } }).then((x) => x.status)
    if (status === 404) return true
  }
  return status
}
/** The agents of a component whose ids start with `prefix`, through Golem's REST API (`workers/find`, paged). */
const agentsNamed = async (component, prefix) => {
  const out = []
  for (let cursor; ;) {
    const page = await (await fetch(`${api}/v1/components/${component}/workers/find`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ count: 200, precise: true, ...(cursor ? { cursor } : {}) }) })).json()
    out.push(...(page.workers ?? []).map((w) => w.agentId?.agentId ?? "").filter((n) => n.startsWith(prefix)))
    cursor = page.cursor
    if (!cursor) return out
  }
}

// an agent behind is served on its old code: an idle one of each component answers through the current router and
// stays on its revision (no router moves it, and no ShemMover is made)
await check("old-agent-served-on-old-code", async () => {
  for (const [component, name, call] of [
    [main, alarm(run + 2), () => ring(run + 2, 100, 90000)],
    [otherComponent, otherName, () => fetch(`${base}/otick/${encodeURIComponent(`arg:{"run":"old${run}"}`)}/count`, { method: "POST", body: JSON.stringify({ to: 1 }), signal: AbortSignal.timeout(90000) }).then(async (x) => `${x.status} ${await x.text()}`)]]) {
    const before = await agent(component, name)
    assert.ok(before.componentRevision < before.current, `${name} was not made on an earlier revision: ${before.componentRevision}`)
    const got = await call()
    assert.match(got, /^200 /, `${name} answered ${got}`)
    const after = await agent(component, name)
    assert.equal(after.componentRevision, before.componentRevision, `${name} was moved by a request (to ${after.componentRevision})`)
  }
})
// a call made through a router of the old revision, traffic switched forward mid-call, ends for its caller, its actor
// left on its old code: proven from the actor's oplog, the call's invocation from a router of the old revision (its
// reply-to has no `endTo`, which the current router's has), seen in flight before the switch (`long-seen`)
await check("old-router-call-ends", async () => {
  for (const deadline = Date.now() + LONG + 240000; !existsSync(longAnswer) && Date.now() < deadline;) await sleep(2000)
  assert.ok(existsSync(longAnswer), `the old router's long call never answered in ${(LONG + 240000) / 1000} s`)
  const long = JSON.parse(readFileSync(longAnswer, "utf8"))
  const seen = existsSync(longSeen) ? JSON.parse(readFileSync(longSeen, "utf8")) : undefined
  assert.ok(seen?.found === true, `the old router's call was never seen in its actor's agent before the switch forward: ${JSON.stringify(seen)}`)
  assert.equal(seen.endTo, null, `the call came through the current router (its reply-to's endTo: ${seen.endTo})`)
  assert.equal(long.answer, '200 "rang"', `the old router's call answered ${long.answer} after ${long.ended - long.started} ms`)
  const a = await agent(main, alarm(run + 4))
  assert.ok(a.componentRevision < a.current, `the agent was moved by a request: ${a.componentRevision}`)
})
// no ShemMover agent exists after the deploy with work in flight (ticket 102's Done when): none made by a request, and
// the deploy's throwaway loaders, of that type, deleted
await check("no-movers", async () => {
  const movers = [...await agentsNamed(main, "ShemMover("), ...await agentsNamed(otherComponent, "ShemOtherMover(")]
  assert.deepEqual(movers, [], "ShemMover agents left")
})
// the deploy's move (`shem-golem/deploy`'s step 5, run on its own) moves every agent behind but one hung in its old
// code's call, which cannot take its update and is named as not yet moved; the ones it moved answer on the new code
await check("old-agents-moved-by-the-deploy", async () => {
  const moved = spawnSync("node", [new URL("./update-agents.mjs", import.meta.url).pathname, main, otherComponent], { encoding: "utf8", timeout: 240000, killSignal: "SIGKILL" })
  const said = `${moved.stdout}${moved.stderr}`
  // (decision 508: an agent left behind makes the move exit 1, naming it. Left: run+7, wedged in `complete_promise` to
  // its gone router, which Golem refuses to update (500, "an ephemeral agent cannot accept another invocation"); and
  // run+1, hung in a call, its update queued, not applied in the move's bound)
  assert.equal(moved.status, 1, `the deploy's move exited ${moved.status}, not 1: ${said.slice(-600)}`)
  const refused = said.split("\n").filter((l) => l.includes(": refused: "))
  assert.ok(refused.length === 1 && refused[0].includes(alarm(run + 7)), `run+7 alone named as refused: ${refused.join("\n")}`)
  const late = said.split("\n").filter((l) => l.includes("not yet on revision"))
  assert.ok(late.length === 1 && late[0].includes(alarm(run + 1)) && !late[0].includes(alarm(run + 2)) && !late[0].includes(alarm(run + 4)), `run+1 alone named as not moved: ${late.join("\n")}`)
  assert.ok(!said.includes("failed, so it stays on its old code"), `an update failed: ${said.slice(-600)}`)
  for (const [component, name] of [[main, alarm(run + 2)], [main, alarm(run + 4)], [otherComponent, otherName]]) {
    const a = await agent(component, name)
    assert.equal(a.componentRevision, a.current, `${name} not moved: ${a.componentRevision}`)
  }
  const hung = await agent(main, alarm(run + 1))
  assert.ok(hung.componentRevision < hung.current, `the hung agent was moved: ${hung.componentRevision}`)
})
// moved, an agent made before ticket 26 no longer hangs when its caller goes: a later call answers at once
await check("old-agent-caller-gone-then-end", async () => {
  await leave(run + 2)
  const started = Date.now()
  const got = await ring(run + 2, 100, 30000)
  assert.equal(got, '200 "rang"', `a later call answered ${got} after ${Date.now() - started} ms`)
  assert.ok(Date.now() - started < 10000, `a later call took ${Date.now() - started} ms`)
})
// moved, a receipt submitted on the old revision, re-attached after an interrupted attach, ends interrupted (ticket 20)
await check("old-receipt-reattach-interrupted", () => go(Effect.gen(function* () {
  const c = Actor.fromId(HrCounter)(made.id)
  const r = made.receipt
  const first = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(HrCounter)(r), (call) => call), "2 seconds"))
  assert.ok(Exit.isFailure(first) && !Exit.hasInterrupts(first), "the first attach timed out")
  let open = -1
  for (let i = 0; i < 20 && open !== 0; i++) { yield* Effect.promise(() => sleep(1000)); open = yield* c.open() }
  assert.equal(open, 0, "the invocation was not interrupted")
  for (const n of [1, 2]) {
    const started = Date.now()
    const again = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(HrCounter)(r), (call) => call), "30 seconds"))
    assert.ok(Exit.isFailure(again) && Exit.hasInterrupts(again), `attach ${n} after the interruption did not end interrupted (${Date.now() - started} ms): ${again}`)
    assert.ok(Date.now() - started < 10000, `attach ${n} took ${Date.now() - started} ms`)
  }
})))
// a settler is looked at by a reaper (`watch`, scheduled before it completes) until it can be deleted: once it is
// done, or once the router whose promise it completes has ended, when a completion under way never returns (Golem's
// `complete_promise` on an ephemeral owner that has ended); never while it is busy and that router still waits (before,
// it was deleted ten seconds after it started, done or not, so a slow one could be deleted before it completed; and
// the race was built with a pause read from a test-only variable in the provider). `watch` is given an agent and the
// router whose promise it would complete:
//   settler-watch-hung-deleted: an agent of the old revision left in `complete_promise` by a router that has ended
//     (made by `create`, as a settler that lost the race is left) is deleted at the first look;
//   settler-watch-busy-kept: a function's worker running a 9 s call for a router that still waits (through the router,
//     its promise read from the worker's oplog) is not deleted while the call goes on: the call ends with every
//     element; once done, a later look deletes it
//   settler-watch-unread-router-kept: the same, `watch` given a router whose metadata cannot be read (its component
//     one Golem does not have, so the read fails): such a router may still wait, so the worker is kept, and the call
//     ends with every element (before, a failed read counted as the router having ended, and the busy agent was
//     deleted). A read that succeeds with no agent (an agent id of a known component that names none) is a router that
//     has ended, and the worker is deleted, as it must be
/** `watch` invoked on a reaper of the main component, at once: `name` looked at for the router `owner` (its agent id). */
const watchNow = (name, owner, look = 0) => {
  // (the reaper deletes itself as `watch`'s last step, so the CLI, fetching its result, can be refused: "Worker is being
  // deleted", after printing FINISHED or before. Either way `watch` ran to its end: nothing else deletes this phantom)
  const r = spawnSync("golem", ["agent", "invoke", "-L", "ShemReaper()", "watch", JSON.stringify(name), JSON.stringify(JSON.stringify(owner)), String(look)], { encoding: "utf8", timeout: 60000 })
  const said = r.stdout + r.stderr
  if (!/FINISHED +watch/.test(said) && !(/STARTED +watch/.test(said) && /Worker is being deleted/.test(said)))
    throw new Error(`watch did not finish: ${said.slice(-400)}`)
}
/** The promise an invocation's reply-to carries, in an oplog's `AgentInvocationStarted` entries (an actor's `invoke`, or
 *  a worker's `call`), the last one: parsed, its bigints tagged. */
const lastReplyPromise = (entries) => {
  let found
  for (const e of entries.filter((x) => x.entry.type === "AgentInvocationStarted")) {
    const strings = []
    const walk = (x) => { if (typeof x === "string") strings.push(x); else if (x && typeof x === "object") for (const v of Object.values(x)) walk(v) }
    walk(e.entry)
    for (const text of strings) {
      try {
        let w = JSON.parse(text)
        if (w?.t === "~keyed") w = JSON.parse(w.wire)
        if ((w?.t === "invoke" || w?.t === "call") && w.replyTo?.kind === "client") found = JSON.parse(w.replyTo.id).promise
      } catch { /* not a wire */ }
    }
  }
  return found
}
await check("settler-watch-hung-deleted", async () => {
  const name = alarm(run + 7)
  const entries = await oplog(main, name)
  const start = entries.findLast((e) => e.entry.type === "Start" && e.entry.functionName === "golem::api::complete_promise")
  assert.ok(start !== undefined && !entries.some((e) => e.oplogIndex > start.oplogIndex && (e.entry.type === "End" || e.entry.type === "Cancelled")), "the agent is not left in complete_promise")
  const promise = lastReplyPromise(entries)
  assert.ok(promise !== undefined, "no router's promise in its oplog")
  watchNow(name, promise.agentId)
  const gone = await goneWithin(name, 20000)
  assert.equal(gone, true, `the agent left in complete_promise was not deleted (${gone})`)
})
/** A 9 s streaming call through the router whose worker `watch` looks at mid-call, for the router `owner(promise)` (the
 *  router's agent id from the worker's oplog given): the call must end with every element. */
const watchedBusy = async (owner) => {
  const r = fetch(`${base}/fn/paced`, { method: "POST", body: JSON.stringify({ n: 6, wait: 1500 }), signal: AbortSignal.timeout(60000) })
  const res = await r
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  const lines = []
  let rest = "", watched = false, watchMs
  const began = Date.now()
  while (true) {
    const { done, value } = await reader.read().catch((e) => {
      throw new Error(`${e?.message ?? e} after ${Date.now() - began} ms (watch took ${watchMs} ms): ${JSON.stringify(lines)}`)
    })
    if (done) break
    const parts = (rest + value).split("\n")
    rest = parts.pop()
    for (const p of parts) if (p !== "") lines.push(JSON.parse(p))
    if (!watched && lines.length >= 2) {
      watched = true
      const worker = lines[0].element
      const promise = lastReplyPromise(await oplog(main, worker))
      assert.ok(promise !== undefined, "no router's promise in the worker's oplog")
      const w = Date.now()
      watchNow(worker, owner(promise.agentId))
      watchMs = Date.now() - w
    }
  }
  const elements = lines.filter((l) => Object.hasOwn(l, "element")).map((l) => l.element)
  assert.ok(watched, `the call never began: ${JSON.stringify(lines)}`)
  assert.equal(elements.slice(1).join(","), "1,2,3,4,5,6", `the watched worker's call was cut off: ${JSON.stringify(lines)}`)
  assert.equal(lines[lines.length - 1].result, "done 6", JSON.stringify(lines))
}
await check("settler-watch-busy-kept", () => watchedBusy((router) => router))
await check("settler-watch-unread-router-kept", () => watchedBusy((router) => ({ ...router, componentId: { uuid: { highBits: { $bigint: "1" }, lowBits: { $bigint: "2" } } } })))
// this script's own deliberately wedged agents deleted (run+1 hung in a call, run+7 left in `complete_promise` if the
// watch has not deleted it): Golem refuses to update them, so left behind they make every later deploy's move exit 1
// (decision 508), and the parts after this one deploy onto an environment that must be clean (test cleanup, not a helper)
for (const name of [alarm(run + 1), alarm(run + 7)]) {
  const r = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(name)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } }).catch((e) => ({ status: 0, text: async () => String(e) }))
  if (r.status !== 200 && r.status !== 404) { failed = true; console.log(`not ok - old-agents-cleanup: ${name} not deleted: ${r.status} ${(await r.text()).slice(0, 300)}`) }
}
process.exit(failed ? 1 : 0)
