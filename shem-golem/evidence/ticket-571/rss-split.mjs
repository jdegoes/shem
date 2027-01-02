// Ticket 571, second run: what one instance of the component costs, apart from Shem's design. On a fresh server of its
// own, as `node scripts/golem-server.mjs --deploy -- node <this> <phase>` from shem-golem's folder:
// - bare: 40 new ShemLog agents (a durable type every Shem host has, its name its only field), each made by one
//   `recentJson` invocation through the golem CLI, no router, no actor, no waker: the component's floor per instance
//   (the JS runtime and the bundle);
// - counters: 40 new counters through the router, as the first run's idle phase: each its actor and its waker.
// Each phase: RSS at the start, after the 40, and 60 s later; then the agents the server has, counted by type (an
// admin listing, after the measure), so the instances each phase made are named, not assumed.
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

const phase = process.argv[2]
const H = `${process.env.SHEM_GOLEM_HTTP.replace(/\/+$/, "")}/shem`
let dir = process.env.SHEM_GOLEM_DATA
while (!existsSync(join(dir, "server.pid")) && dirname(dir) !== dir) dir = dirname(dir)
const pid = Number(readFileSync(join(dir, "server.pid"), "utf8").trim())
const rss = () => Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim()) * 1024
const MiB = (b) => Math.round(b / 2 ** 20)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const out = (o) => console.log(JSON.stringify({ phase, ...o }))
const run = Date.now()
/** The server's agents by type, from `golem agent list` (each distinct agent id counted once). */
const byType = () => {
  const r = spawnSync("golem", ["agent", "list", "-L", "--format", "json"], { encoding: "utf8", timeout: 300_000, maxBuffer: 256 * 2 ** 20 })
  const ids = new Set([...String(r.stdout).matchAll(/(Shem[A-Za-z]+)\((?:\\"|")[^"\\]*(?:\\"|")\)/g)].map((m) => m[0].replace(/\\"/g, '"')))
  const counts = {}
  for (const id of ids) { const t = id.slice(0, id.indexOf("(")); counts[t] = (counts[t] ?? 0) + 1 }
  return { status: r.status, counts }
}
const before = byType()
out({ at: 0, rssMiB: MiB(rss()), note: "start", agents: before.counts })
const start = rss(), ms = []
for (let i = 0; i < 40; i++) {
  const t = Date.now()
  if (phase === "bare") {
    const r = spawnSync("golem", ["agent", "invoke", "-L", `ShemLog("rss-bare-${run}-${i}")`, "recentJson"], { encoding: "utf8", timeout: 120_000 })
    if (r.status !== 0) { console.log(`not ok - rss-split bare: invoke ${i}: ${String(r.stderr || r.stdout).trim().split("\n").slice(-2).join(" | ")}`); process.exit(1) }
  } else if (phase === "counters") {
    const key = encodeURIComponent(`arg:${JSON.stringify({ start: run + i })}`)
    const r = await fetch(`${H}/counter/${key}/next`, { method: "POST", signal: AbortSignal.timeout(300_000) })
    const text = await r.text()
    if (r.status !== 200) { console.log(`not ok - rss-split counters: call ${i}: ${r.status} ${text.slice(0, 200)}`); process.exit(1) }
  } else throw new Error(`phase: ${phase}`)
  ms.push(Date.now() - t)
}
const made = rss()
out({ at: Date.now() - run, rssMiB: MiB(made), note: "40 made", perMiB: +((made - start) / 40 / 2 ** 20).toFixed(1), medianMs: ms.sort((a, b) => a - b)[20] })
await sleep(60_000)
const settled = rss()
out({ idleS: 60, rssMiB: MiB(settled), perMiB: +((settled - start) / 40 / 2 ** 20).toFixed(1) })
const after = byType()
const made_ = Object.fromEntries(Object.entries(after.counts).map(([t, n]) => [t, n - (before.counts[t] ?? 0)]).filter(([, n]) => n !== 0))
const instances = Object.values(made_).reduce((s, n) => s + n, 0)
out({ note: "agents this phase made, by type", listing: after.status, made: made_, instances, perInstanceMiB: instances > 0 ? +((settled - start) / instances / 2 ** 20).toFixed(1) : null })
console.log(`ok - rss-split ${phase}`)
