// Ticket 145: a router holding a call waits on nothing but its polls. A poll that answers `room` wakes the producer
// that waited for room aside, through the component's sender, so its next poll is never held behind the wake; a wake
// that fails, or never lands, is offered again by the inbox (`WAKE_AGAIN`) until the producer writes; and a failure
// the router meets while it holds the call is written into the log `fork-failed` once the call is over, never while it
// holds it (a write is a host call that holds the router's whole instance). Each check streams a turn or a run larger
// than the bound on what a caller holds (8,000,000 characters), which Golem takes from the router at its own pace, so
// its producer waits for room, through the router (traced: its test hooks):
//
// - WP-1: an actor's turns (hbtap's `pour`: 10 elements of 1,000,000 characters, then three turns of 3 such elements,
//   each of which waits for room), each wake held 15 s (`x-shem-test-wake-hold`, above `CALLER_LEASE`): every element,
//   the call never fenced (a pour does not end: nothing but its elements, then its inbox's `held` of it unfenced). A turn is seen to wait (the tap's `waiting`) before it is applied;
// - WP-2: a function's run (`bigemit`: 12 elements of 1,000,000 characters), each wake held 15 s: every element, then
//   the end;
// - WP-3: WP-1's turns, the first wake's send failed (`x-shem-test-wake-fail-once`): every element within `BOUND`, the
//   call never ended: the wait answered `room` again;
// - WP-4: WP-2's run, its first wake's send failed: every element and the end, within `BOUND`;
// - WP-5: WP-1's turns, the router's first touch failed (`x-shem-test-touch-fail`), its failure's log write blocking
//   the instance that writes it 15 s (a stand-in for a slow host call, as making the log on its first use is): every
//   element, the call never fenced, the router's count of failures it handed off (its inbox's `held`, `failed`) at
//   least one, and then, its client gone (Golem cancels its router), the failure in the log `fork-failed`. The fault
//   fired if either the count or the log shows it (the log keeps the injected failure whoever wrote it): only when
//   neither does is the check void ("proves nothing"); in the log with no hand-off, the router kept it itself;
// - WP-6: WP-2's run, so failed: the count seen during the run, every element and the end, the failure in the log;
// An end that is not an element (`{"interrupted":true}`) is named as such ("the call ended before its producer did"),
// ahead of a reader's timeout waiting for more;
// - WP-static: `wakeProducer` (src/shem-golem.ts) makes no host call to complete a promise (`Agents.Promises.complete`,
//   which holds its caller's instance), and wakes a function's worker through the sender's `complete`; with its mutant
//   `worker-wake-in-router` (the completion back in the router), which must fail it. Offline: `--static`.
//
// Live mutants (receipt-retention-mutants.mjs), each judged on the actor's path and the function's: `wake-inline` (the
// wake awaited on the poll path again: WP-1 and WP-2 end interrupted before their producer), `room-offered-once` (a
// wait answered `room` once, as before: WP-3 and WP-4 never end), `fork-failed-held` (the touch's failure written by
// the router at once: WP-5 and WP-6 find it in the log with no hand-off), `held-failure-dropped` (the failure said, counted, never handed off: WP-5 and WP-6 find no entry).
//   node scripts/wake-paths.mjs <run> [WP-1,...]  |  node scripts/wake-paths.mjs --static [--mutants]
// Prints `ok - <name>` or `not ok - <name>: ...` for each; exits non-zero on any failure.
// (its Golem CLI children name the harness's server, never a default one: env.mjs, own-server-check.mjs)
import "./env.mjs"
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { request as httpRequest } from "node:http"

const HOLD = 15_000, BOUND = 170_000, SIZE = 1_000_000, FIRST = 10, MORE = 3, TURNS = 3, RUN_N = 12
let failed = false
const ok = (name) => console.log(`ok - ${name}`)
const notOk = (name, why) => { failed = true; console.log(`not ok - ${name}: ${why}`) }

