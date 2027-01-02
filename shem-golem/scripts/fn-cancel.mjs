// Ticket 32's A.4 on Golem: a call of a function that does not receive has no input (no slot, decision 591); its worker makes a Golem
// promise, tells it to the call's starter with its first answer (an actor by a `~cancelBy` wire, a router or a caller
// in a worker by its call's inbox), and awaits it beside the run; the starter's cancel completes it, and the run is
// interrupted as soon as that lands. `fnsleep` (src/app.ts) reports to `TriggerLog(<tag>)` when it started (its
// worker's agent id), and when it was interrupted or ended; `sleeper.nap` calls it, so a receipt's cancel of the nap
// (ticket 70's route) has the actor cancel its call.
// - fn-cancel-no-input: a call through the router, and one an actor started, each holds no input slot while it runs
//   (no pool inbox holds `in:<its handle>`, decision 591, F2; scripts/pool-slots.mjs); a call of a function that
//   receives (`whohears`, through the router) still gets its element (its slot held while it runs: input-read-failed
//   finds it). Mutant `input-made` (every call reads its input, so an actor's call of one claims a slot).
// - fn-cancel-prompt: the actor's call cancelled while it runs (sleeping in steps of 200 ms, never suspended: the
//   control) is interrupted within BOUND of the cancel's send, and its run's invocation finishes (the pooled worker's
//   oplog) and frees its claim slot (decision 598; the worker's status says nothing of one call: it is reused at once).
//   Mutant `cancel-unawaited` (the promise never awaited: the call sleeps on to its end).
// - fn-cancel-resident (ticket 146, decision 958's parity: it was fn-cancel-suspended): the same for a call sleeping in
//   one long sleep. Its call is watched, its worker beating its claim slot every `WORKER_BEAT`, so the worker stays
//   resident and Golem never suspends it, as a router's call's worker, watched by its run, never was: its status is
//   never `Suspended` over RESIDENT_WAIT, though before 146 Golem suspended it 763 to 777 ms after its run began. Then
//   it is cancelled and interrupted within BOUND, as the control is, its invocation finished. Then it is let go: once
//   the cancel has ended the run, nothing watches it, and its worker is no longer `Running` within Golem's
//   suspend_after (10 s) plus the slack of watching it (`letGo`), so residency does not leak past a cancel. (Mutant
//   `worker-beat-dropped`, no beat, judged by mid-call.mjs's MC-12, would let Golem suspend it again; mutant
//   `beat-after-cancel`, the beater never told the run is over, keeps it Running: caught by "was not let go".)
// - fn-cancel-early: a nap cancelled at once, before the call's worker can have told its promise: the actor keeps the
//   cancel, and completes the promise when it comes; the call is interrupted (or never started) within BOUND, its run's
//   invocation ended and its claim slot no longer holding it. Mutant `cancel-wanted-dropped` (the actor drops a cancel
//   that came before the promise). On a pooled worker the run begins within about 350 ms of the submit, so the
//   cancel lands while `fnsleep` reports its start (ticket 32, 2026-12-19: three of three on a server of its own, each
//   the promise of that run's generation completed by the actor and the run interrupted 20 to 40 ms after, from the
//   actor's and the worker's oplogs); `fnsleep` reports that interrupt too, as its start's report is inside it.
// Bounds: BOUND is the cancel's send to the run's interrupt (a sender's trigger to the actor, the actor's turn, its
// completion, the worker's wake-up and its log write), for a server running nothing else. Measured 2026-12-17 on four
// throwaway servers, each alone, at load 4.0 to 7.9: the control 92 to 95 ms, the then-suspended worker (suspended 763 to
// 769 ms after its run began, before ticket 146) 177 to 188 ms, the early cancel 168 to 179 ms; each latency printed. Each mutant caught:
// `input-made` (fn-cancel-no-input; its worker, polling its input, never suspended either), `cancel-unawaited`
// (fn-cancel-prompt and fn-cancel-early), `cancel-wanted-dropped` (fn-cancel-early only).
// Run by test.sh: node scripts/fn-cancel.mjs <run> <component id>. Prints `ok - <name>` or `not ok - <name>: ...`;
// exits non-zero on a failure. Every request and process bounded (scripts/inspection-checks.mjs).
import assert from "node:assert/strict"
import { need } from "./env.mjs"
import { check, checks, command, request, sleep } from "./inspection-checks.mjs"
import { heldIn, runEnded, workerSlot } from "./pool-slots.mjs"
import { followLog, untilOwn } from "./creations.mjs"
import { workerOwn } from "./route-own.mjs"

