// One run heard, on Golem (the rule memory, SQLite, Cluster and Cloudflare keep: a call cut off runs again from the
// start, and its caller hears one run only). A streaming function call, through the router, is cut off mid-stream:
// its worker agent, or the agent of an actor that forwards it, is interrupted (`golem agent interrupt`) while it
// computes (src/app.ts, `spinning`: about 3 s with no host call) and resumed. Golem recovers an interrupted agent by
// replaying its oplog: what it did before (each element sent, the sleeps between) is replayed, not done again, and it
// goes on from where it was. So each call runs once and its caller hears each element once, in order, then the end:
// `paced` emits its worker's agent id, then 1..n a pause apart, then "done n"; `pacer.relay` forwards them.
// Each check proves the cut from Golem's own records: the agent was seen running (its status, through the REST API)
// when it was interrupted, and its oplog has an `Interrupted` and a `Resumed` entry made during the cut, inside one
// invocation (its worker's one `run`; an actor's turn, a `deliver` not finished before the interruption). The resume
// is the test's, or Golem's own when a pending invocation wakes the agent first (the test's is then refused: the agent
// is running again). When the worker is the agent cut, it also reads the worker's oplog when the end arrives: the worker
// is pooled and reused, never deleted (decision 598), so its oplog holds other calls too, and only this call's is
// judged, found by the handle the worker's claim slot held while it ran (read before the cut; scripts/call-judges.mjs's
// oneRunOf, with its mutants): exactly one invocation names it, which started before the cut began and finished after
// the cut was made (each entry's timestamp: the server runs on this machine, on its clock), with the cut's interruption
// and resume inside it, so the call was not run again.
// A crash is not one of the cuts: on Golem 1.6.1 (not re-tried on 1.6.4, whose binary still has the message below) `golem agent simulate-crash` is ignored for an agent that is idle
// (the server logs "Attempted interrupting worker which is idle"; Golem's `interrupt_decision`), as a worker between
// its elements and an actor between its turns were, and an actor crashed while it computed (no host call) finished
// that turn on schedule, none of the server's agent-stop counters moved. A crash stops an agent waiting on a host call
// inside an invocation (trigger-at.mjs), but none here waits so at a point the stream can name, and its oplog records
// no crash either way. An interruption is the cut Golem records.
//   node scripts/rerun-once.mjs <run>
// SHEM_GOLEM_HTTP (required, as SHEM_GOLEM_API_URL is: scripts/env.mjs), SHEM_GOLEM_API_URL and SHEM_GOLEM_DEPLOY_ARGS (default -L) point it
// at another server.
import { need } from "./env.mjs"
import { execFile, execFileSync } from "node:child_process"
import { items } from "./oplog-items.mjs"
import { agentGone } from "../src/oplog-page.ts"
import { slotOf, workerSlot } from "./pool-slots.mjs"
import { oneRunOf } from "./call-judges.mjs"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const comp = execFileSync("golem", ["component", "get", ...where, "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const main = JSON.parse(comp.slice(comp.indexOf("{"))).componentId
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const cli = (args) => new Promise((resolve) => execFile("golem", args, { encoding: "utf8", timeout: 60_000 }, (e, out, err) => resolve({ ok: !e, text: `${out}${err}` })))
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
/** An agent's whole oplog, through the REST API (`null` if the agent is gone). */
const oplog = async (name) => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(name)}/oplog?count=100&from=${from}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })
    const text = r.status === 200 ? undefined : await r.text()
    // (gone: 404, or 400 "does not exist", which Golem answers for an agent deleted)
    if (r.status !== 200 && agentGone(r.status, text)) return null
    if (r.status !== 200) throw new Error(`reading the oplog of ${name}: ${r.status} ${text.slice(0, 200)}`)
    const j = await r.json()
    all.push(...items(j.entries))
    if (!j.next || j.entries.length === 0) return all
    from = j.next.nextOplogIndex
  }
}
/** Whether `agent` is seen running (its status through the REST API, looked at every 50 ms) within 10 s. */
const seenRunning = async (agent) => {
  for (const until = Date.now() + 10_000; Date.now() < until; await sleep(50)) {
    const m = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(agent)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })
    if (m.status === 200 && (await m.json()).status === "Running") return true
  }
  return false
}
/** An agent interrupted, once it is seen running (in its spin), and resumed 2 s later (or already resumed by Golem);
 *  with whether it was seen running, and when the cut began and ended (this clock). */