// --- WP-static
/** What WP-static finds wrong with src/shem-golem.ts's text: undefined if nothing. */
const staticWrong = (text) => {
  const at = text.indexOf("const wakeProducer = ")
  if (at < 0) return "no wakeProducer"
  const body = text.slice(at, text.indexOf("\n  /**", at))
  if (body.includes("Agents.Promises.complete")) return "wakeProducer completes a promise itself, a host call that holds the router's instance"
  if (!body.includes("c.complete({ promise")) return "wakeProducer does not wake a function's worker through the sender's `complete`"
  return undefined
}
if (process.argv[2] === "--static") {
  const text = readFileSync(new URL("../src/shem-golem.ts", import.meta.url), "utf8")
  const wrong = staticWrong(text)
  if (wrong === undefined) ok("WP-static wakeProducer makes no promise completion of its own: the sender completes it"); else notOk("WP-static", wrong)
  if (process.argv.includes("--mutants") && wrong === undefined) {
    const from = "(c: any) => c.complete({ promise, value: JSON.stringify(read) })"
    if (text.split(from).length !== 2) notOk("WP-static mutant worker-wake-in-router", "the sender's complete is not found once")
    else {
      const m = text.replace(from, "(_c: any) => Effect.as(Agents.Promises.complete(fromJson(promise) as never, bytes(JSON.stringify(read))), \"\")")
      staticWrong(m) !== undefined ? ok("WP-static mutant worker-wake-in-router caught") : notOk("WP-static mutant worker-wake-in-router", "not caught")
    }
  }
  process.exit(failed ? 1 : 0)
}

const { need } = await import("./env.mjs")
const run = Number(process.argv[2]) * 10 + 5
if (!Number.isFinite(run)) { console.log(`not ok - wake-paths: its run is a number (test.sh's), not ${process.argv[2]}`); process.exit(1) }
const only = process.argv[3]?.split(",")
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const base = `${http}/shem`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** A method of a Shem agent, through Golem's CLI, its result as JSON. */
const invoke = (agent, ...args) => new Promise((resolve, reject) => {
  execFile("golem", ["agent", "invoke", "-L", "--format", "json", agent, ...args], { encoding: "utf8", maxBuffer: 1 << 24, timeout: 60_000 }, (e, out, err) => {
    const line = out?.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
    if (e || line === undefined) reject(new Error(`${agent} ${args.join(" ")}: ${String(err || e || out).replace(/\s+/g, " ").slice(-400)}`))
    else resolve(JSON.parse(JSON.parse(line).resultJson.value.value))
  })
})
const tap = `ShemHbtap(${JSON.stringify(`arg:${JSON.stringify({ run })}`)})`
/** A tally's total, through the router (its answer's number, as outside-retry.mjs reads it). */
const total = async (name) => {
  const r = await fetch(`${base}/hbtally/${encodeURIComponent(`arg:${JSON.stringify({ name })}`)}/total`, { method: "POST", body: "", signal: AbortSignal.timeout(60_000) })
  const t = await r.text()
  const n = Number(/(-?\d+)/.exec(t)?.[1])
  if (r.status !== 200 || !Number.isFinite(n)) throw new Error(`the tally ${name}: ${r.status} ${t.slice(0, 200)}`)
  return n
}
/** The NDJSON lines of a response's body text. */
const linesOf = (text) => text.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l))
/** What is wrong with a stream's lines: `n` elements of `size` characters each and then the end `{ result }`. */
const streamWrong = (lines, n, size, result) => {
  const elements = lines.filter((o) => "element" in o)
  const last = lines.at(-1)
  // (an end other than its result, interrupted or Unavailable: the call fenced, its router taken for gone)
  if (last !== undefined && !("element" in last) && !("result" in last)) return `the call ended before its producer did, after ${elements.length} elements: ${JSON.stringify(last).slice(0, 400)}`
  if (elements.length !== n || elements.some((e) => String(e.element).length !== size)) return `${elements.length} elements of ${n} (sizes ${[...new Set(elements.map((e) => String(e.element).length))].join(",")}); its last line ${JSON.stringify(last)?.slice(0, 400)}`
  if (JSON.stringify(last) !== JSON.stringify({ result })) return `its end is ${JSON.stringify(last)?.slice(0, 400)}, not ${JSON.stringify({ result })}`
  return undefined
}

/** A router's call and its inbox (a slot of a pool inbox, decision 591), from the trace it sends with its answer (as
 *  leases.mjs reads it). */
