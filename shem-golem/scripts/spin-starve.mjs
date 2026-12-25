// spin-starve (ticket 139): does an agent busy in its own code delay other agents on the same Golem executor? No Shem
// code (src/spin-probe.ts). `TickProbe.tick` sleeps TICK ms N times and answers each sleep's real length: first
// alone (the control), then while `SpinProbe.spin` keeps another agent busy for SPIN ms, reading the clock once every
// EVERY steps (as `fnfreeze`, src/app.ts, does). Golem yields a running instance at every epoch (10 ms), so each sleep
// should end within a few ms of TICK either way. Prints each phase's sleeps (their longest, median and how many were
// over LATE ms late), and how long a fresh agent takes to answer first (its creation), alone and beside the spin; and says `starved` when a sleep beside the spin was over LATE late while none alone was.
//   node scripts/spin-starve.mjs <run> [every]
import { need } from "./env.mjs"
import { execFile } from "node:child_process"

const run = process.argv[2] ?? String(Date.now())
const EVERY = Number(process.argv[3] ?? 1_000_000)
need("GOLEM_BUILTIN_LOCAL_URL")
const N = 120, TICK = 250, SPIN = 60_000, LATE = 1_000
const golem = (args, timeout) => new Promise((resolve) => execFile("golem", args, { encoding: "utf8", timeout, maxBuffer: 1 << 24 }, (e, out, err) => resolve({ ok: !e, out: `${out ?? ""}${err ?? ""}` })))
const tick = async (name) => {
  const r = await golem(["agent", "invoke", "-L", "--format", "json", `TickProbe("${name}")`, "tick", String(N), String(TICK)], 600_000)
  const line = r.out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`tick ${name}: ${r.out.replace(/\s+/g, " ").slice(-300)}`)
  // (the sleeps' array, wherever the CLI's JSON holds it: a string of JSON is read too)
  const find = (v) => {
    if (typeof v === "string") { try { return find(JSON.parse(v)) } catch { return undefined } }
    if (Array.isArray(v) && v.every((x) => typeof x === "number")) return v
    if (v !== null && typeof v === "object") for (const x of Object.values(v)) { const got = find(x); if (got !== undefined) return got }
    return undefined
  }
  const xs = find(JSON.parse(line))
  if (xs === undefined || xs.length !== N) throw new Error(`tick ${name}: no ${N} sleeps in ${line.slice(0, 400)}`)
  return xs
}
const sum = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  return { longest: s.at(-1), median: s[Math.floor(s.length / 2)], late: xs.filter((x) => x - TICK > LATE).length, total: xs.reduce((a, b) => a + b, 0) }
}
/** A fresh agent's first answer (its creation, then one 1 ms sleep), in ms: how long Golem takes to make an agent. */
const created = async (name) => { const t = Date.now(); await golem(["agent", "invoke", "-L", `TickProbe("${name}")`, "tick", "1", "1"], 300_000); return Date.now() - t }
const makeAlone = []
for (let k = 0; k < 3; k++) makeAlone.push(await created(`mk-${run}-alone-${k}`))
console.log(`# spin-starve: alone, a fresh agent's first answer: ${makeAlone.join(", ")} ms`)
const alone = sum(await tick(`tk-${run}-alone`))
console.log(`# spin-starve: alone, ${N} sleeps of ${TICK} ms: ${JSON.stringify(alone)}`)
const t0 = Date.now()
const spun = golem(["agent", "invoke", "-L", `SpinProbe("sp-${run}")`, "spin", String(SPIN), String(EVERY)], SPIN + 120_000)
const [beside, makeBeside] = await Promise.all([tick(`tk-${run}-beside`), (async () => {
  const ms = []
  for (let k = 0; k < 3; k++) { await new Promise((r) => setTimeout(r, 5_000)); ms.push(await created(`mk-${run}-beside-${k}`)) }
  return ms
})()])
console.log(`# spin-starve: beside the spin, a fresh agent's first answer: ${makeBeside.join(", ")} ms`)
const spin = await spun
const b = sum(beside)
console.log(`# spin-starve: beside a ${SPIN / 1000} s spin (clock read every ${EVERY} steps), ${N} sleeps of ${TICK} ms: ${JSON.stringify(b)}; the spin answered after ${Date.now() - t0} ms (${spin.ok ? "ok" : spin.out.replace(/\s+/g, " ").slice(-200)})`)
console.log(`# spin-starve: beside, each sleep: ${beside.join(" ")}`)
const verdict = b.late > 0 && alone.late === 0 ? "starved" : b.late === 0 ? "not starved" : "late alone too"
console.log(`${verdict === "not starved" ? "ok" : "not ok"} - spin-starve: ${verdict} (beside the spin, ${b.late} of ${N} sleeps over ${LATE} ms late, the longest ${b.longest} ms; alone ${alone.late}, the longest ${alone.longest} ms)`)
for (const a of [`TickProbe("tk-${run}-alone")`, `TickProbe("tk-${run}-beside")`, `SpinProbe("sp-${run}")`, ...[0, 1, 2].flatMap((k) => [`TickProbe("mk-${run}-alone-${k}")`, `TickProbe("mk-${run}-beside-${k}")`])]) await golem(["agent", "delete", "-L", a], 60_000)
process.exit(verdict === "not starved" ? 0 : 1)
