// Pauses inside the deploy checks' actors' invocations, from their kept oplogs: for each two entries of one invocation
// with nothing in flight between them (the first an `End` of a host call, the second a `Start` of the next), the time
// between; Shem's own code runs in it (a few lines of JavaScript between two host calls). Prints the count, a histogram,
// and the longest, with when each was relative to its deploy's start; `--activations` limits it to the gaps before a
// `wasm-rpc::activate` (an agent-to-agent call's start).
//   node evidence/scripts/pauses.cjs [--activations] evidence/runs/*-oplogs.json.gz
const fs = require("fs"), zlib = require("zlib")
const read = (f) => JSON.parse((f.endsWith(".gz") ? zlib.gunzipSync(fs.readFileSync(f)) : fs.readFileSync(f)).toString("utf8"))
const onlyActivations = process.argv.includes("--activations")
const all = []
let runs = 0
for (const f of process.argv.slice(2).filter((a) => !a.startsWith("--"))) {
  const started = read(f.replace("-oplogs.json", ".json")).deployStarted
  const o = read(f)
  runs++
  for (const [name, v] of Object.entries(o.actors ?? {})) {
    if (!Array.isArray(v)) continue
    const es = v.filter((e) => e.type !== "PendingAgentInvocation")
    for (let i = 1; i < es.length; i++) {
      const a = es[i - 1], b = es[i]
      if (a.type !== "End" || b.type !== "Start") continue
      if (onlyActivations && !/activate$/.test(b.method ?? "")) continue
      all.push({ ms: Date.parse(b.t) - Date.parse(a.t), at: (Date.parse(a.t) - started) / 1000, before: b.method, name: name.slice(0, 48), run: f.split("/").pop() })
    }
  }
}
all.sort((x, y) => y.ms - x.ms)
const bins = [10, 100, 1000, 3000, Infinity]
console.log(`${all.length} ${onlyActivations ? "gaps before an activation" : "gaps between host calls"} in ${runs} runs: ${bins.map((b, i) => `${i === 0 ? 0 : bins[i - 1]}-${b} ms: ${all.filter((x) => x.ms < b && (i === 0 || x.ms >= bins[i - 1])).length}`).join(", ")}`)
for (const x of all.slice(0, 8)) console.log(`  ${x.ms} ms from +${x.at.toFixed(2)} s, before ${x.before}, ${x.name} (${x.run})`)
