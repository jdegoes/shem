// One run heard, on Golem (the rule memory, SQLite, Cluster and Cloudflare keep: a call cut off runs again from the
// start, and its caller hears one run only). A streaming function call, through the router, is cut off mid-stream:
// its worker agent crashed (`golem agent simulate-crash`) or interrupted and resumed; so is one an actor forwards, its
// worker, or the actor's own agent crashed (idle between its turns, it has nothing running to interrupt). Golem recovers an agent by replaying its oplog: what it did before (each element
// sent, the sleeps between) is replayed, not done again, and it goes on from where it was. So each call runs once and
// its caller hears each element once, in order, then the end: `paced` emits its worker's agent id, then 1..n a pause
// apart, then "done n"; `pacer.relay` forwards them.
// Each check also reads the worker's oplog through Golem's REST API when the end arrives (the worker is deleted two
// seconds after it answers): it holds exactly one method invocation (`run`), which started before the cut began and
// finished after the cut was made (each entry's timestamp: the server runs on this machine, on its clock), so the cut
// landed mid-call and the call was not run again. An interruption is in the oplog of the agent interrupted, as an
// `Interrupted` and a `Resumed` entry made during the cut (and, for the worker, inside its one invocation); a simulated
// crash leaves no entry (Golem's oplog is the same as a call never cut), so for a crash the timestamps are the evidence.
//   node scripts/rerun-once.mjs <run>
import { execFile, execFileSync } from "node:child_process"

const run = process.argv[2] ?? String(Date.now())
const base = "http://localhost:9006/shem"
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const comp = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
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
    if (r.status === 404) return null
    if (r.status !== 200) throw new Error(`reading the oplog of ${name}: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    all.push(...j.entries)
    if (!j.next || j.entries.length === 0) return all
    from = j.next.nextOplogIndex
  }
}

/** How an agent is cut off: crashed, or interrupted and resumed; with when the cut began and ended (this clock). */
const cutOff = async (how, agent) => {
  const began = Date.now()
  if (how === "crash") {
    const ok = (await cli(["agent", "simulate-crash", "-L", agent])).ok
    return { how: ok ? "crashed" : "crash refused", began, ended: Date.now(), agent }
  }
  const i = await cli(["agent", "interrupt", "-L", agent])
  await sleep(2000)
  const r = await cli(["agent", "resume", "-L", agent])
  return { how: i.ok && r.ok ? "interrupted and resumed" : `interrupt ${i.ok}, resume ${r.ok}: ${(i.text + r.text).slice(-300)}`, began, ended: Date.now(), agent }
}
/** A streaming request's NDJSON lines as they come (`body` a string or a stream). `cut(lines)` runs once, when
 *  `at(lines)` first holds; the number of elements in by the time it has resolved is kept (`seen`). When the end
 *  arrives, the worker's oplog (its id the first element) is read at once, before it is deleted. */
const stream = async (path, body, at, cut) => {
  const r = await fetch(`${base}${path}`, { method: "POST", body, ...(typeof body === "string" ? {} : { duplex: "half", headers: { "content-type": "application/x-ndjson" } }), signal: AbortSignal.timeout(120000) })
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  const lines = []
  let rest = "", cutting, entries
  const elements = () => lines.filter((l) => Object.hasOwn(l, "element")).length
  while (true) {
    const { done, value } = await reader.read()
    if (done) { if (rest !== "") lines.push({ unparsed: rest }); break }
    const parts = (rest + value).split("\n")
    rest = parts.pop()
    for (const p of parts) if (p !== "") lines.push(JSON.parse(p))
    if (cutting === undefined && at(lines)) cutting = cut(lines).then((c) => ({ ...c, seen: elements() }))
    if (entries === undefined && lines.some((l) => !Object.hasOwn(l, "element")) && /^ShemFunction\(/.test(lines[0]?.element)) entries = await oplog(lines[0].element)
  }
  return { status: r.status, lines, cut: await cutting, entries }
}
const N = 6, WAIT = 1500
/** The lines one run gives: its worker's id, 1..N, and its end, each once, in order. */
const oneRun = (lines) => {
  const elements = lines.filter((l) => Object.hasOwn(l, "element")).map((l) => l.element)
  const ends = lines.filter((l) => !Object.hasOwn(l, "element"))
  return elements.length === N + 1 && /^ShemFunction\(/.test(elements[0]) && elements.slice(1).join(",") === Array.from({ length: N }, (_, i) => String(i + 1)).join(",")
    && ends.length === 1 && ends[0].result === `done ${N}`
}
/** Cut off, once the second number has come (the call mid-stream), the agent `which` picks: the worker, or the actor. */
const midStream = (lines) => lines.filter((l) => Object.hasOwn(l, "element")).length >= 3
/** That the cut landed mid-call, and the call ran once: what is wrong, if anything. `total`: the call's elements. */
const oneCut = async (got, total) => {
  const wrong = []
  const c = got.cut
  if (c === undefined) return [`never cut (${JSON.stringify(got.lines)})`]
  if (!/^(crashed|interrupted and resumed)$/.test(c.how)) wrong.push(c.how)
  // (from the stream: elements still to come, at least two, a pause apart, when the cut had been made)
  if (c.seen > total - 2) wrong.push(`${c.seen} of ${total} elements were in when the cut was made`)
  if (got.entries === undefined) return [...wrong, "the end came with no worker's id to read the oplog of"]
  if (got.entries === null) return [...wrong, "the worker was deleted before its oplog was read"]
  const time = (e) => Date.parse(e.entry.timestamp)
  const calls = got.entries.filter((e) => e.entry.type === "AgentInvocationStarted" && e.entry.invocation?.functionInput !== undefined)
  const finished = got.entries.filter((e) => e.entry.type === "AgentInvocationFinished" && e.entry.methodName === "run")
  if (calls.length !== 1 || finished.length !== 1) wrong.push(`the worker's oplog has ${calls.length} method invocations and ${finished.length} finished runs, not one`)
  else {
    if (!(time(calls[0]) < c.began)) wrong.push(`its run started at ${calls[0].entry.timestamp}, after the cut began (${new Date(c.began).toISOString()})`)
    if (!(time(finished[0]) > c.ended)) wrong.push(`its run finished at ${finished[0].entry.timestamp}, before the cut was made (${new Date(c.ended).toISOString()})`)
  }
  if (c.how === "interrupted and resumed") {
    const cutEntries = c.agent === got.lines[0]?.element ? got.entries : await oplog(c.agent)
    const during = (cutEntries ?? []).filter((e) => (e.entry.type === "Interrupted" || e.entry.type === "Resumed") && time(e) >= c.began - 1000 && time(e) <= c.ended + 1000)
    if (during.map((e) => e.entry.type).join(",") !== "Interrupted,Resumed") wrong.push(`the oplog of ${c.agent} has no interruption and resume made during the cut: ${during.map((e) => `${e.oplogIndex} ${e.entry.type}`).join(", ") || "none"}`)
    else if (cutEntries === got.entries && calls.length === 1 && finished.length === 1 && !during.every((e) => e.oplogIndex > calls[0].oplogIndex && e.oplogIndex < finished[0].oplogIndex))
      wrong.push(`the worker's interruption is not inside its one invocation (${calls[0].oplogIndex} to ${finished[0].oplogIndex}): ${during.map((e) => e.oplogIndex).join(", ")}`)
  }
  return wrong
}

