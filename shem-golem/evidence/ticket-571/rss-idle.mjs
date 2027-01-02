// Ticket 571: whether the Golem server releases an idle agent instance's memory, and when. Run on a fresh server of its
// own as `node scripts/golem-server.mjs [--memory=<size>] --deploy -- node <this> <phase>`:
// - idle: 40 new counters (each its agent and its waker, ticket 328), then the RSS every 15 s for 300 s with nothing
//   running: is any released with time alone?
// - budget: 80 new counters, the RSS after every 10, then 120 s idle; run under a small --memory, so more instances
//   are made than the budget holds: does Golem release idle ones to make room, and do the calls still succeed (and how
//   long they take)? Then 10 calls to the first counters made, which Golem may have evicted: answered, and how fast.
// Prints one JSON line per sample, and counts of the server log's lines on evicting or suspending agents.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

const phase = process.argv[2]
const H = `${process.env.SHEM_GOLEM_HTTP.replace(/\/+$/, "")}/shem`
const LOG = process.env.SHEM_GOLEM_SERVER_LOG
let dir = process.env.SHEM_GOLEM_DATA
while (!existsSync(join(dir, "server.pid")) && dirname(dir) !== dir) dir = dirname(dir)
const pid = Number(readFileSync(join(dir, "server.pid"), "utf8").trim())
const rss = () => Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim()) * 1024
const MiB = (b) => Math.round(b / 2 ** 20)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const key = (o) => encodeURIComponent(`arg:${JSON.stringify(o)}`)
// (each answer's text kept by the counter's index: a counter made at `start` answers start + n at its nth `next`)
const answers = new Map()
const call = async (url, i) => {
  const t = Date.now(), r = await fetch(url, { method: "POST", signal: AbortSignal.timeout(300_000) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`${url}: ${r.status} ${text.slice(0, 300)}`)
  if (i !== undefined) answers.set(i, [...(answers.get(i) ?? []), text])
  return Date.now() - t
}
const run = Date.now()
const counter = (i) => `${H}/counter/${key({ start: run + i })}/next`
const out = (o) => console.log(JSON.stringify({ phase, ...o }))
const logCounts = () => {
  const text = readFileSync(LOG, "latin1").replace(/\x1b\[[0-9;]*m/g, "")
  const count = (re) => (text.match(re) ?? []).length
  return { evict: count(/evict/gi), suspend: count(/suspend/gi), memory: count(/memory/gi), oom: count(/out of memory|OutOfMemory/gi) }
}
out({ at: 0, rssMiB: MiB(rss()), note: "start" })
if (phase === "idle") {
  const ms = []
  for (let i = 0; i < 40; i++) ms.push(await call(counter(i)))
  out({ at: Date.now() - run, rssMiB: MiB(rss()), note: "40 made", medianMs: ms.sort((a, b) => a - b)[20] })
  const t0 = Date.now()
  for (let s = 15; s <= 300; s += 15) { await sleep(t0 + s * 1000 - Date.now()); out({ idleS: s, rssMiB: MiB(rss()) }) }
} else if (phase === "budget") {
  for (let b = 0; b < 8; b++) {
    const ms = []
    for (let i = b * 10; i < b * 10 + 10; i++) ms.push(await call(counter(i), i))
    out({ made: b * 10 + 10, rssMiB: MiB(rss()), medianMs: ms.sort((a, b) => a - b)[5], maxMs: ms.at(-1) })
  }
  const t0 = Date.now()
  for (let s = 15; s <= 120; s += 15) { await sleep(t0 + s * 1000 - Date.now()); out({ idleS: s, rssMiB: MiB(rss()) }) }
  const again = []
  for (let i = 0; i < 10; i++) again.push(await call(counter(i), i))
  // (each answer against the counter's known state: made at run + i, its first next answered run + i + 1, its second
  // must answer run + i + 2; an eviction that lost its state answers otherwise)
  // (an answer holds its value as a whole number, as creator-checks.mjs reads it: the body may wrap it)
  const holds = (text, value) => new RegExp(`(^|[^\\d])${value}([^\\d]|$)`).test(text)
  const wrong = [...Array(10).keys()].map((i) => [i, answers.get(i) ?? []])
    .filter(([i, got]) => got.length !== 2 || !holds(got[0], run + i + 1) || !holds(got[1], run + i + 2)).map(([i, got]) => ({ i, want: [run + i + 1, run + i + 2], got }))
  out({ note: "the first 10 called again", rssMiB: MiB(rss()), medianMs: [...again].sort((a, b) => a - b)[5], maxMs: Math.max(...again), stateKept: wrong.length === 0, wrong })
  if (wrong.length > 0) { out({ log: logCounts() }); console.log(`not ok - rss-idle budget: ${wrong.length} of 10 counters answered against their state`); process.exit(1) }
} else throw new Error(`phase: ${phase}`)
out({ log: logCounts() })
console.log(`ok - rss-idle ${phase}`)
