// Property suite: per-actor consistency on the Cloudflare provider, under Miniflare (the Cloudflare half of
// code/shem/test/properties/consistency.ts; pass 109, decision 293). Many messages in flight to one actor (a Durable
// Object), by every kind Effect code reaches it with through `Http.provider` over the Worker (call, trigger, triggerAt
// past, now and ahead; `submit`, then re-attached: the Worker keeps receipts since ticket 15) and every kind a handler has (a
// request, a triggered request, a timer, a stream's element, a function's answer), from one sender, k senders, the
// actor itself, or mixed, on a one-turn method, a multi-turn invocation, a turn that throws, or a turn whose commit the
// storage refuses; with Miniflare restarted over its persisted storage while messages are in flight, or the object
// evicted (`state.abort`, once) at its first commit applying another object's wire. The final log and every answer must
// fit one serial order, each message applied once (at least once after a restart or an eviction), none lost, none
// invented.
//
// The actors, the generator, the driver and the judge are Shem's own (`shem/test-properties/consistency`), and the
// shapes helpers too (`shem/test-properties/shapes`): one definition for every provider. Each check prints `ok - <name>`
// or `not ok - <name>`.
// Environment: SHEM_PROPERTY_SEED, SHEM_PROPERTY_DEBUG, SHEM_PROPERTY_FAST=1 (each shape once: `npm test`),
// SHEM_CONSISTENCY_CASE=<JSON> (one case).
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inspect } from "node:util"
import { buildWorker } from "./consistency-worker.mjs"
import { send } from "./send.mjs"
import { Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { Actor, Call, Fn, Http, Invocation, Method, Mode, ShemProvider, Timer } from "shem"
import { caseOf, CONCURRENCY, drive, judge, KINDS, makeConsistency, TURNS } from "shem/test-properties/consistency"
import { tempDir } from "./temp.mjs"
// (Effect code reaches the Worker through Http.provider, whose trigger and triggerAt return once the Worker has kept the
// call (tickets 21 and 25): judged durable, as on every provider)
const delivery = {}
import { combinations, Coverage, diagonal, dimension, rng, seedOf, take, verdict as keepVerdict } from "shem/test-properties/shapes"

let failures = 0
const show = (v) => inspect(v, { depth: 12, breakLength: 160, maxArrayLength: 30, maxStringLength: 200 })
const { dir, make } = await buildWorker("shem-cf-consistency-")
const { Cons, Relay } = makeConsistency(Schema, Actor, Call, Method, Mode, Timer, Fn)

const WHERE = ["Cloudflare", "Cloudflare restarted", "Cloudflare evicted"]
let runs = 0
const fired = { refusals: 0, restarts: 0, evictions: 0 }
const quiet = async (f) => {
  if (process.env.SHEM_CONSISTENCY_LOUD) return f()
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  try { return await f() } finally { Object.assign(console, saved) }
}
const onWorker = (where, c) => quiet(async () => {
  const persist = tempDir(join(dir, "persist-"))
  const refuse = c.msgs.filter((m) => m.refuse).map((m) => m.id).join(",")
  // (the run's randomness, when the restart comes and Echo's delays, from a stream of the seed, the provider and the
  // case: a failing case replays)
  const stream = `${process.env.SHEM_PROPERTY_SEED ?? "shem"}:cloudflare-consistency:run:${where}:${JSON.stringify(c)}`
  let mf = make(persist, { REFUSE: refuse, EVICT: where === "Cloudflare evicted" ? "1" : "0", SEED: `${stream}:echo` })
  const r = `cf${++runs}-${Date.now()}`
  const scope = Effect.runSync(Scope.make())
  const ctx = await Effect.runPromise(Layer.buildWithScope(ShemProvider.remote({ actors: [Cons, Relay] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch: (input, init) => send(mf, input, init) })), Layer.provide(Logger.layer([]))), scope))
  const inCtx = (e) => Effect.suspend(() => Effect.provide(e, ctx))
  const faults = { refused: [], restarted: false }
  // (the read before a restart closes the refusals, `?close`, and fails if unanswered: what this Miniflare refused
  // goes with it. The read after the run finds nothing more to close, the next Miniflare refusing nothing)
  const takeFaults = (x) => { for (const id of x.refused) if (!faults.refused.includes(id)) faults.refused.push(id); if (x.evicted) faults.restarted = true }
  const readFaults = async () => { try { takeFaults(await (await send(mf, "http://shem/__faults")).json()) } catch { /* gone */ } }
  const closeFaults = async () => takeFaults(await (await send(mf, "http://shem/__faults?close")).json())
  // (a restart: what the first Miniflare refused is read first; the next one refuses nothing more, and evicts nothing)
  const restart = Effect.promise(async () => { await closeFaults(); await mf.dispose(); mf = make(persist, { REFUSE: "", EVICT: "0", SEED: `${stream}:echo:restarted` }) })
  try {
    const o = await Effect.runPromise(drive({ Effect, Exit, Fiber, Actor, Invocation, Cons, Relay, inCtx, settle: 6000, random: rng(seedOf(stream)), ...(where === "Cloudflare restarted" ? { restart, restartWithin: 30 } : {}) }, c, r, faults))
    await readFaults()
    fired.refusals += faults.refused.length
    if (where === "Cloudflare restarted") fired.restarts++
    if (where === "Cloudflare evicted" && faults.restarted) fired.evictions++
    return { ...o, refused: faults.refused, restarted: faults.restarted }
  } finally { await Effect.runPromise(Scope.close(scope, Exit.void)); await mf.dispose(); rmSync(persist, { recursive: true, force: true }) }
})