// (`seen`: the elements in at the interrupt itself, `elementsNow()` read as it is sent: the cut's timing is that of the
// cut made, not of the cut's end, 2 s and a resume later, nor of a poll that stalled under load)
// (a pooled worker's call's handle, from its claim slot read while the call runs, before the cut: the worker is reused,
// so its oplog is read for that call only, scripts/call-judges.mjs's oneRunOf; decision 598)
const cutOff = async (agent, elementsNow = () => undefined) => {
  const running = await seenRunning(agent)
  let handle, handleWhy
  if (isWorker(agent)) {
    try { handle = (await workerSlot(agent))?.call?.handle; if (handle === undefined) handleWhy = `${agent}'s claim slot held no call while it ran` }
    catch (e) { handleWhy = `${agent}'s claim slot not read: ${String(e?.message ?? e).split("\n")[0]}` }
  }
  const began = Date.now(), seen = elementsNow()
  const i = await cli(["agent", "interrupt", ...where, agent])
  await sleep(2000)
  const r = await cli(["agent", "resume", ...where, agent])
  const resumed = r.ok || /is not suspended, interrupted, idle, or retrying/.test(r.text)
  return { how: i.ok && resumed ? "interrupted and resumed" : `interrupt ${i.ok}, resume ${r.ok}: ${(i.text + r.text).slice(-300)}`, running, began, ended: Date.now(), agent, seen, handle, handleWhy }
}
const isWorker = (agent) => { try { slotOf(agent); return true } catch { return false } }
/** A streaming request's NDJSON lines as they come (`body` a string or a stream). `cut(lines)` runs once, when
 *  `at(lines)` first holds; the number of elements in by the time it has resolved is kept (`seen`). When the end
 *  arrives, the worker's oplog (its id the first element) is read at once, before it is deleted. */
