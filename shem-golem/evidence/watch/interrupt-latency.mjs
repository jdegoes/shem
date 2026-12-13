// For a deploy-check run (argv[2]: its probe id) on the main server: each dropped hang call's slot, send time, and
// its end wire's delay after the caller went (1500 ms after send); then the slot inbox's sweeps around the slowest.
const api = "http://localhost:9881", H = { authorization: "Bearer <token>" }
const comp = "01a266e2-df6f-7761-98c5-23bb09c60f75", probe = process.argv[2]
const entryOf = (e) => e.entry ?? { type: e.entryType, timestamp: e.timestamp }
const strings = (v, out = []) => { if (typeof v === "string") out.push(v); else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out); return out }
const oplog = async (n) => { const all = []; for (let from = 1; ;) { const r = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(n)}/oplog?count=500&from=${from}`, { headers: H }); if (r.status !== 200) { console.log(n, r.status); return all } const j = await r.json(); all.push(...(j.entries ?? [])); if (!j.next || (j.entries ?? []).length === 0) return all; from = j.next.nextOplogIndex } }
const hangs = await oplog(`ShemHangs(${JSON.stringify(`arg:{"run":${probe}}`)})`)
const es = hangs.map((e) => ({ i: e.oplogIndex, t: Date.parse(entryOf(e).timestamp), input: strings(entryOf(e).invocation ?? "").join(" ") }))
const calls = []
for (const e of es) {
  const handle = /\\?"handle\\?":\\?"([^"\\]+)/.exec(e.input)?.[1], slot = /\\?"inbox\\?":\\?"(pool-\d+-\d+)/.exec(e.input)?.[1]
  if (handle && slot && /\\?"method\\?":\\?"hang/.test(e.input) && !calls.some((c) => c.handle === handle)) calls.push({ handle, slot, t: e.t })
}
for (const c of calls) { const end = es.find((x) => x.input.includes(c.handle) && /\\?"t\\?":\\?"end\\?"/.test(x.input)); c.delay = end ? end.t - c.t - 1500 : undefined }
const d = calls.map((c) => c.delay).filter((x) => x !== undefined).sort((a, b) => a - b)
console.log(`${calls.length} calls; end wire after the caller went: min ${d[0]}, median ${d[d.length >> 1]}, max ${d.at(-1)}; over 6 s: ${d.filter((x) => x > 6000).length}`)
const worst = calls.filter((c) => true).sort((a, b) => (b.delay ?? 1e9) - (a.delay ?? 1e9)).slice(0, 3)
for (const w of worst) {
  console.log(`${w.handle} ${w.slot} sent ${new Date(w.t).toISOString()} delay ${w.delay}`)
  const inbox = await oplog(`ShemInbox("${w.slot}")`)
  const near = inbox.filter((e) => { const t = Date.parse(entryOf(e).timestamp); return t >= w.t - 1000 && t <= w.t + 1500 + w.delay + 500 })
  const sweeps = near.filter((e) => entryOf(e).type === "PendingAgentInvocation" && entryOf(e).invocation?.methodName === "sweep").map((e) => entryOf(e).timestamp.slice(11, 23))
  const polls = near.filter((e) => entryOf(e).type === "PendingAgentInvocation" && entryOf(e).invocation?.methodName === "pollCall" && strings(entryOf(e).invocation).join(" ").includes(w.handle)).map((e) => entryOf(e).timestamp.slice(11, 23))
  console.log(`  its polls: ${polls.length} last ${polls.at(-1)}; sweeps queued: ${sweeps.join(" ")}`)
}
