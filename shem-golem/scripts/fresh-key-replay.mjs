// A fresh key drawn in a turn is drawn again the same when the turn is replayed from its oplog (ticket 32, fix 1;
// the coordinator's ruling: not on DR-5 alone). `freshKey()` draws from Golem's `generateIdempotencyKey`, documented
// as persisted and committed as it is generated. `ShemLog(<probe>).keyProbe` (traced) draws a key, says it on stdout (kept in its oplog as
// it is said), sleeps, draws a second and keeps both. The check interrupts the agent in the sleep and resumes it:
// Golem replays the turn from its oplog (no snapshot: the agent has had no turn before), and the first key kept must
// be the one said before the interrupt. A REST read of a running agent's oplog lags it: run 44cf7103's showed the
// said line only once the sleep was over (the agent Idle, no cut). So the check cuts on the agent's status instead
// (Running, or Suspended in its sleep, then CUT_AFTER more, well inside the sleep) and reads the said key afterwards, from the oplog, which keeps
// the original's line: the cut must come after the first draw (the oplog's first `generate_idempotency-key` before
// its interruption), or the run is inconclusive and said so. If it is not, the key must be derived from a recorded source instead (Golem's
// random host call, or the invocation's id), the ruling's fallback.
// First it bumps a counter BUMPS times (`keyBump`, three invocations before the probe): kept in the instance's memory,
// outside the agent's state, so an instance rebuilt from a snapshot starts it at 0. Mutant: `fresh-unrecorded` in
// receipt-retention-mutants.mjs draws keys from that counter (and a draw count), the same on a whole-oplog replay but
// not on one from a snapshot taken after the bumps: if recovery used a snapshot, the check must fail with it; if not
// (the kept count equals BUMPS), the mutant cannot differ and the check says so. Either way it reports which of
// `performance.now()`, `Date.now()` and `crypto.randomUUID()` (drawn with the first key) Golem records.
//   node scripts/fresh-key-replay.mjs <run>
import { need } from "./env.mjs"
import { execFile, execFileSync } from "node:child_process"
import { items } from "./oplog-items.mjs"