const BOUND = 5000
// (fn-cancel-resident: how long its worker's status is watched for `Suspended`: Golem suspended a worker in one long
// sleep 763 to 777 ms after its run began before ticket 146, so 20 s, over twenty-five times that and four beats, shows
// that it does not)
const RESIDENT_WAIT = 20_000
// (how long a check waits for its call's end before failing by name: past every bound it then asserts)
const END_WAIT = BOUND + 13_000
// (input-read-failed's: the slot freed to the response's end (measured with the input agent's delete, before decision
// 591), the poller's next read (at most 1 s, its back-off cap) and its refusal, the run's interrupt and its end through the router. Measured on a server running fn-cancel alone
// (ticket 32, decision 586's ruling 3): 204, 210 and 96 ms (a probe, about 100 ms), so the worst case is the poll's
// cap plus the rest, about 1.2 s; the bound is four times that for the shared part's load: 5 s, BOUND's)
const INPUT_BOUND = 5_000
const run = Number(process.argv[2] ?? Date.now())
const component = process.argv[3] ?? "none"
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const post = (path, body, headers = {}) => request(path, { method: "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const log = async (tag) => {
  const { status, stdout: out, stderr } = await command("golem", ["agent", "invoke", "-L", "--format", "json", `TriggerLog("${tag}")`, "list"], { timeout: 60_000 })
  const line = out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`no result (golem exit ${status}) in: ${out.slice(0, 300)} ${stderr.slice(-300)}`)
  // (each entry as its run reported it, its agent the worker's name, the component's id before a `/` dropped)
  return JSON.parse(JSON.parse(line).resultJson.value.value).map((e) => typeof e === "string" ? JSON.parse(e) : e)
    .map((e) => typeof e.agent === "string" && e.agent.includes("/") ? { ...e, agent: e.agent.slice(e.agent.indexOf("/") + 1) } : e)
}
// (ticket 494 part c: a wait on a call's worker, `own` (scripts/route-own.mjs's `workerOwn`, learned from the call's
// start in its log), is judged by that worker's progress in the server's log, its bound running from its last record
// (scripts/creations.mjs's `untilOwn`). `END_WAIT` keeps its bound: it is the latency a cancel is held to, a claim, not a
// wait for progress)
followLog()
const until = async (what, ms, f, own) => {
  if (own !== undefined) return untilOwn(what, async () => (await f()) || undefined, ms, own)
  const deadline = Date.now() + ms
  for (;;) { const v = await f(); if (v) return v; if (Date.now() > deadline) throw new Error(`${what}, after ${ms} ms`); await sleep(250) }
}
/** An agent's status in Golem's metadata, or "gone". */
const statusOf = async (agent) => {
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}`, { headers: auth, signal: AbortSignal.timeout(10_000) })
  const text = await r.text()
  return r.status === 404 ? "gone" : r.status === 200 ? String(JSON.parse(text).status) : `HTTP ${r.status}`
}
/** A running call's handle, from the slot of its pooled worker's claim agent, which holds it while it runs (decision
 *  598): a worker is reused, so its id no longer names one call. */
const handleOf = async (agent) => {
  const slot = await workerSlot(agent)
  if (slot?.call === undefined) throw new Error(`${agent}'s claim slot holds no call (${JSON.stringify(slot)}), while its call runs`)
  return slot.call.handle
}
/** A running call's input slot's handle (decision 591, F2). */
const inputOf = async (agent) => `in:${await handleOf(agent)}`
const sleeper = (tag) => `/sleeper/${encodeURIComponent(`arg:${JSON.stringify({ run: tag })}`)}/nap`
const submit = async (tag, millis, step) => {
  const r = await post(`${sleeper(tag)}/receipts`, { run: tag, millis, step })
  assert.equal(r.status, 202, await r.clone().text())
  return (await r.json()).handle
}
/** A cancel of the nap: when it was sent (the run's interrupt may land before its answer does). */
const cancel = async (tag, handle) => {
  const at = Date.now()
  const r = await post(`${sleeper(tag)}/receipts/${encodeURIComponent(handle)}/cancel`)
  const text = await r.text()
  assert.equal(r.status, 200, text)
  return at
}
/** A started call's worker (from its log), its run then cancelled through its actor once `ready` says so: the latency
 *  from the cancel's send to the run's interrupt, and that its run's invocation then finished (the worker's oplog: an
 *  `INVOKE COMPLETED` after that run, the run found by its tag) and freed its claim slot (the slot no longer holds the
 *  call: its worker is pooled, reused at once, so its status says nothing of this call, decision 598). */
