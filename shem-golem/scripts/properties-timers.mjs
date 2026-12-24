// Property sample: timer edges on Golem (the Golem half of code/shem/test/properties/timers.ts, pattern TM of the
// bug-pattern plan, decision 284), on the local server's deployed component (run `bash test.sh` first, which builds
// and deploys it), through the actors test.sh checks:
//
// - `alarmrun.ring({ millis })`: one durable sleep of a generated duration (0, fractional, negative, "NaN" and
//   "-Infinity", which Shem's JSON spells so and the host reads as 0) ends, and not before its time;
// - `xorder.order({ n, x, t })`: a sleep of x ms set first, then n sleeps of t ms set together in a later turn (after a
//   round trip to another agent): every one of them ends, in any order (decision 293 keeps no order between timers),
//   and the answer is "x and n ties ended".
//
// Each case uses fresh agent keys. Prints `ok - <name>` or `not ok - <name>` with the first failing case.
// Environment: SHEM_PROPERTY_RUNS (cases, default 6), SHEM_PROPERTY_SEED.
import { execFileSync } from "node:child_process"
import "./env.mjs"

const runs = (() => { const n = Number(process.env.SHEM_PROPERTY_RUNS); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 6 })()
const seedText = process.env.SHEM_PROPERTY_SEED ?? "shem"
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }
let a = hash(`${seedText}:golem-timers`)
const r = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const pick = (xs) => xs[Math.floor(r() * xs.length)]
const base = Date.now() * 100 + Math.floor(r() * 100)
let next = 0
const invoke = (actor, key, method, argument) => {
  const waiter = `ShemCall("${base}-${++next}")`
  const t0 = Date.now()
  let out
  try { out = execFileSync("golem", ["agent", "invoke", "-L", waiter, "invoke", actor, key, method, argument], { encoding: "utf8", timeout: 120000 }) }
  catch (e) { out = `${e.stdout ?? ""}${e.stderr ?? ""}` || String(e) }
  const last = out.trim().split("\n").pop() ?? ""
  return { text: last, ms: Date.now() - t0 }
}
const DURATIONS = [0, 0.5, 1.5, 7.75, 20, 250, -5, "NaN", "-Infinity"]
const effective = (d) => typeof d === "number" && d > 0 ? d : 0
const generate = () => r() < 0.5
  ? { kind: "ring", millis: pick(DURATIONS) }
  : (() => {
    const n = pick([1, 3, 64, 129])
    const t = pick([100, 500, 1000])
    const x = r() < 0.5 ? pick([t, t - 50, Math.max(0, t - 400)]) : t + pick([1500, 2000])
    return { kind: "xorder", n, x, t }
  })()
const failures = []
let cases = 0
for (let i = 0; i < runs; i++) {
  const c = generate()
  cases++
  const run = base + i
  if (c.kind === "ring") {
    const { text, ms } = invoke("alarmrun", `arg:{"run":${run}}`, "ring", JSON.stringify({ millis: c.millis }))
    if (!text.includes('\\"value\\":\\"rang\\"')) failures.push(`alarmrun.ring(${JSON.stringify(c.millis)}) answered ${text}`)
    else if (ms < effective(c.millis)) failures.push(`alarmrun.ring(${JSON.stringify(c.millis)}) answered after ${ms} ms, before its time`)
  } else {
    const want = `x and ${c.n} ties ended`
    const { text } = invoke("xorder", `arg:{"run":${run}}`, "order", JSON.stringify({ n: c.n, x: c.x, t: c.t }))
    if (!text.includes(want)) failures.push(`xorder.order(${JSON.stringify({ n: c.n, x: c.x, t: c.t })}) answered ${text}, the model says "${want}"`)
  }
}
const name = "Golem: generated sleeps end, not early, and a sleep set in an earlier turn and ties set in a later turn all end"
if (failures.length === 0) console.log(`ok - ${name}`)
else console.log(`not ok - ${name}\n  ${failures.join("\n  ")}`)
console.log(`# ${cases} cases on the local Golem server, ${failures.length} failing`)
process.exit(failures.length > 0 ? 1 : 0)