const tracedCall = (headers) => {
  for (const [st] of JSON.parse(headers["x-shem-trace"] ?? "[]")) {
    const sent = /invoke: sent \((\S+), in (pool-3-\d+)~[^~]+~\d+~\d+~\S+\)/.exec(st)
    if (sent) return { call: sent[1], inbox: sent[2] }
  }
  throw new Error(`no call in the trace: ${headers["x-shem-trace"]}`)
}
/** The handle its router's first poll names (`poll: of <handle>`), in the trace it sends with its answer: the call's
 *  slot of its pool inbox, which its inbox (`inbox`) and call (`call`) are read from, and which a router's injected
 *  touch failure names. */
const slotHandle = (headers) => {
  for (const [st] of JSON.parse(headers["x-shem-trace"] ?? "[]")) {
    const of = /^poll: of ((pool-3-\d+)~[^~]+~\d+~\d+~(.+))$/.exec(st)
    if (of) return { handle: of[1], inbox: of[2], call: of[3] }
  }
  return undefined
}
/** What a call's inbox holds of it (`held`), through the CLI. */
const heldOf = (inbox, call) => invoke(`ShemInbox(${JSON.stringify(inbox)})`, "held", JSON.stringify(call))
/** The log `fork-failed` holds an entry naming `handle`, within 60 s. */
const loggedWrong = async (handle) => {
  const until = Date.now() + 60_000
  for (;;) {
    const log = await fetch(`${base}/~log/fork-failed`, { method: "POST", signal: AbortSignal.timeout(60_000) }).then((x) => x.text())
    if (log.includes(`touch of ${handle} `)) return undefined
    if (Date.now() > until) return `the touch's failure is not in the log fork-failed 60 s after it: ${log.slice(0, 400)}`
    await sleep(1000)
  }
}
/** What is wrong with a touch failure's keeping (WP-5, WP-6), from the failures its router handed off to its sender
 *  (`failed`, the inbox's count) and the log `fork-failed` (`logged`, `loggedWrong`'s answer: undefined if the
 *  injected failure is there, whoever wrote it). The fault fired if either shows it; only if neither does is the
 *  check void. Kept but not handed off: the router wrote it itself, while it held the call. */
// (the void case quotes neither defect's words, so no judge counts a run that proved nothing as caught: the log's own
// text, `loggedWrong`'s "is not in the log fork-failed", is held-failure-dropped's)
const failureWrong = (failed, logged, held) => failed < 1 && logged !== undefined ? `neither a hand-off nor the log fork-failed shows the injected failure (${held}; the log has no entry for it): the fault did not fire, the check proves nothing`
  : logged !== undefined ? logged
  : failed < 1 ? `the failure is in the log fork-failed, but its router handed off none to its sender (${held}): the router kept it itself, while it held the call`
  : undefined
/** `bigemit` through the router, with `headers`, its call's inbox read as it runs until it says its router has handed
 *  off a failure (`failed`): the whole answer, and the most `failed` seen. */
const emitWatched = async (headers) => {
  const t0 = Date.now()
  try {
    const r = await fetch(`${base}/fn/bigemit`, { method: "POST", body: JSON.stringify({ size: SIZE, count: RUN_N }), headers: { "content-type": "application/json", accept: "application/x-ndjson", ...headers }, signal: AbortSignal.timeout(BOUND) })
    const slot = slotHandle(Object.fromEntries(r.headers))
    if (slot === undefined) throw new Error(`no poll in the trace: ${r.headers.get("x-shem-trace")}`)
    let done = false, failed = 0
    const text = r.text().finally(() => { done = true })
    while (!done && failed === 0) {
      const h = await heldOf(slot.inbox, slot.call).catch(() => null)
      if (h?.failed !== undefined) failed = h.failed
      else await sleep(500)
    }
    return { status: r.status, lines: linesOf(await text), ms: Date.now() - t0, failed, slot }
  } catch (e) { return { status: 0, lines: [], ms: Date.now() - t0, error: String(e) } }
}
/** hbtap's `pour` through the router, with `headers`: its first turn, then `TURNS` turns of `MORE` elements, each sent
 *  once the tap is seen to keep the one before waiting or applied; the answer read as it comes. A pour never ends (it
 *  answers what it receives, its request's body kept open), so once every element is in, or a line that is not one,
 *  the call's inbox is asked what it holds of the call (`held`): a call fenced at any point is kept fenced
 *  (`keptUntil`), so the read fails a fenced call at once, with no wait for its end. Then the request is closed. */
