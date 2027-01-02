// Exactly once for outside retries (ticket 32, Invariant Q): an outside caller's retry of a call through a waiter
// (Golem's CLI, `golem agent invoke --idempotency-key`, the same key, the same waiter's id) is attached to the call it
// retries, never run again. Each retry gets a fresh waiter and a fresh `ext-` inbox; only the invocation's key is
// derived from the outside key (`OUTSIDE_KEY_BASE`), never a deletable agent's name. `once.go` counts each run in the
// tally `once-<name>` (`HbTally`), emits 1, sleeps, emits 2 and ends "done".
//
// OR-a outside-retry-running: a retry while the call runs gives one run (the tally is 1) and the same outcome on both.
// OR-b outside-retry-finished: a retry after it ended, within its retention, gives the same outcome, no second run.
// OR-c outside-retry-at-delete: retries timed around the first inbox's deletion (it deletes itself once its waiter has
//   ended and the actor has let it go) cause no server abort (the server answers, and its log has no G32 abort) and
//   still one run.
// OR-d outside-retry-big-argument: a call whose argument is over 1 MiB (1.5 MiB of padding), sent and retried through
//   Golem's REST API (`invoke-agent`, mode `await`, the same `Idempotency-Key`; the CLI's argument list cannot hold it),
//   runs once when the waiter has its key. Golem leaves such an invocation's entry out of an oplog page and its route
//   for one entry answers 404 (G40), so the key comes from the invocation context if Golem puts it there; if it is read
//   from neither, the waiter says so in its log "outside-key-unread" (`/~log/outside-key-unread`), and the check prints
//   `skip - outside-retry-big-argument: waits on Golem G40 (ticket 99)` with the two runs that follow. Two runs not so
//   counted fail.
//
// Mutants (each applied to src/shem-golem.ts, statically caught by scripts/outside-check.mjs --mutants, and by these
// checks on a server): `key-not-derived` (the waiter's invocation key fresh, as before: OR-a and OR-b count two runs);
// `inbox-from-key` (the waiter's inbox named from the outside key: a retry calls into the first inbox while it deletes
// itself, OR-c's abort, G32).
//
//   node scripts/outside-retry.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on any failure.
import { need } from "./env.mjs"
import { execFile, execFileSync } from "node:child_process"
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const run = Number(process.argv[2])
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
/** A wake-up's lateness through Golem's scheduler, measured up to 4.1 s (README, Timers); a REST read's bound
 *  (`REST_TIMEOUT`), which the waiter's read of its own oplog takes at most. */
const WAKE_LATE = 4_100, REST_TIMEOUT = 10_000
const MILLIS = 4_000
/** A call answers within its sleep, a wake-up's lateness twice, and two REST reads (the waiter's key, the actor's
 *  first look at its deployment). */
const CALL_BOUND = MILLIS + 2 * WAKE_LATE + 2 * REST_TIMEOUT
/** A retry of an ended call answers within its waiter's REST read and a delivery. */
const RETRY_BOUND = 2 * REST_TIMEOUT
/** Retries timed around the first inbox's deletion: from its waiter's end, the actor's watch lets it go within a
 *  lease read (`LEASE_EVERY` looks of `ROUTER_SWEEP`), so these offsets span it. */
const AROUND_DELETE = [0, 100, 250, 500, 1_000, 1_500, 2_500]
let failed = false
/** A check that ends in its skip line (said already) rather than ok. */
class Skip extends Error {}
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { if (e instanceof Skip) return; failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
/** `once.go` through the waiter `ShemCall("<waiter>")`, by the CLI with the idempotency key, bounded. */
const go = (waiter, key, name, bound) => new Promise((resolve) => {
  const t0 = Date.now()
  execFile("golem", ["agent", "invoke", "-L", "--idempotency-key", key, `ShemCall("${waiter}")`, "invoke", "once", `arg:{"run":${run}}`, "go", JSON.stringify({ name, millis: MILLIS })],
    { encoding: "utf8", timeout: bound }, (e, out, err) => resolve({ text: String(out || err || e?.message).trim(), ms: Date.now() - t0, killed: e?.killed === true }))
})
/** The outcome in a CLI answer: its last line, the waiter's JSON. */
const outcome = (r) => r.text.split("\n").filter((l) => l.includes("_tag")).at(-1) ?? r.text
const total = async (name) => {
  const r = await fetch(`${base}/hbtally/${encodeURIComponent(`arg:${JSON.stringify({ name: `once-${name}` })}`)}/total`, { method: "POST", signal: ownSignal(RETRY_BOUND, routeOwn(`${base}/hbtally/${encodeURIComponent(`arg:${JSON.stringify({ name: `once-${name}` })}`)}/total`)) })
  const t = await r.text()
  const n = Number(/(-?\d+)/.exec(t)?.[1])
  if (r.status !== 200 || !Number.isFinite(n)) throw new Error(`the tally once-${name}: ${r.status} ${t.slice(0, 200)}`)
  return n
}
const sameDone = (a, b) => {
  for (const r of [a, b]) if (!r.text.includes("done")) throw new Error(`no "done" in ${r.ms} ms${r.killed ? " (cut off)" : ""}: ${r.text.slice(-300)}`)
  if (outcome(a) !== outcome(b)) throw new Error(`two outcomes: ${outcome(a).slice(-200)} and ${outcome(b).slice(-200)}`)
}
/** The server log's lines since `from` (bytes) that say Golem aborted (G32), ANSI colours stripped. */
const logSize = () => { const log = process.env.SHEM_GOLEM_SERVER_LOG; return log && existsSync(log) ? statSync(log).size : 0 }
const abortsSince = (from) => {
  const log = process.env.SHEM_GOLEM_SERVER_LOG
  if (!log || !existsSync(log)) return []
  const fd = openSync(log, "r")
  try {
    const size = statSync(log).size, n = Math.max(0, size - from), buffer = Buffer.alloc(n)
    readSync(fd, buffer, 0, n, from)
    return buffer.toString("utf8").replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter((l) => /panicked|aborting|SIGABRT|fatal runtime error/i.test(l))
  } finally { closeSync(fd) }
}
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms))

