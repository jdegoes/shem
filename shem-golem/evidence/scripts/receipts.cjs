// Over the deploy checks: router requests by when they were sent (before the deploy began, or during and after it), the
// latest receipt (router's `t0` minus the send) of those received within 3 s, the count received later, and the
// longest `golem agent invoke ... exists` of an existing actor. The figures behind deploy-check's FREE and EXISTING.
//   node evidence/scripts/receipts.cjs evidence/runs/*.json.gz
const fs = require("fs"), zlib = require("zlib")
const read = (f) => JSON.parse((f.endsWith(".gz") ? zlib.gunzipSync(fs.readFileSync(f)) : fs.readFileSync(f)).toString("utf8"))
let runs = 0, before = 0, after = 0, late = 0, lateBefore = 0, free = 0, existing = 0, existingMax = 0
for (const f of process.argv.slice(2)) {
  if (f.includes("-oplogs")) continue
  const j = read(f)
  if (!Array.isArray(j.results)) continue
  const routers = j.results.filter((x) => x.kind === "router" && x.t0 !== undefined)
  if (routers.length === 0) continue
  runs++
  for (const x of routers) {
    const sentBefore = x.at < j.deployStarted
    if (sentBefore) before++; else after++
    const waited = x.t0 - x.at
    if (waited > 3000) { late++; if (sentBefore) lateBefore++ } else free = Math.max(free, waited)
  }
  for (const x of j.results.filter((x) => x.kind === "existing")) { existing++; existingMax = Math.max(existingMax, x.ms) }
}
console.log(`${runs} checks with traced router requests: ${before} sent before the deploy began, ${after} during and after it`)
console.log(`received within 3 s of the send: at most ${free} ms after it; received later: ${late} (${lateBefore} of them sent before the deploy began)`)
console.log(`existing-actor invocations: ${existing}, the longest ${existingMax} ms`)