/** Golem's `suspend.suspend_after`, its default (10 s, src/watch-pace.ts): a worker nothing keeps running is let go
 *  (Idle, or Suspended) once its last activity is this old. */
const SUSPEND_AFTER = 10_000
/** fn-cancel-resident's let-go leg (the coordinator, 2026-12-29: residency must not leak past a cancel): once the cancel
 *  has ended the run and nothing watches it, its worker is no longer `Running` within SUSPEND_AFTER plus the slack of
 *  watching it: one status poll (250 ms) and the longest status read of the wait. Never Running past that, its
 *  statuses said. Mutant `beat-after-cancel` (the beater never told the run is over: it beats on, and the run waits on
 *  it) keeps it Running. */
const letGo = async (agent, from) => {
  const seen = []
  let slowest = 0
  for (;;) {
    const t = Date.now(), st = await statusOf(agent)
    slowest = Math.max(slowest, Date.now() - t)
    seen.push(st)
    if (st !== "Running") return { status: st, ms: Date.now() - from, seen: [...new Set(seen)] }
    const bound = SUSPEND_AFTER + 250 + slowest
    if (Date.now() - from > bound) throw new Error(`its worker ${agent} was not let go: still Running ${Date.now() - from} ms after the cancel ended its run, past ${bound} ms (suspend_after ${SUSPEND_AFTER} ms, a poll's 250 ms and the slowest read, ${slowest} ms; seen: ${[...new Set(seen)].join(", ")})`)
    await sleep(250)
  }
}
const cancelled = async (tag, millis, step, ready, after = async () => undefined) => {
  const handle = await submit(tag, millis, step)
  const own = workerOwn()
  const started = await until("the call did not start", 30_000, async () => { const e = (await log(tag)).find((e) => e.started); own.learn(e?.agent); return e }, own)
  // (a start reported with no worker is said at once, naming the log: never a lookup of "undefined")
  if (typeof started.agent !== "string" || started.agent === "") throw new Error(`${tag}'s start names no worker: ${JSON.stringify(started)}`)
  const call = await handleOf(started.agent)
  await ready(started.agent)
  const at = await cancel(tag, handle)
  const end = await until(`the call was not interrupted within ${END_WAIT} ms`, END_WAIT, async () => (await log(tag)).find((e) => e.interrupted || e.done))
  assert.ok(end.interrupted, `the call ran to its end: ${JSON.stringify(end)}`)
  const released = await after(started.agent, end.at)
  const finished = await until("its run's invocation did not finish, or its claim slot was not freed", 20_000, async () =>
    (await runEnded(started.agent, tag)) === true && (await workerSlot(started.agent))?.call?.handle !== call ? "finished, its slot freed" : undefined, own)
  return { latency: end.at - at, agent: started.agent, finished, at, interruptedAt: end.at, released }
}