await check("outside-retry-running", async () => {
  const key = `${run}-or-a-${Date.now()}`
  const first = go(`${run}-or-a`, key, `a${run}`, CALL_BOUND)
  await wait(MILLIS / 4)
  const retry = go(`${run}-or-a`, key, `a${run}`, CALL_BOUND)
  sameDone(await first, await retry)
  const n = await total(`a${run}`)
  if (n !== 1) throw new Error(`${n} runs for one call and its retry`)
})

await check("outside-retry-finished", async () => {
  const key = `${run}-or-b-${Date.now()}`
  const first = await go(`${run}-or-b`, key, `b${run}`, CALL_BOUND)
  const retry = await go(`${run}-or-b`, key, `b${run}`, RETRY_BOUND)
  sameDone(first, retry)
  if (retry.ms > RETRY_BOUND) throw new Error(`the retry took ${retry.ms} ms (bound ${RETRY_BOUND}): it ran again?`)
  const n = await total(`b${run}`)
  if (n !== 1) throw new Error(`${n} runs for one call and its retry`)
})

const BIG = 1.5 * 1024 * 1024
const restApi = need("SHEM_GOLEM_API_URL").replace(/\/+$/, ""), token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
/** `once.go` through the waiter by Golem's REST API, awaited, with the idempotency key, its argument padded to `BIG`. */
const goRest = async (envName, waiter, key, name, bound) => {
  const t0 = Date.now()
  const argument = JSON.stringify({ name, millis: MILLIS, pad: "x".repeat(BIG) })
  const string = (value) => ({ kind: "string", value })
  try {
    const r = await fetch(`${restApi}/v1/agents/invoke-agent`, { method: "POST", signal: AbortSignal.timeout(bound),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ appName: "shemgolem", envName, agentTypeName: "ShemCall", mode: "await", methodName: "invoke",
        parameters: { kind: "record", value: { fields: [string(waiter)] } },
        methodParameters: { kind: "record", value: { fields: [string("once"), string(`arg:{"run":${run}}`), string("go"), string(argument)] } } }) })
    return { text: `${r.status} ${await r.text()}`, ms: Date.now() - t0, killed: false }
  } catch (e) { return { text: String(e), ms: Date.now() - t0, killed: true } }
}
const unreadKeys = async () => {
  const r = await fetch(`${base}/~log/outside-key-unread`, { method: "POST", signal: ownSignal(RETRY_BOUND, routeOwn(`${base}/~log/outside-key-unread`)) })
  const t = await r.text()
  if (r.status !== 200) throw new Error(`~log/outside-key-unread: ${r.status} ${t.slice(0, 200)}`)
  return JSON.parse(t).entries ?? []
}

await check("outside-retry-big-argument", async () => {
  // (the environment's name, from the component's environment, as the G32 repro reads it)
  const out = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", timeout: 60_000 })
  const component = JSON.parse(out.slice(out.indexOf("{")))
  const env = await fetch(`${restApi}/v1/envs/${component.environmentId}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(RETRY_BOUND) }).then((r) => r.json())
  const envName = env.name
  const key = `${run}-or-d-${Date.now()}`, before = (await unreadKeys()).length
  const first = goRest(envName, `${run}-or-d`, key, `d${run}`, CALL_BOUND)
  await wait(MILLIS / 4)
  const retry = goRest(envName, `${run}-or-d`, key, `d${run}`, CALL_BOUND)
  sameDone(await first, await retry)
  const n = await total(`d${run}`)
  if (n === 1) return
  const unread = (await unreadKeys()).slice(before)
  if (n === 2 && unread.some((e) => /G40/.test(e.text))) { console.log(`skip - outside-retry-big-argument: waits on Golem G40 (ticket 99): its key unread (${unread[0].text}), so ${n} runs`); throw new Skip() }
  throw new Error(`${n} runs for one call and its retry, the key unread ${unread.length} time(s)`)
})

await check("outside-retry-at-delete", async () => {
  const from = logSize()
  const key = `${run}-or-c-${Date.now()}`
  const first = await go(`${run}-or-c`, key, `c${run}`, CALL_BOUND)
  const t0 = Date.now()
  const retries = await Promise.all(AROUND_DELETE.map(async (at) => { await wait(at - (Date.now() - t0)); return go(`${run}-or-c`, key, `c${run}`, RETRY_BOUND) }))
  for (const r of retries) sameDone(first, r)
  const aborts = abortsSince(from)
  if (aborts.length > 0) throw new Error(`the server aborted: ${aborts[0].slice(0, 300)}`)
  const n = await total(`c${run}`)
  if (n !== 1) throw new Error(`${n} runs for one call and its ${retries.length} retries`)
})
process.exit(failed ? 1 : 0)
