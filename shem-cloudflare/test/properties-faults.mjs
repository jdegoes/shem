// Property suite: fault pairs on the Cloudflare provider, under Miniflare (pass 109; the coverage matrix's proposal 2,
// the Cloudflare half of code/shem/test/properties/faults.ts). Many messages in flight to one Durable Object (the
// consistency model's actors, every message kind Effect code and handlers send), under one fault or two, of:
// - `restart`: Miniflare disposed and started again over its persisted storage;
// - `refuse`: the storage refuses the commit of the turn applying one message, once;
// - `eviction`: the object aborted (`state.abort`) at its first commit applying another object's wire;
// - `interrupt`: Effect code gives up its latest send still running;
// - `failed send`: the client's next request is lost in the network, before the Worker or after it;
// - `delay`: the client's next requests each wait 0 to 25 ms before they reach the Worker;
// at a point: `early` (1 to 3 ms after the first send), `mid` (8 to 20 ms), `during recovery` (the second fault 1 ms
// after the first). The oracle, once quiet: the consistency judge (one serial order; each message applied once, at
// least once after a restart or an eviction, at most once where a fault cut it; none lost, none invented; Http.provider's
// triggers and calls triggered at a time too, kept by the Worker before they return), and no leaked bookkeeping: the actor's storage keeps no
// outbox entry (`out:`) and no timer (`timer:`) once everything has gone.
// Environment: SHEM_PROPERTY_SEED, SHEM_PROPERTY_DEBUG, SHEM_PROPERTY_FAST=1 (each shape once: `npm test`),
// SHEM_FAULTS_CASE=<JSON> (one case).
import { rmSync } from "node:fs"
import { join } from "node:path"
import { inspect } from "node:util"
import { Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { Actor, Call, Fn, Http, Method, Mode, ShemProvider, Timer } from "shem"
import { caseOf, CONCURRENCY, drive, judge, KINDS, makeConsistency } from "shem/test-properties/consistency"
import { combinations, Coverage, dimension, rng, seedOf, take, verdict as keepVerdict } from "shem/test-properties/shapes"
import { buildWorker } from "./consistency-worker.mjs"
import { send } from "./send.mjs"
import { tempDir } from "./temp.mjs"

let failures = 0
const show = (v) => inspect(v, { depth: 12, breakLength: 160, maxArrayLength: 30, maxStringLength: 200 })
const { dir, make } = await buildWorker("shem-cf-faults-")
const { Cons, Relay } = makeConsistency(Schema, Actor, Call, Method, Mode, Timer, Fn)
// (Http.provider's trigger and triggerAt return once the Worker has kept the call, tickets 21 and 25: judged durable)
const delivery = {}
const FAULTS = ["restart", "refuse", "eviction", "interrupt", "failed send", "delay"]
const POINTS = ["early", "mid", "during recovery"]
const fired = new Map()
let runs = 0
const sleep = (ms) => new Promise((res) => setTimeout(res, ms))
const quiet = async (f) => {
  if (process.env.SHEM_FAULTS_LOUD) return f()
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  try { return await f() } finally { Object.assign(console, saved) }
}
// (the network's randomness, a delay's length and whether a lost request reached the Worker, is drawn from the case's
// own stream, named by `f.net` from the property seed and the case's row: a failing case replays as it ran)
const onWorker = (f) => quiet(async () => {
  if (f.net === undefined) throw new Error("a case names its random stream, net")
  const nr = rng(seedOf(f.net))
  const persist = tempDir(join(dir, "persist-"))
  const kinds = [f.first, ...(f.second !== "none" ? [f.second] : [])]
  for (const k of kinds) fired.set(k, (fired.get(k) ?? 0) + 1)
  const refuse = kinds.includes("refuse") ? f.c.msgs.filter((m) => m.refuse).map((m) => m.id).join(",") : ""
  let mf = make(persist, { REFUSE: refuse, EVICT: kinds.includes("eviction") ? "1" : "0", SEED: `${f.net}:echo` })
  const r = `cff${++runs}-${Date.now()}`
  const net = { delay: 0, fail: 0 }
  const fetch = async (input, init) => {
    if (net.delay > 0) { net.delay--; await sleep(Math.floor(nr() * 26)) }
    if (net.fail > 0) {
      net.fail--
      if (nr() < 0.5) throw new TypeError("fetch failed (the request was lost)")
      await send(mf, input, init)
      throw new TypeError("fetch failed (the response was lost)")
    }
    return send(mf, input, init)
  }
  const scope = Effect.runSync(Scope.make())
  const ctx = await Effect.runPromise(Layer.buildWithScope(ShemProvider.remote({ actors: [Cons, Relay] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch })), Layer.provide(Logger.layer([]))), scope))
  const inCtx = (e) => Effect.suspend(() => Effect.provide(e, ctx))
  const faults = { refused: [], restarted: false, interrupted: [] }
  // (the read before a restart closes the refusals, `?close`, and fails if unanswered: what this Miniflare refused
  // goes with it. The read after the run finds nothing more to close, the next Miniflare refusing nothing)
  const takeFaults = (x) => { for (const id of x.refused) if (!faults.refused.includes(id)) faults.refused.push(id); if (x.evicted) faults.restarted = true }
  const readFaults = async () => { try { takeFaults(await (await send(mf, "http://shem/__faults")).json()) } catch { /* gone */ } }
  const closeFaults = async () => takeFaults(await (await send(mf, "http://shem/__faults?close")).json())
  const restart = Effect.promise(async () => { await closeFaults(); await mf.dispose(); mf = make(persist, { REFUSE: "", EVICT: "0", SEED: `${f.net}:echo:restarted` }) })
  // (a failed send or a delay: the network's next requests; a lost request or answer makes its message a maybe)
  const schedule = kinds.flatMap((k, i) => k === "refuse" || k === "eviction" ? [] : [{ after: f.at[i], kind: k === "restart" ? "restart" : k,
    ...(k === "restart" ? { act: restart } : k === "failed send" ? { act: Effect.sync(() => { net.fail = 1; faults.restarted = true }) } : k === "delay" ? { act: Effect.sync(() => { net.delay = 6 }) } : {}) }])
  try {
    const o = await Effect.runPromise(drive({ Effect, Exit, Fiber, Actor, Cons, Relay, inCtx, settle: 6000, schedule }, f.c, r, faults))
    await readFaults()
    // (bookkeeping once quiet: what the actor's storage keeps)
    await sleep(300)
    const leaks = []
    try {
      const keys = await (await send(mf, `http://shem/__keys?name=${encodeURIComponent(`cnsact/arg:${JSON.stringify({ r })}`)}`)).json()
      for (const k of keys) if (k.startsWith("out:") || k.startsWith("timer:")) leaks.push(`the actor's storage keeps ${k}`)
    } catch (e) { leaks.push(`its storage could not be listed: ${String(e).slice(0, 120)}`) }
    return { o: { ...o, refused: faults.refused, restarted: faults.restarted }, leaks }
  } finally { await Effect.runPromise(Scope.close(scope, Exit.void)); await mf.dispose(); rmSync(persist, { recursive: true, force: true }) }
})
const showCase = (f) => `${f.first}${f.second !== "none" ? ` and ${f.second}` : ""} (${f.point}, at ${f.at.join(", ")} ms): ${f.c.msgs.map((m) => `${m.id} ${m.kind}/${m.method} from ${m.via} ${m.sender}${m.refuse ? " (refused)" : ""}`).join(", ")}\n    as JSON: ${JSON.stringify(f)}`
const verdict = (x, f) => judge(f.c, x.o, show, delivery) ?? (x.leaks.length > 0 ? `once quiet: ${x.leaks.slice(0, 3).join("; ")}` : undefined)
const check = async (f) => {
  const x = await onWorker(f)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(f)}\n# ${show(x)}`)
  return verdict(x, f)
}

