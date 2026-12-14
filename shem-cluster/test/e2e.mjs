// End-to-end test of Shem on Effect Cluster: three runner processes
// (dist/src/main.js) share one SQLite database, each on its own ports, and
// an HTTP client drives them. It checks each mapping (counter state, a
// function, actor to actor, timers, a stream, a self-call), then failover
// (a runner killed while it holds actors with pending timers and long
// function calls) and a restart of every runner. Prints `ok - <name>` or
// `not ok - <name>`; exits non-zero on a failure. Build first (npm run e2e).
import { spawn } from "node:child_process"
import { mkdtempSync, openSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Layer } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, ShemProvider } from "shem"
import { Counter, Ticker } from "../dist/src/app.js"

const here = dirname(fileURLToPath(import.meta.url))
const main = join(here, "..", "dist", "src", "main.js")
const dir = mkdtempSync(join(tmpdir(), "shem-cluster-e2e-"))
const sqlite = join(dir, "cluster.db")
const base = 20000 + Math.floor(Math.random() * 20000)
const runners = [0, 1, 2].map((i) => ({ name: `r${i + 1}`, port: base + i, http: base + 100 + i, admin: base + 200 + i, proc: undefined }))
const run = Date.now()
let failed = false

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (r) => join(dir, `${r.name}.log`)
const start = (r) => {
  try { r.logFrom = readFileSync(log(r), "utf8").length } catch { r.logFrom = 0 }
  r.proc = spawn(process.execPath, [main, "--sqlite", sqlite, "--port", String(r.port), "--http", String(r.http), "--admin", String(r.admin)],
    { stdio: ["ignore", openSync(log(r), "a"), openSync(log(r), "a")] })
  r.proc.unref()
  r.exited = new Promise((resolve) => r.proc.once("exit", resolve))
}
const stop = async (r, signal) => {
  if (!r.proc || r.proc.exitCode !== null) return
  r.proc.kill(signal)
  await Promise.race([r.exited, sleep(20000)])
  // (one that did not exit is killed, and said so: a stop that hung is a failure, not a stop)
  if (r.proc.exitCode === null && r.proc.signalCode === null) { r.forced = signal; r.proc.kill("SIGKILL"); await r.exited }
}
const cleanup = async () => {
  for (const r of runners) if (r.proc && r.proc.exitCode === null && r.proc.signalCode === null) r.proc.kill("SIGKILL")
  await Promise.all(runners.map((r) => r.exited && Promise.race([r.exited, sleep(5000)])))
  rmSync(dir, { recursive: true, force: true })
}
// whatever ends this script (a signal, a closed pipe, an exception), no runner outlives it, nor its files
process.on("exit", () => {
  for (const r of runners) if (r.proc && r.proc.exitCode === null && r.proc.signalCode === null) r.proc.kill("SIGKILL")
  rmSync(dir, { recursive: true, force: true })
})
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130))
const report = (name, ok, detail = "") => {
  if (ok) console.log(`ok - ${name}${detail ? ` (${detail})` : ""}`)
  else { failed = true; console.log(`not ok - ${name}${detail ? `: ${detail}` : ""}`) }
}