const stream = async (path, body, at, cut) => {
  const r = await fetch(`${base}${path}`, { method: "POST", body, ...(typeof body === "string" ? {} : { duplex: "half", headers: { "content-type": "application/x-ndjson" } }), signal: ownSignal(120000, routeOwn(`${base}${path}`)) })
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  const lines = []
  let rest = "", cutting, entries, endReadAt
  const elements = () => lines.filter((l) => Object.hasOwn(l, "element")).length
  while (true) {
    const { done, value } = await reader.read()
    if (done) { if (rest !== "") lines.push({ unparsed: rest }); break }
    const parts = (rest + value).split("\n")
    rest = parts.pop()
    for (const p of parts) if (p !== "") lines.push(JSON.parse(p))
    if (cutting === undefined && at(lines)) cutting = cut(lines, elements).then((c) => ({ ...c, seen: c.seen ?? elements() }))
    // (a read that fails is kept, not thrown: it is the check's only when the worker is the agent cut. An actor cut holds
    // the end back until the worker is being deleted, and Golem answered a read made during that deletion 500, "is
    // unreadable: missing oplog entries in range [36..=36]", not 404, on a busy machine, 2026-12-14: README, Test)
    if (entries === undefined && lines.some((l) => !Object.hasOwn(l, "element")) && /^ShemFunction\(/.test(lines[0]?.element))
    { endReadAt = Date.now(); entries = await oplog(lines[0].element).catch((e) => ({ unread: String(e?.message ?? e) })) }
  }
  return { status: r.status, lines, cut: await cutting, entries, endReadAt }
}
const WAIT = 1500
/** The lines one run of `paced` gives: its worker's id, 1..n, and its end, each once, in order. */
const oneRun = (lines, n) => {
  const elements = lines.filter((l) => Object.hasOwn(l, "element")).map((l) => l.element)
  const ends = lines.filter((l) => !Object.hasOwn(l, "element"))
  return elements.length === n + 1 && /^ShemFunction\(/.test(elements[0]) && elements.slice(1).join(",") === Array.from({ length: n }, (_, i) => String(i + 1)).join(",")
    && ends.length === 1 && ends[0].result === `done ${n}`
}
/** Elements in so far. */
const elementsIn = (lines) => lines.filter((l) => Object.hasOwn(l, "element")).length
/** That the cut landed mid-call, while the agent ran, and the call ran once: what is wrong, if anything. `total`: the
 *  call's elements. */
/** How long after the end's read the worker's run may take to finish (its invocation returns after it sends the end). */
const FINISH_WITHIN = 5000
const unfinished = (w) => / has not finished, though its end was heard$/.test(w)
const oneCut = async (got, total) => {
  const wrong = []
  const c = got.cut
  if (c === undefined) return [`never cut (${JSON.stringify(got.lines)})`]
  if (c.how !== "interrupted and resumed") wrong.push(c.how)
  if (!c.running) wrong.push(`${c.agent} was never seen running (in its spin) before the cut`)
  // (from the stream: elements still to come, at least two, a pause apart, when the cut had been made)
  if (c.seen > total - 2) wrong.push(`${c.seen} of ${total} elements were in when the cut was made`)
  const worker = c.agent === got.lines[0]?.element
  if (got.entries === undefined) return [...wrong, "the end came with no worker's id to read the oplog of"]
  // (the worker's oplog, when the worker was the agent cut: a pooled worker, never deleted (decision 598), so the end's
  // read finds it; only its call's invocation is judged, by the handle its claim slot held while it ran)
  if (worker) {
    if (c.handleWhy) return [...wrong, c.handleWhy]
    if (got.entries === null) return [...wrong, `${c.agent} is gone at the end's read, and a pooled worker is never deleted (decision 598)`]
    if (got.entries?.unread !== undefined) return [...wrong, got.entries.unread]
    // (the worker sends the call's end and then returns from its invocation, so the finish may follow the end's read:
    // read again, every 250 ms, until the run has finished or FINISH_WITHIN has passed since the end's read; one still
    // unfinished then fails by name. Before: judged at the end's read alone, which failed a run that finished 24 ms
    // later, 2026-12-23 (ticket 32's landing))
    let judged = oneRunOf(got.entries, c.handle, c, c.agent)
    for (const by = got.endReadAt + FINISH_WITHIN; judged.some(unfinished) && Date.now() < by; ) {
      await sleep(250)
      const again = await oplog(c.agent).catch(() => undefined)
      if (again) judged = oneRunOf(again, c.handle, c, c.agent)
    }
    return [...wrong, ...judged.map((w) => unfinished(w) ? `${w}, nor within ${FINISH_WITHIN} ms of it` : w)]
  }
  // (an interruption and a resume, made during the cut, inside one invocation of the agent cut: its worker's one `run`,
  // or an actor's turn, a `deliver` not finished before the interruption)
  const time = (e) => Date.parse(e.entry.timestamp)
  const cutEntries = await oplog(c.agent) ?? []
  const during = cutEntries.filter((e) => (e.entry.type === "Interrupted" || e.entry.type === "Resumed") && time(e) >= c.began - 1000 && time(e) <= c.ended + 1000)
  const started = cutEntries.filter((e) => e.entry.type === "AgentInvocationStarted" && e.oplogIndex < (during[0]?.oplogIndex ?? -1)).pop()
  const endedBefore = cutEntries.some((e) => e.entry.type === "AgentInvocationFinished" && e.oplogIndex > (started?.oplogIndex ?? Infinity) && e.oplogIndex < (during[0]?.oplogIndex ?? -1))
  if (during.map((e) => e.entry.type).join(",") !== "Interrupted,Resumed") wrong.push(`the oplog of ${c.agent} has no interruption and resume made during the cut: ${during.map((e) => `${e.oplogIndex} ${e.entry.type}`).join(", ") || "none"}`)
  else if (started === undefined || endedBefore) wrong.push(`the interruption of ${c.agent} (${during[0].oplogIndex}) is not inside an invocation of it`)
  return wrong
}
/** A cut trial, run again (at most `CUT_TRIES` in all) when its cut came too late to land mid-call, at its interrupt
 *  (`late`: elements in when the interrupt was sent, the machine's stall before it, not Shem's doing): such a trial
 *  shows nothing; any other failure fails at once, and a cut that came too late every time fails too. */
const CUT_TRIES = 3
const late = (w) => / elements were in when the cut was made$/.test(w)
const trials = async (name, trial) => {
  for (let k = 1; ; k++) {
    const { status, wrong } = await trial()
    if (status === 200 && wrong.length === 0) return
    if (status === 200 && wrong.length > 0 && wrong.every(late) && k < CUT_TRIES) { console.log(`# ${name}: try ${k}: the cut came too late (${wrong.join("; ")}): again`); continue }
    throw new Error(`${status}: ${wrong.join("; ")}${k > 1 ? ` (try ${k})` : ""}`)
  }
}
const actorOf = (key) => `ShemPacer("${key.replace(/"/g, '\\"')}")`

// (a function's worker, interrupted in the spin before its element 4)
await check("fn-cut-once-interrupt", () => trials("fn-cut-once-interrupt", async () => {
  const got = await stream("/fn/paced", JSON.stringify({ n: 7, wait: WAIT }), (lines) => elementsIn(lines) >= 4, (lines, now) => cutOff(lines[0].element, now))
  return { status: got.status, wrong: [...(oneRun(got.lines, 7) ? [] : [`lines: ${JSON.stringify(got.lines)}`]), ...await oneCut(got, 8)] }
}))
// (a function that receives: its input, sent a number every 1.5 s, interrupted in the spin on the number 3; it must
// neither lose nor repeat any of what it was sent)
await check("fn-input-cut-once-interrupt", () => trials("fn-input-cut-once-interrupt", async () => {
  const sent = [1, 2, 3, 4, 5, 0]
  const body = new ReadableStream({
    async pull(c) {
      const n = sent.shift()
      if (n === undefined) { c.close(); return }
      if (n !== 1) await sleep(WAIT)
      c.enqueue(new TextEncoder().encode(`${JSON.stringify({ element: n })}\n`))
    }
  })
  const got = await stream("/fn/pacedin", body, (lines) => lines.length >= 2, (lines, now) => cutOff(lines[0].element, now))
  const l = got.lines
  const ok = l.length === 6 && /^ShemFunction\(/.test(l[0].element) && l.slice(1, 5).map((x) => x.element).join(",") === "3,6,10,15" && l[5].result === 15
  return { status: got.status, wrong: [...(ok ? [] : [`lines: ${JSON.stringify(l)}`]), ...await oneCut(got, 5)] }
}))
// (a call an actor forwards: its worker interrupted in the spin before element 4 (a call of 7), or the actor's agent
// in the turn that spins on the element "8" (a call of 9))
for (const which of ["worker", "actor"]) {
  await check(`actor-fn-cut-once-interrupt-${which}`, () => trials(`actor-fn-cut-once-interrupt-${which}`, async () => {
    const n = which === "worker" ? 7 : 9
    const key = `arg:{"run":"${run}-interrupt-${which}"}`
    const got = await stream(`/pacer/${encodeURIComponent(key)}/relay`, JSON.stringify({ n, wait: WAIT }),
      (lines) => elementsIn(lines) >= (which === "worker" ? 4 : 8), (lines, now) => cutOff(which === "worker" ? lines[0].element : actorOf(key), now))
    return { status: got.status, wrong: [...(oneRun(got.lines, n) ? [] : [`lines: ${JSON.stringify(got.lines)}`]), ...await oneCut(got, n + 1)] }
  }))
}
process.exit(failed ? 1 : 0)
