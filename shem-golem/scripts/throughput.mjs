// How fast a streaming call's elements reach an HTTP client that reads continuously, through the router: `hbtap.burst`
// answers `n` elements of `size` characters in one turn, and the client times the response from its request to its
// last line, checking that every element arrived once, in order, and the end came. Each shape is measured `TP_RUNS` times (3);
// the median is printed as a JSON line `{ shape, n, size, ms, charsPerSecond, runs }`.
//
// Golem itself sets the pace: Golem carries a response body as one stream event per byte through its executor (read in
// 1.6.1's source) and keeps every byte in the agent's durable stream (packed into items of up to 1 MiB) before the
// gateway sends it, which comes to about 4.5 microseconds a byte on Golem 1.6.4, about 220,000 characters a second
// (3.7 and 260,000 on 1.6.1), whatever the router's piece size (128 KiB and 1 MiB measured the same on 1.6.1) and
// whether or not the client reads. Many small elements add the inbox's polls and an item per element. `min` is the
// bound the check keeps, under what was measured on an idle machine (1.6.4: large 220,855 characters a second, small
// 55,588; 1.6.1: large 252,000 to 264,000, small 58,000 to 60,000), so a regression in the router (a stall per element
// or per poll) fails it while a busy machine does not (four servers side by side, each running test.sh, load average
// about 19: large 215,809 to 217,868, small 49,484 to 51,001). The bound is for a server running nothing else: sharing
// one with nine other checks, it measured large 127,212 to 149,016 and small down to 9,114, Golem's executor shared
// between them. Before the bound (main at 77d05e2, a throwaway 1.6.1 server on
// the same machine): large 265,000 (each run within 2% of the bound's), small 4,300: a turn's elements then went to the
// inbox one trigger each, about 11.5 ms an element.
//
// The verdict (ticket 420, the coordinator's direction): each shape's rate is judged against a reference measured in
// the same run, beside it, not against a floor for an idle machine. The reference is `hbtap.whole`: the same
// characters through the same router and Golem, in one result, not streamed as elements; each run measures one of each,
// alternately, so both see the same load. The stream's rate over the reference's, the median of the runs, must reach
// the shape's `ratio`: the share of Golem's own pace the old floor asked for on an idle machine (`min` over the idle
// rate measured: large 150,000 of 220,855, small 30,000 of 55,588) times the stream-to-reference ratio measured on the
// same machine (MEASURED, below), so a router that stalls per element or per poll still fails it, and a busy machine,
// which slows the reference as much, does not.
// MEASURED (tp-measure2, 2026-12-31, Golem 1.6.5, 5 runs a shape, alternating, a locked verdict running beside it):
// large 0.927 to 0.996, median 0.989; small 0.243 to 0.263, median 0.252 (the reference 161,634 characters a second:
// one result carries no element's poll or item). The bound is the median times the old floor's share, not a margin of
// its own: large 0.679 x 0.989 = 0.672, small 0.540 x 0.252 = 0.136, so the check allows exactly the drop below
// Golem's own pace the old floor allowed on an idle machine (32% and 46%), now measured against the pace of this
// run. The runs' spread (6% and 4% under the median at worst) is well inside that allowance.
// Power: the old floor caught a stream at half its idle rate (large 110,000 < 150,000, small 27,800 < 30,000); the
// ratio catches the same (0.49 < 0.672, 0.126 < 0.136), at idle and on a loaded machine alike. Mutant `stream-2x`
// (TP_MUTANT: the stream path does twice the work for the same characters: `burst` is asked for twice the elements and
// the rate counts the shape's own, so the server's stream path, router and Golem, takes twice as long a character; the
// reference untouched): both shapes fail. (A client that waits after each chunk does not slow it: Golem sets the pace
// whether or not the client reads, the header above, and the wait overlaps it; tried 2026-12-31, tp-2x passed.) Mutant `router-stall` (the client waits 2 ms after each
// element, as a router stalling per element would make it): small fails. Planted slow machine
// (SHEM_PLANT_STALL=tp:<ms>/<period>, shem/test-clock's stallEvery: the server stopped `ms` of every `period`): the
// absolute rates fall under the old floors, and the check, against its reference, still passes; with `stream-2x` too,
// it fails.
//   node scripts/throughput.mjs <run> [check]   (TP_SHAPES=large,small picks shapes; TP_RUNS=n)
// With `check` (test.sh), prints `ok - throughput ...` if every shape's ratio to its reference reaches its `ratio`, else
// `not ok - ...`; each shape's JSON line says both rates and the ratio, `min` (the old floor) said beside for the trace.
import { need, serverGroup } from "./env.mjs"
import { againstReference, stallEvery } from "shem/test-clock"
const run = Number(process.argv[2]) * 10 + 7
const checking = process.argv[3] === "check"
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const key = encodeURIComponent(`arg:${JSON.stringify({ run })}`)
const RUNS = Number(process.env.TP_RUNS ?? 3)
/** The stream-to-reference ratio measured on this machine (MEASURED), per shape: see the header. */
const MEASURED = { large: 0.989, small: 0.252 }
const IDLE = { large: 220_855, small: 55_588 }
const SHAPES = [
  { shape: "large", n: 2, size: 1_000_000, min: 150_000 },
  { shape: "small", n: 5_000, size: 50, min: 30_000 }
].map((s) => ({ ...s, ratio: Number((s.min / IDLE[s.shape] * MEASURED[s.shape]).toFixed(3)) })).filter((s) => process.env.TP_SHAPES === undefined || process.env.TP_SHAPES.split(",").includes(s.shape))

