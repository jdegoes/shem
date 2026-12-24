// A Shem actor across a server restart, and what its snapshots hold (ticket 32). Every snapshotting Shem agent keeps
// its state in an Effect `Ref`, and the Effect SDK encodes what `init` gave it with the snapshot's schema unless the
// agent gives a strategy of its own. The actor's, the sender's and the inbox's agents gave `Snapshot.ref()`; a
// function's worker gave none, so its snapshots held `{}` and a worker restored from one trapped on its next run
// (worker-pool.mjs's pool-worker-restart-generation). helperAgent now gives `Snapshot.ref()` to every snapshotting
// agent that gives none. test.sh's pool part, on its server started with --restartable.
//
// - snapshot-restart-actor: a `counter` made at START, `next` called CALLS times (START + 1 to START + CALLS). Its
//   agent's oplog from its first entry, by type, is said: its snapshots (one per invocation, the policy everyN(1)),
//   any `Error`, and its latest snapshot's data, which must hold the actor's state: its `key`. The server is killed
//   and started again on its data; `next` then answers START + CALLS + 1 (the state survived), within NEXT_BOUND, and
//   the agent's oplog since the restart holds no `Error`. Mutant `snapshot-saves-holder` (receipt-retention-mutants:
//   no agent gives a strategy, so an actor's save fails, "Missing key"): its run is what shows what Golem 1.6.5 does
//   with a snapshot save that fails, read from the two lines said ("before the restart", "after the restart").
//   node scripts/snapshot-restart.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure. Every request and process is bounded.
import { restartServer } from "./restart-server.mjs"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync, writeFileSync } from "node:fs"
import { need } from "./env.mjs"
import { items } from "./oplog-items.mjs"

const run = Number(process.argv[2] ?? Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
/** The counter's start and its calls; the restart's bound (worker-pool.mjs's RESTART_BOUND); the first call after it
 *  (its agent loaded, from its snapshot or by replay of CALLS invocations, a router made: worker-pool.mjs's
 *  REQUEST_BUDGET and 30 s). */
const START = run % 1_000_000, CALLS = 5, RESTART_BOUND = 180_000, NEXT_BOUND = 70_000

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").slice(0, 6).join(" ")}`) }
}
const say = (s) => console.log(`# snapshot-restart: ${s}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms, f) => {
  for (const by = Date.now() + ms; ; await sleep(250)) {
    const v = await f()
    if (v !== undefined && v !== false) return v
    if (Date.now() > by) throw new Error(`${what}: not within ${ms} ms`)
  }
}
const golem = (args, ms = 60_000) => new Promise((done) => execFile("golem", args, { encoding: "utf8", timeout: ms, maxBuffer: 64 * 1024 * 1024 }, (e, out, err) => done({ ok: !e, out: out ?? "", err: `${err ?? ""}${e?.message ?? ""}` })))
const component = await (async () => { const r = await golem(["component", "get", "-L", "shemgolem:effect-main", "--format", "json"]); return JSON.parse(r.out.slice(r.out.indexOf("{"))).componentId })()
const post = async (path, ms) => {
  const t0 = Date.now()
  try {
    const r = await fetch(`${base}${path}`, { method: "POST", signal: AbortSignal.timeout(ms) })
    return { status: r.status, text: await r.text(), ms: Date.now() - t0 }
  } catch (e) { return { status: 0, text: String(e), ms: Date.now() - t0 } }
}
const typeOf = (e) => e.entry?.type ?? e.entryType ?? e.type ?? ""
/** An agent's oplog entries from `from` (a few hundred here: one actor, a few calls), every page. */
const oplogOf = async (agent, from = 1) => {
  const all = []
  for (let at = from, n = 0; ; n++) {
    assert.ok(n < 100, `${agent}'s oplog: more than 100 pages`)
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${at}`, { headers: auth, signal: AbortSignal.timeout(30_000) })
    const text = await r.text()
    assert.equal(r.status, 200, `${agent}'s oplog from ${at}: ${text.slice(0, 300)}`)
    const j = JSON.parse(text)
    all.push(...items(j.entries))
    if (!j.next || (j.entries ?? []).length === 0) return all
    at = j.next.nextOplogIndex
  }
}
const byType = (es) => es.reduce((o, e) => { const t = typeOf(e); o[t] = (o[t] ?? 0) + 1; return o }, {})
const indexOf = (e) => Number(e.oplogIndex ?? e.index ?? 0)

await check("snapshot-restart-actor: an actor's snapshots hold its state, and its state survives a server restart", async () => {
  const restart = process.env.SHEM_GOLEM_RESTART
  assert.ok(restart, "no SHEM_GOLEM_RESTART: run it under scripts/golem-server.mjs --restartable")
  const key = `arg:${JSON.stringify({ start: START })}`
  const path = `/counter/${encodeURIComponent(key)}/next`
  for (let k = 1; k <= CALLS; k++) {
    const r = await post(path, 120_000)
    assert.deepEqual([r.status, r.text], [200, String(START + k)], `next ${k}: ${r.status} ${r.text.slice(0, 200)}`)
  }
  const agent = `ShemCounter(${JSON.stringify(key)})`
  const before = await oplogOf(agent)
  const snaps = before.filter((e) => /snapshot/i.test(typeOf(e)))
  const errors = before.filter((e) => /error/i.test(typeOf(e)))
  const latest = snaps.at(-1)
  const data = latest === undefined ? "" : JSON.stringify(latest).slice(0, 2000)
  say(`before the restart: ${before.length} entries ${JSON.stringify(byType(before))}; snapshots at ${JSON.stringify(snaps.map(indexOf))}; errors ${JSON.stringify(errors.map((e) => JSON.stringify(e).slice(0, 400)))}; the latest snapshot: ${data.slice(0, 1200)}`)
  const lastBefore = before.length === 0 ? 0 : indexOf(before.at(-1))
  await restartServer(RESTART_BOUND)
  const after = await post(path, NEXT_BOUND)
  const since = await oplogOf(agent, lastBefore + 1)
  say(`after the restart: next answered ${after.status} in ${after.ms} ms: ${after.text.slice(0, 200)}; ${since.length} entries since ${JSON.stringify(byType(since))}; errors ${JSON.stringify(since.filter((e) => /error/i.test(typeOf(e))).map((e) => JSON.stringify(e).slice(0, 600)))}`)
  // (the verdicts, after everything is said: what a failed save does is read from those two lines)
  assert.ok(latest !== undefined, `no snapshot of ${agent} after ${CALLS} calls, its policy everyN(1)`)
  assert.ok(data.includes('\\"key\\"') || data.includes('"key"'), `the latest snapshot does not hold the actor's state (its key): ${data.slice(0, 600)}`)
  assert.deepEqual([after.status, after.text], [200, String(START + CALLS + 1)], `next after the restart: ${after.status} ${after.text.slice(0, 300)}`)
  assert.deepEqual(since.filter((e) => /error/i.test(typeOf(e))).length, 0, `${agent} failed after the restart`)
})

process.exit(failed ? 1 : 0)
