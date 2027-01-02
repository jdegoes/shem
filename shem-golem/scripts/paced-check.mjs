// A check's stream, paced and bounded (scripts/paced.mjs, ticket 610), judged by order:
//   paced-held: with every request held, the stream sends `cap` of them and then waits at the cap: it sends no more;
//   paced-release: one request answered, it sends exactly one more, and waits at the cap again;
//   paced-stop: stopped while it waits at the cap, it returns without sending again, its requests still held;
//   paced-deploy-check: deploy-check's router, probe and re-attach streams go through `paced` (its `stream`), capped
//     at STREAM_CAP, and none is sent on a clock alone.
// Mutants, each must be caught: `unbounded` (the cap never waited at: the streams as they were before the ticket),
// `stop-ignored` (a wait at the cap not ended by `stop`), `router-unpaced` (deploy-check's router stream sent on a
// clock alone again).
//   node scripts/paced-check.mjs [--mutants]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

const here = new URL(".", import.meta.url)
const SRC = readFileSync(new URL("paced.mjs", here), "utf8")
const DEPLOY = readFileSync(new URL("deploy-check.mjs", here), "utf8")
const CAP = 5
// (microtasks drained: a queue's order, not a time)
const drained = () => new Promise((r) => setImmediate(r))

const load = async (text) => {
  const dir = mkdtempSync(join(tmpdir(), "paced-"))
  try { writeFileSync(join(dir, "paced.mjs"), text); return (await import(join(dir, "paced.mjs"))).paced }
  finally { rmSync(dir, { recursive: true, force: true }) }
}

/** The stream's behaviour, each failure named by its check. */
const behaviour = async (text) => {
  const paced = await load(text)
  const bad = []
  const held = []
  let sends = 0, going = true, over, stop
  const overshot = new Promise((r) => { over = r })
  const stopped = new Promise((r) => { stop = r })
  let atCap = () => {}
  const waits = () => new Promise((r) => { atCap = r })
  let wait = waits()
  let returned = false
  const run = paced({
    every: 0, cap: CAP, going: () => going, stop: stopped,
    send: () => { sends++; if (sends > CAP + 1) over(); return new Promise((r) => held.push(r)) },
    onCap: (n) => atCap(n)
  }).then(() => { returned = true })
  // paced-held
  const first = await Promise.race([wait.then((n) => ({ n })), overshot.then(() => ({ over: true }))])
  if (first.over || sends !== CAP || first.n !== CAP) { bad.push(`paced-held: ${sends} requests sent with every one held, the cap ${CAP}${first.over ? ", and it went on sending" : ""}`); going = false; stop(); return bad }
  // paced-release
  wait = waits()
  held.shift()()
  const second = await Promise.race([wait.then((n) => ({ n })), overshot.then(() => ({ over: true }))])
  if (second.over || sends !== CAP + 1 || second.n !== CAP) bad.push(`paced-release: one request answered, ${sends - CAP} more sent, not exactly one`)
  // paced-stop
  const before = sends
  going = false
  stop()
  await drained()
  if (!returned) bad.push("paced-stop: stopped while it waited at the cap, it did not return while its requests were held")
  if (sends !== before) bad.push(`paced-stop: ${sends - before} sent after it was stopped`)
  for (const r of held.splice(0)) r()
  await run
  return bad
}

/** deploy-check's streams, from its text. */
const wiring = (text) => {
  const bad = []
  if (!/\bSTREAM_CAP = Math\.ceil\(GOLEM_HOLD \/ EVERY\) \+ 1/.test(text)) bad.push("paced-deploy-check: no STREAM_CAP")
  if (!/paced\(\{[^}]*cap: STREAM_CAP/.test(text)) bad.push("paced-deploy-check: its streams not paced at STREAM_CAP")
  for (const [name, call] of [["router", "request(i, t)"], ["probe", "probeRequest(i, t)"], ["reattach", "reattach(i)"]]) {
    const lines = text.split("\n").filter((l) => l.includes(call) && /results\.push/.test(l))
    if (lines.length === 0) bad.push(`paced-deploy-check: no ${name} stream`)
    for (const l of lines) if (!l.includes(`stream("${name}"`)) bad.push(`paced-deploy-check: the ${name} stream is not paced: ${l.trim().slice(0, 120)}`)
  }
  return bad
}

let failed = false
const verdict = (name, bad) => {
  if (bad.length) { failed = true; console.log(`not ok - ${name}: ${bad.join("; ")}`) } else console.log(`ok - ${name}`)
}
verdict("paced: held, released and stopped by order, at most its cap out", await behaviour(SRC))
verdict("paced-deploy-check: router, probe and re-attach streams paced at STREAM_CAP", wiring(DEPLOY))

if (process.argv.includes("--mutants")) {
  const mutants = [
    { name: "unbounded", file: "paced", from: "if (out.size >= cap) {", to: "if (false) {", expect: "paced-held" },
    { name: "stop-ignored", file: "paced", from: "await Promise.race(stop === undefined ? out : [...out, stop])", to: "await Promise.race(out)", expect: "paced-stop" },
    { name: "router-unpaced", file: "deploy", from: 'stream("router", (i) => { const t = Date.now(), x = request(i, t); results.push(x, twin("router", i, t)); return x })',
      to: '(async () => { for (let i = 0; streaming; i++) { const t = Date.now(); results.push(request(i, t), twin("router", i, t)); await new Promise((r) => setTimeout(r, EVERY)) } })()', expect: "paced-deploy-check" }
  ]
  for (const m of mutants) {
    const text = m.file === "paced" ? SRC : DEPLOY
    if (!text.includes(m.from)) { failed = true; console.log(`not ok - paced mutant ${m.name}: its text is not in the source`); continue }
    const edited = text.replace(m.from, m.to)
    const bad = m.file === "paced" ? await behaviour(edited) : wiring(edited)
    // (caught by the check it is for, and only by it: the check names cut at their first colon)
    const names = [...new Set(bad.map((b) => b.split(":")[0]))]
    const caught = names.length === 1 && names[0] === m.expect
    if (!caught) failed = true
    console.log(`${caught ? "ok" : "not ok"} - paced mutant ${m.name} ${caught ? "caught" : "not caught as expected"} (${names.join(", ") || "nothing failed"})`)
  }
}
process.exit(failed ? 1 : 0)