const call = async (method, body, accept = "application/x-ndjson") => {
  const r = await fetch(`${base}/hbtap/${key}/${method}`, { method: "POST", body: body === undefined ? "" : JSON.stringify(body), headers: { accept }, signal: AbortSignal.timeout(280_000) })
  if (r.status !== 200) throw new Error(`${method}: ${r.status} ${await r.text()}`)
  return r
}
/** One response read to its end: its time in ms. */
const once = async ({ shape, n: own, size }) => {
  // (the mutant stream-2x: twice the elements through the stream path, the rate still counting the shape's own)
  const n = process.env.TP_MUTANT === "stream-2x" ? 2 * own : own
  const t0 = performance.now()
  const r = await call("burst", { n, size })
  const reader = r.body.getReader(), decoder = new TextDecoder()
  let buffered = "", elements = 0, end
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffered += decoder.decode(value, { stream: true })
    let nl
    while ((nl = buffered.indexOf("\n")) >= 0) {
      const o = JSON.parse(buffered.slice(0, nl))
      buffered = buffered.slice(nl + 1)
      if ("element" in o) {
        if (o.element.length !== size || !o.element.startsWith(`${elements}:`)) throw new Error(`${shape}: element ${elements} came as ${o.element.slice(0, 12)}... (${o.element.length})`)
        elements++
        // (the mutant: a stall per element, as a router that stalled per element would give)
        if (process.env.TP_MUTANT === "router-stall") await new Promise((r) => setTimeout(r, 2))
      }
      else end = o
    }
  }
  if (elements !== n || end?.result !== n) throw new Error(`${shape}: ${elements} elements of ${n}, end ${JSON.stringify(end)}`)
  return performance.now() - t0
}
/** The reference: the same characters in one result (`whole`), read to its end: its time in ms. */
const whole = async ({ shape, n, size }) => {
  const t0 = performance.now()
  const text = await (await call("whole", { n, size }, "application/json")).text()
  const v = JSON.parse(text)
  const got = typeof v === "string" ? v : v?.result
  if (typeof got !== "string" || got.length !== n * size || !got.startsWith("0:")) throw new Error(`${shape}: the reference came as ${text.slice(0, 80)}... (${text.length})`)
  return performance.now() - t0
}
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const failures = []
try { await (await call("ping")).text() } catch (e) { failures.push(`ping: ${e.message}`) }   // (the actor made first)
const said = []
const planted = stallEvery("tp", serverGroup())
for (const s of failures.length > 0 ? [] : SHAPES) {
  const times = [], refs = []
  // (one of each a run, alternately: the stream and its reference see the same load)
  // (a line a run: a measure slowed by load says it is moving, for the part's no-progress bound)
  try { for (let i = 0; i < RUNS; i++) { times.push(await once(s)); refs.push(await whole(s)); console.log(`# throughput: ${s.shape} run ${i + 1} of ${RUNS}: stream ${Math.round(times[i])} ms, reference ${Math.round(refs[i])} ms`) } } catch (e) { failures.push(e.message); continue }
  const ms = median(times), refMs = median(refs), rate = s.n * s.size / (ms / 1000), reference = s.n * s.size / (refMs / 1000)
  const ratios = times.map((t, i) => refs[i] / t)
  const o = { shape: s.shape, n: s.n, size: s.size, ms: Math.round(ms), charsPerSecond: Math.round(rate), reference: Math.round(reference), ratio: Number((rate / reference).toFixed(3)), bound: s.ratio, ratios: ratios.map((r) => Number(r.toFixed(3))), runs: times.map(Math.round), refRuns: refs.map(Math.round), floor: s.min }
  console.log(JSON.stringify(o))
  const v = againstReference(rate, reference, s.ratio)
  said.push(`${s.shape} ${v.said}`)
  if (!Number.isFinite(s.ratio)) failures.push(`${s.shape}: no ratio measured for it (MEASURED)`)
  else if (!v.ok) failures.push(`${s.shape}: ${v.said}`)
}
planted()
if (checking) console.log(failures.length === 0 ? `ok - throughput: a reading client gets each shape at Golem's pace, against a reference measured beside it (${said.join("; ")})` : `not ok - throughput: ${failures.join("; ")}`)
else for (const f of failures) console.log(`# ${f}`)
process.exit(failures.length === 0 ? 0 : 1)
