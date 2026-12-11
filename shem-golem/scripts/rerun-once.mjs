// One run heard, on Golem (the rule memory, SQLite, Cluster and Cloudflare keep: a call cut off runs again from the
// start, and its caller hears one run only). A streaming function call, through the router, is cut off mid-stream:
// its worker agent crashed (`golem agent simulate-crash`) or interrupted and resumed; so is one an actor forwards, its
// worker or the actor's own agent. Golem recovers an agent by replaying its oplog: what it did before (each element
// sent, the sleeps between) is replayed, not done again, and it goes on from where it was. So each call runs once and
// its caller hears each element once, in order, then the end: `paced` emits its worker's agent id, then 1..n a pause
// apart, then "done n"; `pacer.relay` forwards them.
//   node scripts/rerun-once.mjs <run>
import { execFile } from "node:child_process"

const run = process.argv[2] ?? String(Date.now())
const base = "http://localhost:9006/shem"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const cli = (args) => new Promise((resolve) => execFile("golem", args, { encoding: "utf8" }, (e, out, err) => resolve({ ok: !e, text: `${out}${err}` })))
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}

/** A streaming request's NDJSON lines as they come; `cut(lines)` is run once, when `at(lines)` first holds. */
const stream = async (path, body, at, cut) => {
  const r = await fetch(`${base}${path}`, { method: "POST", body, signal: AbortSignal.timeout(120000) })
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  const lines = []
  let rest = "", cutting
  while (true) {
    const { done, value } = await reader.read()
    if (done) { if (rest !== "") lines.push({ unparsed: rest }); break }
    const parts = (rest + value).split("\n")
    rest = parts.pop()
    for (const p of parts) if (p !== "") lines.push(JSON.parse(p))
    if (cutting === undefined && at(lines)) cutting = cut(lines)
  }
  return { status: r.status, lines, how: await cutting }
}
/** How an agent is cut off: crashed, or interrupted and resumed. */
const cutOff = async (how, agent) => {
  if (how === "crash") return (await cli(["agent", "simulate-crash", "-L", agent])).ok ? "crashed" : "crash refused"
  const i = await cli(["agent", "interrupt", "-L", agent])
  await sleep(2000)
  const r = await cli(["agent", "resume", "-L", agent])
  return i.ok && r.ok ? "interrupted and resumed" : `interrupt ${i.ok}, resume ${r.ok}: ${(i.text + r.text).slice(-300)}`
}
const N = 6, WAIT = 1500
/** The lines one run gives: its worker's id, 1..N, and its end, each once, in order. */
const oneRun = (lines) => {
  const elements = lines.filter((l) => Object.hasOwn(l, "element")).map((l) => l.element)
  const ends = lines.filter((l) => !Object.hasOwn(l, "element"))
  const ok = elements.length === N + 1 && /^ShemFunction\(/.test(elements[0]) && elements.slice(1).join(",") === Array.from({ length: N }, (_, i) => String(i + 1)).join(",")
    && ends.length === 1 && ends[0].result === `done ${N}`
  return { ok, worker: elements[0], text: JSON.stringify(lines) }
}
/** Cut off, once the second number has come (the call mid-stream), the agent `which` picks: the worker, or the actor. */
const midStream = (lines) => lines.filter((l) => Object.hasOwn(l, "element")).length >= 3

for (const how of ["crash", "interrupt"]) {
  await check(`fn-cut-once-${how}`, async () => {
    const got = await stream("/fn/paced", JSON.stringify({ n: N, wait: WAIT }), midStream, (lines) => cutOff(how, lines[0].element))
    const one = oneRun(got.lines)
    if (got.status !== 200 || !one.ok || !/^(crashed|interrupted and resumed)$/.test(got.how)) throw new Error(`${got.status} ${got.how}: ${one.text}`)
  })
  // (a function that receives: its input, sent a number every 1.5 s, cut off after the second number's answer; it
  // must neither lose nor repeat any of what it was sent)
  await check(`fn-input-cut-once-${how}`, async () => {
    const sent = [1, 2, 3, 4, 5, 0]
    let cutting
    const body = new ReadableStream({
      async pull(c) {
        const n = sent.shift()
        if (n === undefined) { c.close(); return }
        if (n !== 1) await sleep(WAIT)
        c.enqueue(new TextEncoder().encode(`${JSON.stringify({ element: n })}\n`))
      }
    })
    const r = await fetch(`${base}/fn/pacedin`, { method: "POST", body, duplex: "half", headers: { "content-type": "application/x-ndjson" }, signal: AbortSignal.timeout(120000) })
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
    const lines = []
    let rest = ""
    while (true) {
      const { done, value } = await reader.read()
      if (done) { if (rest !== "") lines.push({ unparsed: rest }); break }
      const parts = (rest + value).split("\n")
      rest = parts.pop()
      for (const p of parts) if (p !== "") lines.push(JSON.parse(p))
      if (cutting === undefined && lines.length >= 2) cutting = cutOff(how, lines[0].element)
    }
    const cut = await cutting
    const text = JSON.stringify(lines)
    const ok = lines.length === 6 && /^ShemFunction\(/.test(lines[0].element) && lines.slice(1, 5).map((l) => l.element).join(",") === "3,6,10,15" && lines[5].result === 15
    if (r.status !== 200 || !ok || !/^(crashed|interrupted and resumed)$/.test(cut)) throw new Error(`${r.status} ${cut}: ${text}`)
  })
  for (const which of ["worker", "actor"]) {
    await check(`actor-fn-cut-once-${how}-${which}`, async () => {
      const key = `arg:{"run":"${run}-${how}-${which}"}`
      const actor = `ShemPacer("${key.replace(/"/g, '\\"')}")`
      const got = await stream(`/pacer/${encodeURIComponent(key)}/relay`, JSON.stringify({ n: N, wait: WAIT }), midStream, (lines) => cutOff(how, which === "worker" ? lines[0].element : actor))
      const one = oneRun(got.lines)
      if (got.status !== 200 || !one.ok || !/^(crashed|interrupted and resumed)$/.test(got.how)) throw new Error(`${got.status} ${got.how}: ${one.text}`)
    })
  }
}
process.exit(failed ? 1 : 0)