const started = Date.now()
try {
  if (process.env.SHEM_FAULTS_CASE) {
    const f = JSON.parse(process.env.SHEM_FAULTS_CASE)
    console.log(showCase(f))
    const x = await onWorker(f)
    console.log(show(x))
    console.log(`judged: ${verdict(x, f) ?? "holds"}`)
  } else {
    const dims = [dimension("first fault", FAULTS), dimension("second fault", ["none", ...FAULTS]), dimension("point", POINTS), dimension("kind", KINDS), dimension("concurrency", CONCURRENCY)]
    const cov = new Coverage("cloudflare faults", dims, () => { failures++ })
    // (the rows picked from a stream of their own, each case drawn from one of its own, from the seed and its index: a
    // case never depends on the cases before it, so a shard of this file, shards.ts, makes the whole run's cases)
    const seed = process.env.SHEM_PROPERTY_SEED ?? "shem"
    const rows = combinations(dims, 0, rng(seedOf(`${seed}:cloudflare-faults:rows`)))
    const bad = []
    for (const [i, row] of rows.entries()) {
      const r = rng(seedOf(`${seed}:cloudflare-faults:${i}`))
      const refuse = row["first fault"] === "refuse" || row["second fault"] === "refuse"
      const c = caseOf(r, { kind: row.kind, concurrency: row.concurrency, turn: refuse ? "a refused store write" : "one turn" }, (k) => k !== "submit")
      const first = row.point === "early" ? 1 + Math.floor(r() * 3) : 8 + Math.floor(r() * 13)
      const f = { first: row["first fault"], second: row["second fault"], point: row.point, c, at: [first, row.point === "during recovery" ? first + 1 : first + 5 + Math.floor(r() * 10)],
        net: `${process.env.SHEM_PROPERTY_SEED ?? "shem"}:cloudflare-faults:net:${i}` }
      // (the next case of the file's whole list: a shard runs, and sees, only its own)
      const { mine, planted } = take(`${JSON.stringify(row)}\u0000${JSON.stringify(f)}`)
      if (!mine) continue
      cov.saw(row)
      const why = planted ?? await check(f)
      if (why !== undefined) bad.push(`${why}\n    case: ${showCase(f)}`)
    }
    const name = "cloudflare faults: many messages in flight to one Durable Object under every fault and pair of faults (restart, refuse, eviction, interrupt, failed send, delay) at every point: one serial order, each applied once (at least once after a restart, at most once where cut), none lost, nothing leaked"
    keepVerdict({ kind: "pass", name, style: "shapes", total: rows.length, failures: bad })
    if (bad.length > 0) failures++
    cov.report()
    console.log(`# ${rows.length} cases; faults ${[...fired].map(([k, n]) => `${k} ${n}`).join(", ")}; ran in ${Date.now() - started} ms`)
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failures > 0 ? 1 : 0)
