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
//   node scripts/throughput.mjs <run> [check]   (TP_SHAPES=large,small picks shapes; TP_RUNS=n)
// With `check` (test.sh), prints `ok - throughput ...` if every shape's median reaches its `min`, else `not ok - ...`.
const run = Number(process.argv[2]) * 10 + 7
const checking = process.argv[3] === "check"
const base = `${(process.env.SHEM_GOLEM_HTTP ?? "http://shem.localhost:9006").replace(/\/+$/, "")}/shem`
const key = encodeURIComponent(`arg:${JSON.stringify({ run })}`)
const RUNS = Number(process.env.TP_RUNS ?? 3)
const SHAPES = [
  { shape: "large", n: 2, size: 1_000_000, min: 150_000 },
  { shape: "small", n: 5_000, size: 50, min: 30_000 }
].filter((s) => process.env.TP_SHAPES === undefined || process.env.TP_SHAPES.split(",").includes(s.shape))

const call = async (method, body) => {
  const r = await fetch(`${base}/hbtap/${key}/${method}`, { method: "POST", body: body === undefined ? "" : JSON.stringify(body), headers: { accept: "application/x-ndjson" }, signal: AbortSignal.timeout(280_000) })
  if (r.status !== 200) throw new Error(`${method}: ${r.status} ${await r.text()}`)
  return r
}
/** One response read to its end: its time in ms. */
const once = async ({ shape, n, size }) => {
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
      }
      else end = o
    }
  }
  if (elements !== n || end?.result !== n) throw new Error(`${shape}: ${elements} elements of ${n}, end ${JSON.stringify(end)}`)
  return performance.now() - t0
}
const failures = []
try { await (await call("ping")).text() } catch (e) { failures.push(`ping: ${e.message}`) }   // (the actor made first)
for (const s of failures.length > 0 ? [] : SHAPES) {
  const times = []
  try { for (let i = 0; i < RUNS; i++) times.push(await once(s)) } catch (e) { failures.push(e.message); continue }
  const ms = [...times].sort((a, b) => a - b)[Math.floor(RUNS / 2)]
  const o = { shape: s.shape, n: s.n, size: s.size, ms: Math.round(ms), charsPerSecond: Math.round(s.n * s.size / (ms / 1000)), runs: times.map(Math.round) }
  console.log(JSON.stringify(o))
  if (o.charsPerSecond < s.min) failures.push(`${s.shape}: ${o.charsPerSecond} characters a second, under ${s.min}`)
}
if (checking) console.log(failures.length === 0 ? `ok - throughput: a reading client gets each shape at Golem's pace (${SHAPES.map((s) => `${s.shape} at least ${s.min}`).join(", ")} characters a second)` : `not ok - throughput: ${failures.join("; ")} (bounds for a server running nothing else)`)
else for (const f of failures) console.log(`# ${f}`)
process.exit(failures.length === 0 ? 0 : 1)
