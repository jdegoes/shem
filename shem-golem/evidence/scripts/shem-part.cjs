// Shem's part of each router request to an existing actor, as scripts/deploy-check.mjs's deploy-router-shem-strict
// reads it from the router's trace: from the router's receipt (`t0`) to the end of its answer's body, its actor's move
// apart. Per run: how many, through a pool inbox or not, the longest; then each over 5 s.
//   node evidence/scripts/shem-part.cjs evidence/runs/*.json.gz
const fs = require("fs"), zlib = require("zlib")
const read = (f) => JSON.parse((f.endsWith(".gz") ? zlib.gunzipSync(fs.readFileSync(f)) : fs.readFileSync(f)).toString("utf8"))
let total = 0, worst = 0, pooledAll = 0
const over = []
for (const f of process.argv.slice(2)) {
  const j = read(f)
  if (!Array.isArray(j.results)) continue
  let n = 0, w = 0, pooled = 0
  for (const x of j.results.filter((x) => x.kind === "router" && x.trace !== undefined)) {
    const step = (p) => x.trace.find(([s]) => s.startsWith(p))
    const meta = step("actor-metadata rev ")
    if (meta === undefined || meta[0].startsWith("actor-metadata rev undefined")) continue
    const asked = step("move: asked"), ended = step("move: ended")
    const own = (x.at + x.ms - x.t0) - (asked !== undefined && ended !== undefined ? ended[1] - asked[1] : 0)
    n++; w = Math.max(w, own)
    if (x.trace.some(([s]) => / in pool-\d+-\d+\)$/.test(s))) pooled++
    if (own > 5000) over.push(`${f.split("/").pop()} #${x.i} at +${x.at - j.deployStarted} ms: ${own} ms`)
  }
  if (n === 0) continue
  total += n; worst = Math.max(worst, w); pooledAll += pooled
  console.log(`${f.split("/").pop()}: ${n} requests to existing actors (${pooled} through a pool inbox), Shem's part at most ${w} ms`)
}
console.log(`all: ${total} requests (${pooledAll} through a pool inbox), at most ${worst} ms; over 5 s: ${over.length}`)
for (const o of over) console.log(`  ${o}`)