const showCase = (where, c) => `${where}: ${c.msgs.map((m) => `${m.id} ${m.kind}/${m.method} from ${m.via} ${m.sender}${m.refuse ? " (refused)" : ""}`).join(", ")}\n    as JSON: ${JSON.stringify({ where, c })}`
const check = async (where, c) => {
  const o = await onWorker(where, c)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(where, c)}\n# ${show(o)}`)
  return judge(c, o, show, delivery)
}

const fast = process.env.SHEM_PROPERTY_FAST === "1"
const started = Date.now()
try {
  if (process.env.SHEM_CONSISTENCY_CASE) {
    const { where, c } = JSON.parse(process.env.SHEM_CONSISTENCY_CASE)
    console.log(showCase(where, c))
    const o = await onWorker(where, c)
    console.log(show(o))
    console.log(`judged: ${judge(c, o, show, delivery) ?? "holds"}`)
  } else {
    const dims = [dimension("where", WHERE), dimension("kind", KINDS), dimension("concurrency", CONCURRENCY), dimension("turn", TURNS)]
    const cov = new Coverage("cloudflare consistency", dims, () => { failures++ })
    // (the rows picked from a stream of their own, each case drawn from one of its own, from the seed and its index: a
    // case never depends on the cases before it, so a shard of this file, shards.ts, makes the whole run's cases)
    const seed = process.env.SHEM_PROPERTY_SEED ?? "shem"
    const rows = fast ? diagonal(dims) : combinations(dims, 0, rng(seedOf(`${seed}:cloudflare-consistency:rows`)))
    const bad = []
    for (const [i, row] of rows.entries()) {
      const c = caseOf(rng(seedOf(`${seed}:cloudflare-consistency:${i}`)), { kind: row.kind, concurrency: row.concurrency, turn: row.turn }, () => true, fast ? 4 : 6)
      // (the next case of the file's whole list: a shard runs, and sees, only its own)
      const { mine, planted } = take(`${JSON.stringify(row)}\u0000${JSON.stringify(c)}`)
      if (!mine) continue
      cov.saw(row)
      const why = planted ?? await check(row.where, c)
      if (why !== undefined) bad.push(`${why}\n    case: ${showCase(row.where, c)}`)
    }
    const name = "cloudflare consistency: many messages in flight to one Durable Object, every kind, restarted or evicted: the log and every answer fit one serial order, each applied once (at least once after a restart or an eviction), none lost, none invented"
    keepVerdict({ kind: "pass", name, style: "shapes", total: rows.length, failures: bad })
    if (bad.length > 0) failures++
    cov.report()
    const firedCov = new Coverage("cloudflare consistency / fired", [dimension("fault", ["a refused commit", "a restart", "an eviction"])], () => { failures++ })
    // (each fault that fell, counted: a shard's counts sum to the whole run's)
    for (let j = 0; j < fired.refusals; j++) firedCov.see("fault", "a refused commit")
    for (let j = 0; j < fired.restarts; j++) firedCov.see("fault", "a restart")
    for (let j = 0; j < fired.evictions; j++) firedCov.see("fault", "an eviction")
    firedCov.report()
    console.log(`# ${rows.length} cases; ${fired.refusals} refusals, ${fired.restarts} restarts, ${fired.evictions} evictions fell; ran in ${Date.now() - started} ms`)
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failures > 0 ? 1 : 0)