/** POST /<actor>/<key>/<method> to a runner's HTTP port: `{ status, body }` (the body parsed, or NDJSON lines). */
const call = async (r, actor, key, method, argument, timeout = 30000) => {
  const res = await fetch(`http://127.0.0.1:${r.http}/${actor}/${encodeURIComponent(key)}/${method}`, {
    method: "POST", body: argument === undefined ? undefined : JSON.stringify(argument), signal: AbortSignal.timeout(timeout)
  })
  const text = await res.text()
  if (res.headers.get("content-type") === "application/x-ndjson") return { status: res.status, lines: text.trim().split("\n").map((l) => JSON.parse(l)) }
  return { status: res.status, body: text === "" ? null : JSON.parse(text) }
}
const check = async (name, f) => {
  try { const detail = await f(); report(name, true, typeof detail === "string" ? detail : "") }
  catch (e) { report(name, false, e instanceof Error ? e.message : String(e)) }
}
const expect = (got, want, what = "") => {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
}
/** Until `f` answers truthy (or `ms` pass): its last answer. */
const until = async (f, ms, step = 250) => {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) { try { last = await f(); if (last) return last } catch { /* not yet */ } await sleep(step) }
  return last
}
const ready = (r) => until(async () => (await call(r, "counter", `arg:{"start":0}`, "value", undefined, 3000)).status === 200, 60000)
/** The work calls a runner started and finished (from its log, since this run of the runner began). */
const works = (r) => {
  const text = readFileSync(log(r), "utf8").slice(r.logFrom ?? 0)
  return { started: (text.match(/work started/g) ?? []).length, done: (text.match(/work done/g) ?? []).length }
}
/** Whether a runner holds an actor's entity now (its shard). */
const owns = async (r, actor, key) => {
  const res = await fetch(`http://127.0.0.1:${r.admin}/owner/${encodeURIComponent(`Shem/${actor}`)}/${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(3000) })
  return (await res.json()).owned
}

try {
  for (const r of runners) start(r)
  for (const r of runners) if (!await ready(r)) throw new Error(`${r.name} did not start (see its log)`)
  console.log("ok - three runners up on one SQLite file")
  const [r1, r2, r3] = runners

  // ------------------------------------------------------------ the mappings
  const ck = `arg:{"start":${run}}`
  await check("counter-state", async () => {
    // through three runners: whichever holds the entity, its state is the actor's
    expect((await call(r1, "counter", ck, "next")).body, run + 1)
    expect((await call(r2, "counter", ck, "next")).body, run + 2)
    expect((await call(r3, "counter", ck, "add", { by: 10 })).body, run + 12)
  })
  await check("effect-client", async () => {
    // Effect code with Shem's client API, through Http.provider: a call and a stream
    const env = ShemProvider.remote({ actors: [Counter, Ticker] }).pipe(Layer.provideMerge(Http.provider(`http://127.0.0.1:${r3.http}`)))
    const got = await Effect.runPromise(Effect.gen(function* () {
      const value = yield* Actor.client(Counter)({ start: run }).value()
      const ticks = Array.from(yield* Ch.runCollect(Actor.client(Ticker)().count({ to: 3, gap: 0 })))
      return { value, ticks }
    }).pipe(Effect.provide(env)))
    expect(got, { value: run + 12, ticks: [1, 2, 3] })
  })
  await check("function", async () => expect((await call(r2, "desk", "arg:", "quote", { item: "tea", waitMillis: 5000 })).body, "tea: 300"))
  await check("actor-to-actor", async () => expect((await call(r3, "front", "arg:", "bump", { start: run + 500 })).body, run + 501))
  await check("timer", async () => {
    const t0 = Date.now()
    expect((await call(r1, "alarm", "arg:", "ring", { millis: 700 })).body, "rang")
    const took = Date.now() - t0
    if (took < 700) throw new Error(`rang after ${took} ms`)
    return `${took} ms`
  })
  await check("stream", async () => {
    // the elements reach the caller as they are yielded: the first well before the end
    const res = await fetch(`http://127.0.0.1:${r2.http}/ticker/${encodeURIComponent("arg:")}/count`, { method: "POST", body: JSON.stringify({ to: 3, gap: 600 }) })
    const t0 = Date.now()
    const seen = []
    let rest = ""
    for await (const chunk of res.body) {
      rest += Buffer.from(chunk).toString()
      const lines = rest.split("\n"); rest = lines.pop()
      for (const l of lines) if (l) seen.push({ at: Date.now() - t0, line: JSON.parse(l) })
    }
    expect(seen.map((s) => s.line), [{ element: 1 }, { element: 2 }, { element: 3 }, { result: "done" }])
    const first = seen[0].at, last = seen[3].at
    if (last - first < 900) throw new Error(`the first element came at ${first} ms, the end at ${last} ms: not as yielded`)
    return `first element at ${first} ms, end at ${last} ms`
  })
  await check("self-call", async () => expect((await call(r3, "selfy", `arg:{"run":${run}}`, "go")).body, 7))
  await check("receives", async () => {
    // a function that receives, five times: each call's entity is placed by its handle, so on any runner
    for (let i = 0; i < 5; i++) expect((await call(runners[i % 3], "shouter", "arg:", "shout", { words: ["hi", `there${i}`] })).body, `HI THERE${i}`)
  })
  await check("timers-tied", async () => {
    // (each of the three ends once, in any order: decision 293 keeps no order between messages, timers included)
    for (let i = 0; i < 3; i++) expect([...String((await call(runners[i], "trio", `arg:{"run":${run * 10 + i}}`, "order")).body)].sort().join(""), "Lbc")
  })
  await check("spin-stop", async () => {
    const sk = `arg:{"cap":100000,"run":${run}}`
    expect((await call(r1, "spin", sk, "kick")).status, 200)
    await sleep(300)
    expect((await call(r2, "spin", sk, "stop")).status, 200)
    const a = (await call(r3, "spin", sk, "count")).body
    await sleep(500)
    const b = (await call(r1, "spin", sk, "count")).body
    if (!(a > 0 && a < 100000 && b === a)) throw new Error(`count ${a}, then ${b}`)
    return `stopped at ${a}`
  })

  // ------------------------------------------------------------ failover
  // Pending timers (keepers) and long function calls (jobs) across the cluster, then a runner killed (SIGKILL)
  // while it holds some of them. The client talks to r1 only, which stays up.
  const keepers = Array.from({ length: 12 }, (_, i) => `arg:{"run":${run * 100 + i}}`)
  const jobs = Array.from({ length: 6 }, (_, i) => `arg:{"run":${run * 100 + i}}`)
  const counters = Array.from({ length: 6 }, (_, i) => `arg:{"start":${run * 100 + i}}`)
  for (const k of counters) await call(r1, "counter", k, "add", { by: 5 })
  for (const k of keepers) expect((await call(r1, "keeper", k, "arm", { millis: 4000 })).status, 200)
  const t0 = Date.now()
  const running = jobs.map((k) => call(r1, "job", k, "run", { millis: 3000 }, 90000).then((r) => r.body, (e) => `error: ${e.message}`))
  await sleep(800)
  // the victim: of r2 and r3, the one running the most work calls and holding the most of these actors now
  const held = async (r) => {
    let keeping = 0, jobbing = 0
    for (const k of keepers) if (await owns(r, "keeper", k)) keeping++
    for (const k of jobs) if (await owns(r, "job", k)) jobbing++
    return { keeping, jobbing, n: keeping + jobbing }
  }
  const working = (r) => { const w = works(r); return w.started - w.done }
  const score = async (r) => working(r) * 100 + (await held(r)).n
  const victim = await score(r3) > await score(r2) ? r3 : r2
  const heldByVictim = await held(victim), cutOff = working(victim)
  victim.proc.kill("SIGKILL")
  await victim.exited
  await check("failover-victim-held-work", async () => {
    if (heldByVictim.n === 0 || cutOff === 0) throw new Error(`the killed runner held ${heldByVictim.n} actors and ran ${cutOff} calls`)
    return `${victim.name} killed ${Date.now() - t0} ms in, running ${cutOff} work calls, holding ${heldByVictim.keeping} of ${keepers.length} keepers and ${heldByVictim.jobbing} of ${jobs.length} jobs`
  })
  await check("failover-long-calls-finish", async () => {
    const results = await Promise.all(running)
    expect(results, jobs.map(() => "worked"))
    for (const k of jobs) expect((await call(r1, "job", k, "result")).body, "worked", `${k}: `)
    // each call cut off by the kill ran again on another runner, with every other call once
    const others = runners.filter((r) => r !== victim).map(works)
    const doneElsewhere = others.reduce((n, w) => n + w.done, 0)
    expect(doneElsewhere + works(victim).done, jobs.length, "work calls done: ")
    return `all ${jobs.length} answered within ${Date.now() - t0} ms; ${cutOff} cut off and run again elsewhere`
  })
  await check("failover-timers-fire-once", async () => {
    const fired = await until(async () => {
      const f = await Promise.all(keepers.map(async (k) => (await call(r1, "keeper", k, "fired", undefined, 5000)).body))
      return f.every((n) => n >= 1) && f
    }, 60000)
    if (!fired) throw new Error("not every timer fired")
    await sleep(3000)   // and none fires twice (the on-time copy and the persisted one)
    const again = await Promise.all(keepers.map(async (k) => (await call(r1, "keeper", k, "fired")).body))
    expect(again, keepers.map(() => 1))
    return `all ${keepers.length} fired once, by ${Date.now() - t0} ms`
  })
  await check("failover-state-survives", async () => {
    for (const [i, k] of counters.entries()) expect((await call(r1, "counter", k, "value")).body, run * 100 + i + 5, `${k}: `)
    expect((await call(r1, "counter", ck, "value")).body, run + 12)
  })
  start(victim)
  if (!await ready(victim)) throw new Error(`${victim.name} did not restart`)

  // ------------------------------------------------------------ a restart of every runner
  const later = Array.from({ length: 6 }, (_, i) => `arg:{"run":${run * 1000 + i}}`)
  for (const k of later) expect((await call(r1, "keeper", k, "arm", { millis: 6000 })).status, 200)
  for (const k of counters) await call(r2, "counter", k, "add", { by: 1 })
  await Promise.all(runners.map((r) => stop(r, "SIGTERM")))
  await check("restart-all-stopped", async () => {
    for (const r of runners) if (r.forced) throw new Error(`${r.name} did not exit in 20 s of ${r.forced}: it was killed`)
    const codes = runners.map((r) => r.proc.exitCode ?? r.proc.signalCode)
    return `exits ${codes.join(", ")}`
  })
  for (const r of runners) start(r)
  for (const r of runners) if (!await ready(r)) throw new Error(`${r.name} did not restart`)
  await check("restart-state-survives", async () => {
    for (const [i, k] of counters.entries()) expect((await call(r3, "counter", k, "value")).body, run * 100 + i + 6, `${k}: `)
    expect((await call(r2, "counter", ck, "next")).body, run + 13)
  })
  await check("restart-timers-fire-once", async () => {
    const fired = await until(async () => {
      const f = await Promise.all(later.map(async (k) => (await call(r1, "keeper", k, "fired", undefined, 5000)).body))
      return f.every((n) => n >= 1) && f
    }, 60000)
    if (!fired) throw new Error("not every pending timer fired after the restart")
    await sleep(3000)
    expect(await Promise.all(later.map(async (k) => (await call(r2, "keeper", k, "fired")).body)), later.map(() => 1))
    return `all ${later.length} fired once`
  })
} catch (e) {
  report("e2e", false, e instanceof Error ? e.message : String(e))
  for (const r of runners) { try { console.log(`# ${r.name} log:\n${readFileSync(log(r), "utf8").split("\n").slice(-20).join("\n")}`) } catch { /* none */ } }
} finally {
  await cleanup()
}
console.log(failed ? "FAILED" : "all passed")
process.exit(failed ? 1 : 0)
