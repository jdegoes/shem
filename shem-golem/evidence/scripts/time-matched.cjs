// The margins measured before router traces carried their agent's id: for each router request received over 3 s after
// its send, sent during its deploy, in the given deploy checks, the router-agent creation (`ShemHttp(...)`) in Golem's
// log begun within 100 ms after the send and ended by the receipt (+0.5 ms), the latest such: how long after the send
// it began, and how long before the receipt it ended. Matched by time alone, so a match can be another request's
// creation; the agent-id matches (margins.cjs) are the ones deploy-check now uses.
//   node evidence/scripts/time-matched.cjs evidence/creations-main-2026-12-12.tsv.gz evidence/runs/deploy-check-*.json.gz
const fs = require("fs"), zlib = require("zlib")
const read = (f) => (f.endsWith(".gz") ? zlib.gunzipSync(fs.readFileSync(f)) : fs.readFileSync(f)).toString("utf8")
const [tsv, ...files] = process.argv.slice(2)
const creations = read(tsv).split("\n").filter(Boolean).map((l) => {
  const [t, ms] = l.split("\t")
  const end = Date.parse(t) + Number(t.split(".")[1].slice(3, 6).padEnd(3, "0")) / 1000
  return { end, start: end - Number(ms), ms: Number(ms) }
})
const after = [], before = []
let none = 0, runs = 0
for (const f of files) {
  if (f.includes("-oplogs")) continue
  const j = JSON.parse(read(f))
  if (!Array.isArray(j.results)) continue
  const late = j.results.filter((r) => r.kind === "router" && r.t0 && r.t0 - r.at > 3000 && r.at >= j.deployStarted && r.at <= j.deployEnded && r.agent === undefined)
  if (late.length > 0) runs++
  for (const x of late) {
    const fits = creations.filter((c) => c.start - x.at >= 0 && c.start - x.at <= 100 && c.end <= x.t0 + 0.5).sort((a, b) => b.end - a.end)
    if (!fits.length) { none++; console.log(f.split("/").pop(), `#${x.i}: no fit`); continue }
    const c = fits[0]
    after.push(x.t0 - c.end); before.push(c.start - x.at)
    console.log(f.split("/").pop(), `#${x.i}: wait ${x.t0 - x.at}, creation ${c.ms}, began +${(c.start - x.at).toFixed(1)}, ended ${(x.t0 - c.end).toFixed(1)} before receipt (${fits.length} fits)`)
  }
}
const q = (xs) => { const s = [...xs].sort((x, y) => x - y); return `n ${s.length} min ${s[0]?.toFixed(1)} median ${s[s.length >> 1]?.toFixed(1)} max ${s[s.length - 1]?.toFixed(1)}` }
console.log(`${runs} checks; no fit: ${none}; began after the send: ${q(before)}; ended before the receipt: ${q(after)}`)