const pour = async (name, headers) => {
  const u = new URL(`${base}/hbtap/${encodeURIComponent(`arg:${JSON.stringify({ run })}`)}/pour`)
  const req = httpRequest({ host: u.hostname, port: Number(u.port || 80), method: "POST", path: u.pathname, headers: { "content-type": "application/x-ndjson", ...headers } })
  const t0 = Date.now()
  let status = 0, text = ""
  let call, slot
  req.on("response", (r) => {
    status = r.statusCode
    slot = slotHandle(r.headers)
    try { call = tracedCall(r.headers) } catch (e) { call = { error: String(e) } }
    r.setEncoding("utf8"); r.on("data", (d) => { text += d })
  })
  req.on("error", () => {})
  const whole = () => linesOf(text.slice(0, text.lastIndexOf("\n") + 1))
  const cut = setTimeout(() => req.destroy(new Error(`no end within ${BOUND} ms`)), BOUND)
  // (each of the harness's own waits bounded by the check's: a wait that outlives it is the check's failure, not a hang)
  const due = () => { if (Date.now() - t0 > BOUND) throw new Error(`no end within ${BOUND} ms`) }
  let waited = 0
  try {
    req.write(JSON.stringify({ argument: { name, first: FIRST, size: SIZE } }) + "\n")
    for (let t = 0; t < TURNS; t++) {
      // (the turn before applied, then this one sent; seen waiting, `waiting`, unless it is applied first)
      for (;;) { if ((await total(name)) === FIRST + MORE * t) break; due(); await sleep(200) }
      req.write(JSON.stringify({ element: { count: MORE, size: SIZE } }) + "\n")
      for (;;) {
        if ((await invoke(tap, "waiting")).parked > 0) { waited++; break }
        if ((await total(name)) === FIRST + MORE * (t + 1)) break
        due(); await sleep(200)
      }
    }
    for (;;) {
      const lines = whole()
      if (lines.filter((o) => "element" in o).length >= FIRST + MORE * TURNS || lines.some((o) => !("element" in o))) break
      due(); await sleep(200)
    }
    const ms = Date.now() - t0
    if (call?.error !== undefined) throw new Error(call.error)
    const held = await invoke(`ShemInbox(${JSON.stringify(call.inbox)})`, "held", JSON.stringify(call.call))
    return { status, lines: whole(), ms, waited, held, slot }
  } catch (e) {
    return { status, lines: whole(), ms: Date.now() - t0, waited, error: String(e) }
  } finally { clearTimeout(cut); req.destroy() }
}
/** `bigemit` through the router, with `headers`: the whole answer, read as it comes. */
const emit = async (headers) => {
  const t0 = Date.now()
  try {
    const r = await fetch(`${base}/fn/bigemit`, { method: "POST", body: JSON.stringify({ size: SIZE, count: RUN_N }), headers: { "content-type": "application/json", accept: "application/x-ndjson", ...headers }, signal: AbortSignal.timeout(BOUND) })
    const text = await r.text()
    return { status: r.status, lines: linesOf(text), ms: Date.now() - t0 }
  } catch (e) { return { status: 0, lines: [], ms: Date.now() - t0, error: String(e) } }
}
const check = async (name, body) => {
  if (only !== undefined && !only.some((o) => name.startsWith(`${o} `))) return
  try { const why = await body(); if (why === undefined) ok(name); else notOk(name, why) } catch (e) { notOk(name, `harness: ${e?.stack ?? e}`) }
}
// (a line that is not an element, an end such as `{"interrupted":true}`, is the defect it names, ahead of the reader's
// wait for more that it then timed out of: wake-inline's WP-1 ended interrupted, then read nothing to the bound)
const pourWrong = (got, name) => got.lines.some((o) => !("element" in o)) ? pouredWrong(got.lines, got.held)
  : got.error !== undefined ? `the call did not end within ${BOUND} ms (${got.error}); ${got.lines.length} lines; its last ${JSON.stringify(got.lines.at(-1))?.slice(0, 300)}`
  : got.status !== 200 ? `answered ${got.status}` : got.waited === 0 ? `no turn was seen to wait for room (the check proves nothing)` : pouredWrong(got.lines, got.held)
