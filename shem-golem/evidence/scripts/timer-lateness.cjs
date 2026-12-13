// How late Golem ran the 100 ms timer of each router request's method (`alarmrun.ring`, `{ millis: 100 }`): the
// actor's `schedule_invocation` for its tick (Shem's Timer.Sleep is a scheduled `deliver`) to that tick's arrival in
// the actor's queue (`PendingAgentInvocation` of a `~tick` wire), less the 100 ms asked for. Golem's scheduler looks
// for due invocations every 2 s (`worker_executor.scheduler.refresh_interval`, default "2s"). Per run, and Shem's part
// (as shem-part.cjs reads it) with and without that lateness.
//   node evidence/scripts/timer-lateness.cjs evidence/runs/deploy-check-*.json.gz
const fs = require("fs"), zlib = require("zlib")
const read = (f) => JSON.parse((f.endsWith(".gz") ? zlib.gunzipSync(fs.readFileSync(f)) : fs.readFileSync(f)).toString("utf8"))
const all = [], parts = []
for (const f of process.argv.slice(2).filter((f) => !f.includes("-oplogs"))) {
  const o = f.replace(/\.json(\.gz)?$/, "-oplogs.json$1")
  if (!fs.existsSync(o)) continue
  const j = read(f), actors = read(o).actors
  const late = [], own = []
  for (const x of j.results.filter((x) => x.kind === "router" && x.trace !== undefined)) {
    const step = (p) => x.trace.find(([s]) => s.startsWith(p))
    const meta = step("actor-metadata rev ")
    if (meta === undefined || meta[0].startsWith("actor-metadata rev undefined")) continue
    const handle = /invoke: sent \((http-[0-9a-f-]+)/.exec(step("invoke: sent")?.[0] ?? "")?.[1]
    if (handle === undefined) continue
    let lateness
    for (const es of Object.values(actors)) {
      const s = es.findIndex((e) => e.type === "AgentInvocationStarted" && e.input.includes(handle))
      if (s < 0) continue
      const end = es.findIndex((e, k) => k > s && e.type === "AgentInvocationFinished")
      const sched = es.find((e, k) => k > s && (end < 0 || k < end) && e.type === "Start" && e.method === "golem::rpc::wasm-rpc::schedule_invocation")
      const tick = sched && es.find((e) => e.i > sched.i && e.type === "PendingAgentInvocation" && e.input.includes('"t":"~tick"'))
      if (tick) lateness = Date.parse(tick.t) - Date.parse(sched.t) - 100
      break
    }
    if (lateness === undefined) continue
    const asked = step("move: asked"), ended = step("move: ended")
    const part = (x.at + x.ms - x.t0) - (asked !== undefined && ended !== undefined ? ended[1] - asked[1] : 0)
    late.push(lateness); own.push(part); all.push(lateness); parts.push([part, part - lateness])
  }
  if (late.length === 0) continue
  const sorted = [...late].sort((a, b) => a - b)
  console.log(`${f.split("/").pop()}: ${late.length} requests; timer late ${sorted[0]} to ${sorted.at(-1)} ms (median ${sorted[sorted.length >> 1]}); Shem's part at most ${Math.max(...own)} ms, less the timer's lateness at most ${Math.max(...own.map((p, k) => p - late[k]))} ms`)
}
const s = [...all].sort((a, b) => a - b)
if (s.length > 0) console.log(`all: ${s.length} requests; timer late ${s[0]} to ${s.at(-1)} ms (median ${s[s.length >> 1]}, over 2 s: ${s.filter((x) => x > 2000).length}); Shem's part at most ${Math.max(...parts.map((p) => p[0]))} ms, less the timer's lateness at most ${Math.max(...parts.map((p) => p[1]))} ms`)
