// Dump a main pool inbox's pending invocations (method, time, key strings) in a window. argv: slot fromIso toIso [handle]
const H = { authorization: "Bearer <token>" }
const comp = "01a266e2-df6f-7761-98c5-23bb09c60f75"
const [slot, from, to, handle] = process.argv.slice(2)
const path = `http://localhost:9881/v1/components/${comp}/workers/${encodeURIComponent(`ShemInbox("${slot}")`)}`
const last = Number((await (await fetch(path, { headers: H })).json()).lastOplogIndex)
const all = []
for (let f = Math.max(1, last - 99); ; f = Math.max(1, f - 100)) {
  const j = await (await fetch(`${path}/oplog?count=100&from=${f}`, { headers: H })).json()
  const es = j.entries ?? []
  all.unshift(...es.filter((e) => !all.some((x) => x.oplogIndex === e.oplogIndex)))
  if (f === 1 || es.length === 0 || (es[0].entry?.timestamp ?? es[0].timestamp) < from) break
}
const strings = (v, out = []) => { if (typeof v === "string") out.push(v); else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out); return out }
for (const e of all) {
  const en = e.entry ?? { type: e.entryType, timestamp: e.timestamp }
  if (en.timestamp < from || en.timestamp > to) continue
  if (en.type !== "PendingAgentInvocation" && en.type !== "AgentInvocationStarted" && en.type !== "AgentInvocationFinished" && en.type !== "Snapshot" && !/Update|Interrupt|Resum|Error|Fail/.test(en.type)) continue
  const m = en.invocation?.methodName ?? en.methodName ?? ""
  const s = strings(en.invocation?.functionInput ?? "").join(" ")
  if (handle && m === "pollCall" && !s.includes(handle)) continue
  if (en.type === "AgentInvocationStarted" || en.type === "Snapshot") continue
  console.log(e.oplogIndex, en.timestamp.slice(11, 23), en.type, m, m === "sweep" ? s.slice(0, 80) : (m === "pollCall" ? "" : s.slice(0, 60)), en.type === "AgentInvocationFinished" ? `rev ${en.componentRevision}` : "")
}
