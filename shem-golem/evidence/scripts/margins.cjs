// For each router request of the deploy checks whose router agents' creations were matched in Golem's server log (by
// the agent id the router's trace carries): when Golem began the creation against the request's send (start - at),
// and when the router received the request against the creation's logged end (t0 - end). deploy-check's margins,
// BEFORE (60 ms) and AFTER (1250 ms), must cover these.
//   node evidence/scripts/margins.cjs evidence/runs/*.json.gz
const fs = require("fs"), zlib = require("zlib")
const read = (f) => JSON.parse((f.endsWith(".gz") ? zlib.gunzipSync(fs.readFileSync(f)) : fs.readFileSync(f)).toString("utf8"))
const before = [], after = [], late = []
let runs = 0
for (const f of process.argv.slice(2)) {
  const j = read(f)
  if (!Array.isArray(j.results)) continue
  const matched = j.results.filter((x) => x.kind === "router" && x.t0 && x.creation && !x.creation.many)
  if (matched.length === 0) continue
  runs++
  for (const x of matched) {
    before.push(x.creation.start - x.at); after.push(x.t0 - x.creation.end)
    if (x.t0 - x.at > 3000) late.push(x)
  }
}
const q = (xs) => { const s = [...xs].sort((x, y) => x - y); return `min ${s[0]?.toFixed(1)} median ${s[s.length >> 1]?.toFixed(1)} max ${s[s.length - 1]?.toFixed(1)}` }
console.log(`${before.length} router requests of ${runs} checks matched by agent id (${late.length} received over 3 s after their send)`)
console.log(`creation began after the send (ms): ${q(before)}`)
console.log(`receipt after the creation's logged end (ms): ${q(after)}`)