for (const how of ["crash", "interrupt"]) {
  await check(`fn-cut-once-${how}`, async () => {
    const got = await stream("/fn/paced", JSON.stringify({ n: N, wait: WAIT }), midStream, (lines) => cutOff(how, lines[0].element))
    const wrong = [...(oneRun(got.lines) ? [] : [`lines: ${JSON.stringify(got.lines)}`]), ...await oneCut(got, N + 1)]
    if (got.status !== 200 || wrong.length > 0) throw new Error(`${got.status}: ${wrong.join("; ")}`)
  })
  // (a function that receives: its input, sent a number every 1.5 s, cut off after the second number's answer; it
  // must neither lose nor repeat any of what it was sent)
  await check(`fn-input-cut-once-${how}`, async () => {
    const sent = [1, 2, 3, 4, 5, 0]
    const body = new ReadableStream({
      async pull(c) {
        const n = sent.shift()
        if (n === undefined) { c.close(); return }
        if (n !== 1) await sleep(WAIT)
        c.enqueue(new TextEncoder().encode(`${JSON.stringify({ element: n })}\n`))
      }
    })
    const got = await stream("/fn/pacedin", body, (lines) => lines.length >= 2, (lines) => cutOff(how, lines[0].element))
    const l = got.lines
    const ok = l.length === 6 && /^ShemFunction\(/.test(l[0].element) && l.slice(1, 5).map((x) => x.element).join(",") === "3,6,10,15" && l[5].result === 15
    const wrong = [...(ok ? [] : [`lines: ${JSON.stringify(l)}`]), ...await oneCut(got, 5)]
    if (got.status !== 200 || wrong.length > 0) throw new Error(`${got.status}: ${wrong.join("; ")}`)
  })
  // (an actor's agent is idle between its turns, as `deliver` never blocks: interrupting it mid-call finds nothing
  // running and does nothing, no oplog entry and its status Idle, so only a crash cuts it, dropping its instance, which
  // Golem recovers from its oplog at its next turn)
  for (const which of how === "crash" ? ["worker", "actor"] : ["worker"]) {
    await check(`actor-fn-cut-once-${how}-${which}`, async () => {
      const key = `arg:{"run":"${run}-${how}-${which}"}`
      const actor = `ShemPacer("${key.replace(/"/g, '\\"')}")`
      const got = await stream(`/pacer/${encodeURIComponent(key)}/relay`, JSON.stringify({ n: N, wait: WAIT }), midStream, (lines) => cutOff(how, which === "worker" ? lines[0].element : actor))
      const wrong = [...(oneRun(got.lines) ? [] : [`lines: ${JSON.stringify(got.lines)}`]), ...await oneCut(got, N + 1)]
      if (got.status !== 200 || wrong.length > 0) throw new Error(`${got.status}: ${wrong.join("; ")}`)
    })
  }
}
process.exit(failed ? 1 : 0)