/** What is wrong with a pour's lines and its call's state after them: every element of its turns and nothing else (a
 *  pour does not end), and its call still held by its inbox, never fenced. */
const pouredWrong = (lines, held) => {
  const elements = lines.filter((o) => "element" in o), other = lines.find((o) => !("element" in o))
  if (other !== undefined) return `the call ended before its producer did, after ${elements.length} elements: ${JSON.stringify(other).slice(0, 400)}`
  const n = FIRST + MORE * TURNS
  if (elements.length !== n || elements.some((e) => String(e.element).length !== SIZE)) return `${elements.length} elements of ${n} (sizes ${[...new Set(elements.map((e) => String(e.element).length))].join(",")})`
  if (held === null || held === undefined) return `the call's inbox no longer holds the call after its last element`
  if (held.fenced === true || held.keptUntil !== undefined) return `the call was fenced: ${JSON.stringify(held).slice(0, 400)}`
  return undefined
}
const emitWrong = (got) => got.error !== undefined ? `the call did not end within ${BOUND} ms (${got.error})`
  : got.status !== 200 ? `answered ${got.status}` : streamWrong(got.lines, RUN_N, SIZE, RUN_N)

await check(`WP-1 an actor's turns streamed through a router whose every wake of its actor is held ${HOLD / 1000} s: every element, the call never ended`, async () => {
  const got = await pour(`wp1-${run}`, { "x-shem-test-wake-hold": String(HOLD) })
  console.log(`# wake-paths: WP-1 answered after ${got.ms} ms, ${got.waited} turns seen waiting`)
  return pourWrong(got)
})
await check(`WP-2 a function's run streamed through a router whose every wake of its worker is held ${HOLD / 1000} s: every element and the end`, async () => {
  const got = await emit({ "x-shem-test-wake-hold": String(HOLD) })
  console.log(`# wake-paths: WP-2 answered after ${got.ms} ms`)
  return emitWrong(got)
})
await check(`WP-3 an actor's turns streamed through a router whose first wake's send fails: every element within ${BOUND / 1000} s, the call never ended`, async () => {
  const got = await pour(`wp3-${run}`, { "x-shem-test-wake-fail-once": "1" })
  console.log(`# wake-paths: WP-3 answered after ${got.ms} ms, ${got.waited} turns seen waiting`)
  return pourWrong(got)
})
await check(`WP-4 a function's run streamed through a router whose first wake's send fails: every element and the end, within ${BOUND / 1000} s`, async () => {
  const got = await emit({ "x-shem-test-wake-fail-once": "1" })
  console.log(`# wake-paths: WP-4 answered after ${got.ms} ms`)
  return emitWrong(got)
})
await check(`WP-5 an actor's turns streamed through a router whose touch fails while it holds the call, its log write blocking ${HOLD / 1000} s, then its client gone: every element, the call never fenced, the failure kept`, async () => {
  const got = await pour(`wp5-${run}`, { "x-shem-test-touch-fail": String(HOLD) })
  console.log(`# wake-paths: WP-5 answered after ${got.ms} ms, ${got.waited} turns seen waiting, ${got.held?.failed ?? 0} failures handed off`)
  const wrong = pourWrong(got)
  if (wrong !== undefined) return wrong
  if (got.slot === undefined) return `no poll in the trace: its call's slot is not known`
  // (the pour closed, its client gone: the entry was handed off when the touch failed, before)
  return failureWrong(got.held?.failed ?? 0, await loggedWrong(got.slot.handle), JSON.stringify(got.held))
})
await check(`WP-6 a function's run streamed through a router whose touch fails while it holds the call, its log write blocking ${HOLD / 1000} s: every element and the end, the failure kept`, async () => {
  const got = await emitWatched({ "x-shem-test-touch-fail": String(HOLD) })
  console.log(`# wake-paths: WP-6 answered after ${got.ms} ms, ${got.failed ?? 0} failures handed off`)
  const wrong = emitWrong(got)
  if (wrong !== undefined) return wrong
  return failureWrong(got.failed ?? 0, await loggedWrong(got.slot.handle), "its inbox's held, read during the run")
})
process.exit(failed ? 1 : 0)