const run = process.argv[2] ?? String(Date.now())
const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const comp = execFileSync("golem", ["component", "get", ...where, "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const main = JSON.parse(comp.slice(comp.indexOf("{"))).componentId
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const cli = (args) => new Promise((resolve) => execFile("golem", args, { encoding: "utf8", timeout: 60_000 }, (e, out, err) => resolve({ ok: !e, text: `${out}${err}` })))
const agent = `ShemLog("key-probe-${run}")`
const path = `${api}/v1/components/${main}/workers/${encodeURIComponent(agent)}`
const auth = { authorization: `Bearer ${token}` }
const oplogText = async () => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${path}/oplog?count=100&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) })
    if (r.status !== 200) throw new Error(`the oplog: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    all.push(...items(j.entries))
    if (!j.next || j.entries.length === 0) return JSON.stringify(all)
    from = j.next.nextOplogIndex
  }
}
const statusOf = async () => {
  const r = await fetch(path, { headers: auth, signal: AbortSignal.timeout(10_000) })
  return r.status === 200 ? (await r.json()).status : `HTTP ${r.status}`
}
/** Bounds: the probe's sleep, its start (Running) after the trigger, the cut after that (the draw is its first step),
 *  and the replay after the resume. */
const SLEEP = 30_000, STARTED = 20_000, CUT_AFTER = 2_000, ENDS = 60_000
const BUMPS = 3
let failed = false
try {
  for (let b = 0; b < BUMPS; b++) {
    const k = await cli(["agent", "invoke", ...where, agent, "keyBump"])
    if (!k.ok) throw new Error(`keyBump: ${k.text.slice(-300)}`)
  }
  const started = await cli(["agent", "invoke", ...where, "--trigger", agent, "keyProbe", String(SLEEP)])
  if (!started.ok) throw new Error(`the probe's trigger: ${started.text.slice(-300)}`)
  // (in its probe: Running, or Suspended in its sleep, as Golem suspends an agent in a long sleep: run 626993b8's probe
  // was Suspended at every read)
  const inProbe = (s) => s === "Running" || s === "Suspended"
  let status = "never read"
  for (const by = Date.now() + STARTED; !inProbe(status); await sleep(100)) {
    status = await statusOf()
    if (!inProbe(status) && Date.now() > by) throw new Error(`the probe not running within ${STARTED} ms of its trigger (its status: ${status})`)
  }
  await sleep(CUT_AFTER)
  if (!inProbe(status = await statusOf())) throw new Error(`the probe is ${status} ${CUT_AFTER} ms after it began, not in its ${SLEEP} ms sleep: no cut`)
  const i = await cli(["agent", "interrupt", ...where, agent])
  if (!i.ok) throw new Error(`the interrupt: ${i.text.slice(-300)}`)
  await sleep(2_000)
  const r = await cli(["agent", "resume", ...where, agent])
  if (!r.ok && !/is not suspended, interrupted, idle, or retrying/.test(r.text)) throw new Error(`the resume: ${r.text.slice(-300)}`)
  let kept = ""
  for (const by = Date.now() + ENDS; kept === ""; await sleep(500)) {
    const p = await cli(["agent", "invoke", ...where, agent, "probed"])
    kept = /\{"k1".*?\}\}/.exec(p.text.replace(/\\"/g, '"'))?.[0] ?? ""
    if (kept === "" && Date.now() > by) throw new Error(`no keys kept within ${ENDS} ms of the resume (${await statusOf()})`)
  }
  const { k1, k2, bumps, sources } = JSON.parse(kept)
  // (the original's said key and the cut's place, from the oplog now: its first draw must come before its interruption)
  const entries = JSON.parse(await oplogText())
  // (the draw is Golem's recorded host call, or nothing records it: a key drawn otherwise fails here, whatever the cut,
  // the `fresh-unrecorded` mutant; solo3 on 5ef60b6f read its missing call as an inconclusive cut)
  const firstDraw = entries.findIndex((e) => /generate_idempotency-key/.test(e.entry?.functionName ?? ""))
  if (firstDraw < 0) throw new Error("the probe's turn made no generate_idempotency-key host call: its fresh keys are not drawn from a recorded source")
  const cut = entries.findIndex((e) => e.entry?.type === "Interrupted")
  if (cut < 0) throw new Error("the oplog has no interruption")
  if (firstDraw > cut) throw new Error(`inconclusive: the interrupt (entry ${cut}) came before the first draw (entry ${firstDraw}): nothing to replay`)
  const m = /key-probe first ([0-9a-f-]+) sources (\{[^}]*\})/.exec(JSON.stringify(entries.filter((e) => e.entry?.type === "Log")).replace(/\\"/g, '"'))
  if (m === null) throw new Error("the oplog keeps no said first key")
  const first = m[1], said = JSON.parse(m[2])
  const recorded = Object.keys(said).map((k) => `${k} ${sources[k] === said[k] ? "recorded" : "drawn again"}`).join(", ")
  console.log(`# fresh-key-replay: recovery ${bumps === BUMPS ? "replayed the whole oplog (the bumps replayed too): mutant fresh-unrecorded cannot differ" : `started from a snapshot (bumps ${bumps} of ${BUMPS})`}; ${recorded}`)
  if (!entries.some((e) => e.entry?.type === "Resumed" || /Resume/.test(e.entry?.type ?? ""))) throw new Error(`the oplog has no resume (its types: ${[...new Set(entries.map((e) => e.entry?.type))].join(", ")})`)
  if (k1 !== first) throw new Error(`the replayed turn drew ${k1}, not ${first}, the key it said before the interrupt: generateIdempotencyKey drew again on the replay`)
  if (k2 === k1) throw new Error(`the two draws are the same key, ${k1}`)
  console.log(`ok - fresh-key-replay: the turn replayed from its oplog drew ${first} again`)
} catch (e) { failed = true; console.log(`not ok - fresh-key-replay: ${String(e?.message ?? e).split("\n").join(" ")}`) }
process.exit(failed ? 1 : 0)