let control
checks(async () => {
await check("fn-cancel-no-input", async () => {
  // (each call sleeps NAP ms, long enough to look at every pool inbox while it runs, about 2 s under load)
  const tag = `${run}-fc-none`, NAP = 8_000
  const r = post("/fn/fnsleep", { run: `${tag}-r`, millis: NAP, step: 0 })
  const handle = await submit(`${tag}-a`, NAP, 0)
  assert.ok(handle)
  for (const t of [`${tag}-r`, `${tag}-a`]) {
    const o = workerOwn()
    const agent = await until(`${t}'s call did not start`, 30_000, async () => o.learn((await log(t)).find((e) => e.started)?.agent), o)
    const looked = Date.now(), held = await heldIn(await inputOf(agent))
    assert.equal(held, undefined, `${held} holds an input slot for ${agent}, a call of a function that does not receive`)
    assert.equal((await log(t)).some((e) => e.done), false, `${t}'s call ended before its slots were looked at, ${Date.now() - looked} ms: the case was not made`)
  }
  const ended = await r
  assert.equal(ended.status, 200, await ended.text())
  // (a function that receives: its element heard, through its input slot)
  const body = await fetch(`${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem/fn/whohears`, { method: "POST", body: '{"element":"hello"}\n', headers: { "content-type": "application/x-ndjson" }, signal: AbortSignal.timeout(60_000) })
  const text = await body.text()
  assert.equal(body.status, 200, text)
  const heard = /hello (ShemFunction\("[^"]+"\))/.exec(text.replace(/\\"/g, '"'))
  assert.ok(heard, `the receiving call did not answer its element: ${text.slice(0, 300)}`)
})
await check("fn-cancel-prompt", async () => {
  control = await cancelled(`${run}-fc-ctl`, 600_000, 200, async () => {})
  console.log(`# fn-cancel-prompt: control interrupted ${control.latency} ms after the cancel was sent; its worker ${control.finished}`)
  assert.ok(control.latency <= BOUND, `interrupted ${control.latency} ms after the cancel, over ${BOUND} ms`)
})
await check("fn-cancel-resident", async () => {
  // (its own bounds, BOUND and the let-go leg's, never fn-cancel-prompt's control: that check failing leaves this one to
  // judge in its own words, a mutant caught by the leg it exists for; the control's latency only said beside it)
  const states = new Set()
  const s = await cancelled(`${run}-fc-res`, 600_000, 0, async (agent) => {
    for (const by = Date.now() + RESIDENT_WAIT; Date.now() < by; await sleep(250)) {
      const st = await statusOf(agent)
      states.add(st)
      assert.notEqual(st, "Suspended", `its worker ${agent} was suspended while its call was watched (seen: ${[...states].join(", ")})`)
    }
  }, letGo)
  console.log(`# fn-cancel-resident: its worker's status over ${RESIDENT_WAIT} ms: ${[...states].join(", ")}; interrupted ${s.latency} ms after the cancel was sent (control ${control?.latency === undefined ? "not measured" : `${control.latency} ms`}); let go (${s.released.status}) ${s.released.ms} ms after its run's interrupt (statuses ${s.released.seen.join(", ")}); its worker ${s.finished}`)
  assert.ok(s.latency <= BOUND, `interrupted ${s.latency} ms after the cancel, over ${BOUND} ms`)
})
// (input-read-failed, decision 584's ruling 3, on slots (decision 591): a running call's input slot freed under it
// (the pool inbox's traced test method `drop`; its pool inbox deleted by hand is pool-inbox-deleted's) answers the
// worker's next read stale, so the run ends at once, its caller answered the interrupted end, the read's failure said
// in the component's log "fork-failed"; never a run waiting with no word for input that cannot come. Its slot is
// found while it runs, the positive half of fn-cancel-no-input. Mutants input-failure-swallowed (the poller's failure
// dropped: the run waits on, the response never ends) and input-stale-unread (the stale answer read as no elements
// yet: the same))
await check("input-read-failed", async () => {
  const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
  let release = () => {}
  const held = new Promise((r) => { release = r })
  let sent = false
  const body = new ReadableStream({
    async pull(c) {
      if (!sent) { sent = true; c.enqueue(new TextEncoder().encode(JSON.stringify({ element: "one" }) + "\n")); return }
      await held
      c.close()
    }
  })
  const t0 = Date.now()
  const r = await fetch(`${http}/shem/fn/upperwho`, { method: "POST", body, duplex: "half", headers: { "content-type": "application/x-ndjson" }, signal: AbortSignal.timeout(INPUT_BOUND + 60_000) })
  // (the status alone: its body is the stream read below, which a message reading it would wait out)
  if (r.status !== 200) throw new Error(`the call answered ${r.status}: ${(await r.text()).slice(0, 300)}`)
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  const lines = []
  let rest = "", deletedAt
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const parts = (rest + value).split("\n")
      rest = parts.pop()
      for (const p of parts) {
        if (p === "") continue
        lines.push(p)
        const element = JSON.parse(p).element
        if (deletedAt === undefined && typeof element === "string" && element.startsWith("ONE ")) {
          const worker = element.slice("ONE ".length).replace(/^[^/]*\//, "")
          const input = await inputOf(worker), pool = await heldIn(input)
          assert.ok(pool !== undefined, `no pool inbox holds ${input}, the input slot of a running call of a function that receives`)
          const d = await command("golem", ["agent", "invoke", "-L", pool, "drop", JSON.stringify(input)], { timeout: 60_000 })
          assert.equal(d.status, 0, `${pool} drop ${input}: ${d.stderr.slice(-300)}`)
          deletedAt = Date.now()
          console.log(`# input-read-failed: ${input} freed in ${pool} ${deletedAt - t0} ms in`)
          setTimeout(() => reader.cancel().catch(() => {}), INPUT_BOUND)
        }
      }
    }
  } finally { release() }
  assert.ok(deletedAt !== undefined, `no element came back to find the input slot by: ${lines.join("|").slice(0, 300)}`)
  const ms = Date.now() - deletedAt
  console.log(`# input-read-failed: the response ended ${ms} ms after the slot was freed: ${lines.join("|").slice(0, 300)}`)
  assert.ok(ms < INPUT_BOUND, `the run did not end within ${INPUT_BOUND} ms of its input slot freed: ${lines.join("|").slice(0, 300)}`)
  assert.equal(lines.at(-1), '{"interrupted":true}', `the run's end is not the interrupted end: ${lines.join("|").slice(0, 300)}`)
  const logged = await fetch(`${http}/shem/~log/fork-failed`, { method: "POST", signal: AbortSignal.timeout(30_000) })
  const text = await logged.text()
  assert.equal(logged.status, 200, text.slice(0, 200))
  assert.match(text, /its input could not be read, so the run ends/, `the read's failure is not in the log fork-failed: ${text.slice(0, 400)}`)
  assert.match(text, /its input slot \S+ was freed under its run/, `the logged failure does not name the slot freed under the run: ${text.slice(0, 400)}`)
})
await check("fn-cancel-early", async () => {
  const tag = `${run}-fc-early`
  const handle = await submit(tag, 600_000, 200)
  const at = await cancel(tag, handle)
  await sleep(BOUND)
  const es = await log(tag)
  const end = es.find((e) => e.interrupted || e.done)
  if (!es.some((e) => e.started) && end === undefined) { console.log(`# fn-cancel-early: never started`); return }
  assert.ok(end?.interrupted, `a call cancelled at once still runs ${BOUND} ms after: ${JSON.stringify(es)}`)
  // (and its pooled worker done with it: its run's invocation ended, its claim slot no longer holding it, so the next
  // call that worker is given never shares it with this one, decision 598)
  const agent = (es.find((e) => e.started) ?? end).agent
  if (typeof agent !== "string" || agent === "") throw new Error(`${tag}'s log names no worker: ${JSON.stringify(es)}`)
  // (no run naming the tag in the worker's oplog is its own failure, said so, not taken for a run that did not end)
  const ended = await runEnded(agent, tag)
  assert.notEqual(ended, undefined, `no run of ${agent} names ${tag} in its oplog`)
  assert.equal(ended, true, `${agent}'s run of the cancelled call (${tag}) did not end its invocation`)
  const slot = await workerSlot(agent)
  assert.ok(slot?.call === undefined || !JSON.stringify(slot.call).includes(tag), `${agent}'s claim slot still holds the cancelled call: ${JSON.stringify(slot)}`)
  console.log(`# fn-cancel-early: interrupted ${end.at - at} ms after the cancel was sent, on ${agent}${es.some((e) => e.started) ? "" : " (its start's report cut off by the interrupt)"}`)
})
})
