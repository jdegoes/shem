// Property suite: delivery on the Cloudflare provider, under Miniflare (the Cloudflare half of
// code/shem/test/properties/delivery.ts, decisions 289 and 293). A handler sender's turns send by every kind a handler
// has (`trigger`, `request`, `reply`, `emit`, `timer`), and Effect code by every kind a client has (`call`, `trigger`,
// `triggerAt(at)` past, now and 60 ms ahead, through `Http.provider` over the Worker), each stamped with its sender's
// sequence number; the receiver logs what it applies. For each (sender, receiver) pair, in any order (decision 293: no
// order between messages): each send applied once (at least once where a restart or an eviction may re-run it), none
// lost; each reply, and each of a child's elements. Perturbations: none, Miniflare restarted over its persisted
// storage while sends are in flight, and an eviction (`state.abort`, once) at an object's first write that marks a
// sender's wire applied.
//
// Generation (decision 289): every pair of shapes of every two dimensions (where, the two handler kinds, one turn or
// two, the two Effect-code kinds), each row with a random tail; coverage per shape is reported and a shape never
// generated fails the file. The actors and the judge are delivery.ts's own, read from its source and stripped of
// types here (one definition for every provider). Each check prints `ok - <name>` or `not ok - <name>`.
// Pass 107 adds two sections: the restart point as a shape (an eviction before persist, after persist before deliver,
// mid-outbox, after deliver before ack, or during recovery, by classifying the objects' storage writes, then recovered
// in place or with Miniflare restarted over its storage), and the callee to its caller (delivery.ts's `ordcallee` and
// `ordback`: triggered requests, requests, elements and the reply or failure, judged by delivery.ts's own
// `judgeBack`). Every failure fails the file.
// Environment: SHEM_PROPERTY_SEED, SHEM_PROPERTY_DEBUG, SHEM_ORDERING_CASE=<case JSON> (one case),
// SHEM_ORDERING_RP_CASE / SHEM_ORDERING_BACK_CASE=<case JSON>, SHEM_ORDERING_ONLY=main|restart|callee.
import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inspect } from "node:util"
import { build, transform } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"
// (requests over connections kept open: Miniflare's dispatchFetch closes each, and its polls used up the ports)
import { send } from "./send.mjs"
import { Effect, Exit, Layer, Logger, Scope } from "effect"
import { Actor, Http, ShemProvider } from "shem"

// ---------------------------------------------------------------- delivery.ts's actors and judge, and Shem's shapes helpers

const source = readFileSync(new URL("../../shem/test/properties/delivery.ts", import.meta.url), "utf8")
const between = (text, from, to) => { const i = text.indexOf(from), j = text.indexOf(to, i); if (i < 0 || j < 0) throw new Error(`delivery.ts no longer holds ${from} ... ${to}`); return text.slice(i, j) }
const js = async (ts) => (await transform(ts, { loader: "ts" })).code.replace(/^export \{[^}]*\};?$/gm, "")
// (up to the line that destructures them: the one-call `definitions` line before it is dropped, the factory called here)
const makeDefinitionsJs = (await js(between(source, "export const makeDefinitions", "const { Recv, recv, Send, send }"))).replace("export const makeDefinitions", "const makeDefinitions").replace(/^const definitions = .*$/m, "")
const show = (v) => inspect(v, { depth: 12, breakLength: 160, maxArrayLength: 20, maxStringLength: 200 })
const judgeJs = (await js(between(source, "/** Why a run loses a send", "const runOf = "))).replace("export const judge", "const judge")
const judge = new Function("show", `${judgeJs}\nreturn judge`)(show)
// (the callee-to-caller judge, pass 107: what the caller must log)
const backJudgeJs = await js(between(source, "const expectedBack", "const backRun = "))
const { judgeBack } = new Function("show", `${backJudgeJs}\nreturn { judgeBack }`)(show)
// (the shapes helpers: Shem's own, from the package, pass 109)
const shapes = await import("shem/test-properties/shapes")

// ---------------------------------------------------------------- the Worker (eviction once, where asked)

const dir = tempDir(join(tmpdir(), "shem-cf-ordering-"))
const workerOut = join(dir, "worker.mjs")
await build({
  stdin: { contents: `import { Schema } from "effect"
import { Actor, Call, Method, Mode, Timer } from "shem"
import { host } from "./shem-cloudflare.js"
${makeDefinitionsJs}
const { recv, send, backRecv, backer } = makeDefinitions(Schema, Actor, Call, Method, Mode, Timer)
const hosted = host({ actors: [recv, send, backRecv, backer] })
// (pass 107: an eviction at a named restart point, POINT, by the sender's and receiver's names, SENDER and RECEIVER:
// - before persist: the sender's first commit applying another object's wire (a from: key) is refused, evicted first;
// - after persist before deliver: that commit lands, then the object is evicted (its outbox not yet sent);
// - mid-outbox: the sender's first removal of a sent outbox entry (out:) is refused, evicted first (sent, not acked);
// - after deliver before ack: the receiver's first commit applying the sender's wire lands, then it is evicted (its
//   sender never hears the delivery went);
// - during recovery: after persist, then again at the sender's next commit)
let cuts = 0
const names = new WeakMap()
const pointCut = (env, state, kind, keys, entries) => {
  if (!env.POINT) return undefined
  const name = entries && typeof entries.name === "string" ? entries.name : names.get(state)
  if (entries && typeof entries.name === "string") names.set(state, entries.name)
  if (name === undefined) return undefined
  const sender = name.startsWith(env.SENDER), receiver = name.startsWith(env.RECEIVER)
  const applies = kind === "put" && keys.some((x) => x.startsWith("from:")) && keys.includes("hostParts")
  const limit = env.POINT === "during recovery" ? 2 : 1
  if (cuts >= limit) return undefined
  switch (env.POINT) {
    case "before persist": return sender && applies ? "before" : undefined
    case "after persist before deliver": return sender && applies ? "after" : undefined
    case "during recovery": return sender && kind === "put" && keys.includes("hostParts") && (cuts > 0 || applies) ? "after" : undefined
    case "mid-outbox": return sender && kind === "delete" && keys.some((x) => x.startsWith("out:")) ? "before" : undefined
    case "after deliver before ack": return receiver && applies ? "after" : undefined
  }
  return undefined
}
// (an eviction: once per Worker, at an object's first write marking a sender's wire applied, when EVICT is set)
let cut = false
const cutting = (storage, state, env) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    if (env.EVICT === "1" && !cut && typeof a === "object" && a !== null && Object.keys(a).some((x) => x.startsWith("from:"))) { cut = true; state.abort("evicted while applying a wire") }
    const at = typeof a === "object" && a !== null ? pointCut(env, state, "put", Object.keys(a), a) : undefined
    if (at === "before") { cuts++; state.abort(\`evicted \${env.POINT}\`) }
    const p = v.call(t, a, ...r)
    if (at === "after") return Promise.resolve(p).then((x) => { cuts++; state.abort(\`evicted \${env.POINT}\`); return x })
    return p
  }
  if (k === "delete") return (a, ...r) => {
    const keys = Array.isArray(a) ? a : [a]
    const at = pointCut(env, state, "delete", keys, undefined)
    if (at === "before") { cuts++; state.abort(\`evicted \${env.POINT}\`) }
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(cutting(txn, state, env)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? cutting(t.storage, t, env) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env) }
}
export default hosted.worker
`, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022", outfile: workerOut, external: ["cloudflare:*"], logLevel: "error"
})
// (the client's definitions: the same factory, here)
const { Recv, Send, Back } = new Function("Schema", "Actor", "Call", "Method", "Mode", "Timer", `${makeDefinitionsJs}\nreturn makeDefinitions(Schema, Actor, Call, Method, Mode, Timer)`)(
  (await import("effect")).Schema, Actor, (await import("shem")).Call, (await import("shem")).Method, (await import("shem")).Mode, (await import("shem")).Timer)

// ---------------------------------------------------------------- cases, by shapes

const { dimension, combinations, rng, pick, seedOf } = shapes
const WHERE = ["Cloudflare", "Cloudflare restarted", "Cloudflare evicted"]
const HKINDS = ["trigger", "request", "reply", "emit", "timer"]
const FXKINDS = ["none", "call", "trigger", "triggerAt-past", "triggerAt-now", "triggerAt-future"]
const dims = [
  dimension("where", WHERE), dimension("first handler send", HKINDS), dimension("second handler send", HKINDS),
  dimension("handler turns", ["one turn", "two turns"]), dimension("first fx send", FXKINDS), dimension("second fx send", FXKINDS)
]
const seen = new Map(dims.map((d) => [d.name, new Map(d.shapes.map((s) => [s, 0]))]))
const r = rng(seedOf(process.env.SHEM_PROPERTY_SEED ?? "shem"))
const casesOf = () => combinations(dims, 400, r).map((row) => {
  const a = row["first handler send"], b = row["second handler send"]
  const tail = Array.from({ length: Math.floor(r() * 3) }, () => [pick(r, HKINDS), ...(r() < 0.4 ? [pick(r, HKINDS)] : [])])
  const plan = row["handler turns"] === "one turn" ? [[a, b], ...tail] : [[a], [b], ...tail]
  const fx = [row["first fx send"], row["second fx send"], ...Array.from({ length: Math.floor(r() * 2) }, () => pick(r, FXKINDS.slice(1)))].filter((k) => k !== "none")
  return { row, c: { where: row.where, plan, fx, ...(row.where === "Cloudflare restarted" ? { restartAfter: Math.floor(r() * 3) } : {}) } }
})

// ---------------------------------------------------------------- running a case

const sleep = (ms) => new Promise((res) => setTimeout(res, ms))
const make = (persist, evict, point) => new Miniflare({ modules: true, scriptPath: workerOut, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist, bindings: { EVICT: evict ? "1" : "0", ...(point ? { POINT: point.at, SENDER: point.sender, RECEIVER: point.receiver } : {}) } })
let runCount = 0
const AHEAD = 60
const onWorker = async (c) => {
  const persist = tempDir(join(dir, "persist-"))
  let mf = make(persist, c.where === "Cloudflare evicted")
  const rid = `cf${++runCount}-${Date.now()}`
  const troubles = []
  // (one client provider for the case, so its per-actor lanes are one: its fetch reaches whichever Miniflare is up)
  const scope = Effect.runSync(Scope.make())
  const ctx = await Effect.runPromise(Layer.buildWithScope(ShemProvider.remote({ actors: [Recv, Send] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch: (input, init) => send(mf, input, init) })), Layer.provide(Logger.layer([]))), scope))
  const run = (e, what, otherwise) => Effect.runPromise(Effect.provide(Effect.timeout(e, "10 seconds"), ctx)).catch((x) => { troubles.push(`${what}: ${String(x).split("\n")[0].slice(0, 200)}`); return otherwise })
  // (Http.provider's triggers and calls triggered at a time return once the Worker has kept them (tickets 21 and 25); the
  // restart still waits until the ones ahead are due, so it tests the Worker's ordering of due calls, not the client)
  const restart = async () => { await sleep(AHEAD + 150); await mf.dispose(); mf = make(persist, false) }
  try {
    // (the handler sender started fire and forget, awaited until the Worker answers 202: the object has it, durably)
    const key = encodeURIComponent(`arg:${JSON.stringify({ r: rid })}`)
    const g = await send(mf, `http://shem/ordsend/${key}/go`, { method: "POST", /* write */ headers: { prefer: "respond-async" }, body: JSON.stringify({ plan: c.plan }) }).then(async (x) => `${x.status} ${await x.text()}`, (e) => String(e))
    if (!g.startsWith("202")) troubles.push(`go: ${g.slice(0, 200)}`)
    const fx = []
    let steps = 0
    for (const [seq, kind] of c.fx.entries()) {
      if (c.restartAfter !== undefined && steps++ === c.restartAfter) await restart()
      const issued = Date.now()
      const at = kind === "triggerAt-past" ? new Date(issued - 5000) : kind === "triggerAt-now" ? new Date(issued) : kind === "triggerAt-future" ? new Date(issued + AHEAD) : undefined
      const arg = { from: "fx", seq }
      // (calls triggered at a time are kept by the Worker once triggerAt returns)
      if (kind.startsWith("triggerAt")) {
        await run(Actor.client(Recv)({ r: rid }).mark.triggerAt(at, arg), `fx ${seq} (${kind})`)
      } else await run(Effect.suspend(() => { const m = Actor.client(Recv)({ r: rid }); return kind === "call" ? m.mark(arg) : m.mark.trigger(arg) }), `fx ${seq} (${kind})`)
      fx.push({ seq, kind, issued, due: at === undefined ? issued : Math.max(issued, at.getTime()), ...(at ? { at: at.getTime() } : {}) })
    }
    if (c.restartAfter !== undefined && steps <= c.restartAfter) await restart()
    let served = [], log = []
    for (let t = 0; t < 600; t++) {
      served = await run(Actor.client(Send)({ r: rid }).report(), "report", [])
      log = await run(Actor.client(Recv)({ r: rid }).log(), "log", [])
      if (served.length > 0 && log.filter((l) => l.startsWith("fx:")).length >= c.fx.length && Date.now() > Math.max(0, ...fx.map((x) => x.due)) + 10) break
      await sleep(20)
    }
    await sleep(100)
    served = await run(Actor.client(Send)({ r: rid }).report(), "report", [])
    log = await run(Actor.client(Recv)({ r: rid }).log(), "log", [])
    const report = served.length !== 1 ? `served ${served.length} times: ${show(served)}` : (() => { try { return JSON.parse(served[0]) } catch { return `served ${served[0]}` } })()
    return { log, report, fx, troubles }
  } finally { await Effect.runPromise(Scope.close(scope, Exit.void)); await mf.dispose(); rmSync(persist, { recursive: true, force: true }) }
}

// ---------------------------------------------------------------- restart points and the callee to its caller (pass 107)

const POINTS = ["before persist", "after persist before deliver", "mid-outbox", "after deliver before ack", "during recovery"]
/** A case on a Worker evicting at a restart point (and, `restarted`, Miniflare restarted over its storage after it):
 *  `start` makes the case's first request (fire and forget, through the Worker); `read` its outcome, until `done`. */
const atPoint = async (point, sender, receiver, restarted, start, read, done) => {
  const persist = tempDir(join(dir, "persist-"))
  let mf = make(persist, false, point ? { at: point, sender, receiver } : undefined)
  const troubles = []
  const scope = Effect.runSync(Scope.make())
  const ctx = await Effect.runPromise(Layer.buildWithScope(ShemProvider.remote({ actors: [Recv, Send, Back] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch: (input, init) => send(mf, input, init) })), Layer.provide(Logger.layer([]))), scope))
  const run = (e, what, otherwise) => Effect.runPromise(Effect.provide(Effect.timeout(e, "10 seconds"), ctx)).catch((x) => { troubles.push(`${what}: ${String(x).split("\n")[0].slice(0, 200)}`); return otherwise })
  try {
    const g = await start(mf)
    if (!g.startsWith("202")) troubles.push(`start: ${g.slice(0, 200)}`)
    if (restarted) { await sleep(150); await mf.dispose(); mf = make(persist, false, undefined) }
    let x = await read(run)
    for (let t = 0; t < 300 && !done(x); t++) { await sleep(20); x = await read(run) }
    await sleep(100)
    x = await read(run)
    return { x, troubles }
  } finally { await Effect.runPromise(Scope.close(scope, Exit.void)); await mf.dispose(); rmSync(persist, { recursive: true, force: true }) }
}
const post = (mf, actor, rid, method, body) => send(mf, `http://shem/${actor}/${encodeURIComponent(`arg:${JSON.stringify({ r: rid })}`)}/${method}`, { method: "POST", /* write */ headers: { prefer: "respond-async" }, body: JSON.stringify(body) }).then(async (x) => `${x.status} ${await x.text()}`, (e) => String(e))

// delivery across a restart point: the handler sender's sends
const rpDims = [dimension("restart point", POINTS), dimension("after the eviction", ["recovered in place", "Miniflare restarted"]),
  dimension("first handler send", HKINDS), dimension("second handler send", HKINDS), dimension("handler turns", ["one turn", "two turns"])]
const rpCases = () => combinations(rpDims, 0, r).map((row) => {
  const a = row["first handler send"], b = row["second handler send"]
  const tail = r() < 0.5 ? [[pick(r, HKINDS)]] : []
  return { row, c: { point: row["restart point"], restarted: row["after the eviction"] === "Miniflare restarted", plan: row["handler turns"] === "one turn" ? [[a, b], ...tail] : [[a], [b], ...tail] } }
})
const rpRun = async (c) => {
  const rid = `cfrp${++runCount}-${Date.now()}`
  const { x, troubles } = await atPoint(c.point, "ordsend/", "ordrecv/", c.restarted, (mf) => post(mf, "ordsend", rid, "go", { plan: c.plan }),
    async (run) => ({ served: await run(Actor.client(Send)({ r: rid }).report(), "report", []), log: await run(Actor.client(Recv)({ r: rid }).log(), "log", []) }),
    (o) => o.served.length > 0)
  const report = x.served.length !== 1 ? `served ${x.served.length} times: ${show(x.served)}` : (() => { try { return JSON.parse(x.served[0]) } catch { return `served ${x.served[0]}` } })()
  return judge({ where: "Cloudflare restarted", plan: c.plan, fx: [] }, { log: x.log, report, fx: [], troubles }, true)
}
// (every failure fails the file: the causes pass 107 bucketed, ADV107-3, -7 and -8, are fixed)
const rpBucket = () => undefined
const showRp = (c) => `Cloudflare evicted ${c.point}${c.restarted ? ", then Miniflare restarted" : ""}: turns ${c.plan.map((t) => `[${t.join(" ")}]`).join(" ")}\n    as JSON: ${JSON.stringify(c)}`

// the callee to its caller: triggers, requests and elements, then a reply or a failure
const CKINDS = ["trigger", "request", "element"]
const backDims = [dimension("where", ["Cloudflare", "Cloudflare restarted", "Cloudflare evicted at a point"]), dimension("first callee send", CKINDS), dimension("second callee send", CKINDS),
  dimension("callee turns", ["one turn", "two turns"]), dimension("end", ["reply", "failure"]), dimension("restart point", POINTS)]
const backCases = () => combinations(backDims, 0, r).map((row) => {
  const a = row["first callee send"], b = row["second callee send"]
  let plan = row["callee turns"] === "one turn" ? [[a, b]] : [[a], [b]]
  if (r() < 0.4) plan[plan.length - 1].push(pick(r, CKINDS))
  // (a request in the turn that ends is never sent, as the guide says: the end then waits a turn)
  if (plan[plan.length - 1].includes("request")) plan = [...plan, []]
  return { row, c: { where: row.where, plan, end: row.end, point: row["restart point"] } }
})
const backRunCf = async (c) => {
  const rid = `cfbk${++runCount}-${Date.now()}`
  const { x, troubles } = await atPoint(c.where === "Cloudflare evicted at a point" ? c.point : undefined, "ordcallee/", "ordback/", c.where === "Cloudflare restarted",
    (mf) => post(mf, "ordback", rid, "ask", { plan: c.plan, end: c.end }),
    (run) => run(Actor.client(Back)({ r: rid }).log(), "log", []),
    (log) => log.some((l) => l.startsWith("end:")))
  return { log: x, troubles }
}
const backWhy = async (c) => {
  const restarted = c.where !== "Cloudflare"
  const { log, troubles } = await backRunCf(c)
  const why = judgeBack(c, log, restarted)
  if (why === undefined) return undefined
  return { why: `${why}${troubles.length ? `; troubles: ${troubles.join("; ")}` : ""}` }
}
const showBackCf = (c) => `${c.where}${c.where === "Cloudflare evicted at a point" ? ` (${c.point})` : ""}: the callee's turns ${c.plan.map((t) => `[${t.join(" ")}]`).join(" ")}, then a ${c.end}\n    as JSON: ${JSON.stringify(c)}`

/** A shape section: each row run (a failing one once more), failures by bucket (a known one TODO), coverage per shape. */
const section = async (title, dims, cases, why, showC) => {
  const seenS = new Map(dims.map((d) => [d.name, new Map(d.shapes.map((x) => [x, 0]))]))
  const all = cases()
  const failures = new Map()
  for (const { row, c } of all) {
    for (const [d, x] of Object.entries(row)) seenS.get(d).set(x, seenS.get(d).get(x) + 1)
    let f = await why(c)
    if (f !== undefined) f = await why(c)
    if (f !== undefined) failures.set(f.bucket ?? "", [...(failures.get(f.bucket ?? "") ?? []), `${showC(c)}\n  why: ${f.why}`])
  }
  for (const [b, fs] of failures) {
    if (b === "") failed = true
    console.log(`not ok - ${title}${b ? ` [${b}] # TODO known` : ""}\n  ${fs.length} of ${all.length} cases fail; the first ${Math.min(3, fs.length)}:\n  ${fs.slice(0, 3).join("\n  ").split("\n").join("\n  ")}`)
  }
  if (!failures.has("")) console.log(`ok - ${title} (every declared shape: ${all.length} cases)`)
  for (const [d, m] of seenS) console.log(`# coverage ${title.split(":")[0]} / ${d}: ${[...m].map(([x, n]) => `${JSON.stringify(x)} ${n}`).join(", ")}`)
  const missing = [...seenS].flatMap(([d, m]) => [...m].filter(([, n]) => n === 0).map(([x]) => `${d}: ${x}`))
  if (missing.length === 0) console.log(`ok - coverage: ${title.split(":")[0]} generated every declared shape`)
  else { failed = true; console.log(`not ok - coverage: ${title.split(":")[0]} never generated ${missing.length} declared shape(s)\n  ${missing.join("\n  ")}`) }
}

// ---------------------------------------------------------------- the property

// (no known cause: ADV106-1 and ADV106-2, which these suites found, are fixed, and every failure fails the file)
const KNOWN = []
const bucketOf = () => undefined
const showCase = (c) => `${c.where}: turns ${c.plan.map((s) => `[${s.join(" ")}]`).join(" ")}; Effect code: ${c.fx.join(", ") || "nothing"}${c.restartAfter !== undefined ? `; restarted after ${c.restartAfter} send(s)` : ""}\n    as JSON: ${JSON.stringify(c)}`
const atLeastOnce = (c) => c.where !== "Cloudflare"
const check = async (c) => {
  const run = await onWorker(c)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(c)}\n# ${show(run)}`)
  const why = judge(c, run, atLeastOnce(c))
  if (why === undefined) return undefined
  return judge(c, await onWorker(c), atLeastOnce(c)) === undefined ? undefined : why
}

let failed = false
const saved = console.error
const started = Date.now()
try {
  if (process.env.SHEM_ORDERING_CASE) {
    const c = JSON.parse(process.env.SHEM_ORDERING_CASE)
    console.log(showCase(c))
    const run = await onWorker(c)
    console.log(show(run))
    console.log(`judged: ${judge(c, run, atLeastOnce(c)) ?? "holds"}`)
  } else if (process.env.SHEM_ORDERING_BACK_CASE || process.env.SHEM_ORDERING_RP_CASE) {
    const back = process.env.SHEM_ORDERING_BACK_CASE !== undefined
    const c = JSON.parse(process.env.SHEM_ORDERING_BACK_CASE ?? process.env.SHEM_ORDERING_RP_CASE)
    console.log(back ? showBackCf(c) : showRp(c))
    if (back) { const x = await backRunCf(c); console.log(show(x)); console.log(`judged: ${judgeBack(c, x.log, c.where !== "Cloudflare") ?? "holds"}`) }
    else console.log(`judged: ${await rpRun(c) ?? "holds"}`)
  } else {
    if (!process.env.SHEM_PROPERTY_DEBUG) console.error = () => {}
    const part = process.env.SHEM_ORDERING_ONLY   // (main, restart or callee: one part alone)
    const all = part === undefined || part === "main" ? casesOf() : []
    const failures = new Map()
    for (const { row, c } of all) {
      for (const [d, s] of Object.entries(row)) seen.get(d).set(s, seen.get(d).get(s) + 1)
      const why = await check(c)
      if (why !== undefined) { const b = bucketOf(c, why) ?? ""; failures.set(b, [...(failures.get(b) ?? []), `${showCase(c)}\n  why: ${why}`]) }
    }
    if (part === undefined || part === "restart") await section("delivery on Cloudflare across a restart point: evicted before persist, after persist, mid-outbox, after deliver or during recovery (then recovered, or Miniflare restarted); each send at least once, none lost",
      rpDims, rpCases, async (c) => { const why = await rpRun(c); return why === undefined ? undefined : { why, bucket: rpBucket(c, why) } }, showRp)
    if (part === undefined || part === "callee") await section("delivery on Cloudflare, the callee to its caller: triggered requests, requests, elements and the reply or failure each arrive, none lost, nothing never sent",
      backDims, backCases, backWhy, showBackCf)
    console.error = saved
    if (part !== undefined && part !== "main") process.exit(failed ? 1 : 0)
    const name = "delivery on Cloudflare (restarted, evicted): every send kind, each applied once, none lost, in any order; each reply and each of a child's elements arrives"
    // (a known cause's line is marked TODO: it does not fail the file; its failing regression is in shem's adversarial106.ts)
    const line = (label, fs, note) => {
      if (!fs || fs.length === 0) { console.log(`ok - ${label}${note ? " # TODO known, not met in these runs (once fixed, remove the mark)" : ""}`); return }
      if (!note) failed = true
      console.log(`not ok - ${label}${note ? ` # TODO known: ${note}` : ""}\n  ${fs.length} of ${all.length} cases fail; the first ${Math.min(3, fs.length)}:\n  ${fs.slice(0, 3).join("\n  ").split("\n").join("\n  ")}`)
    }
    line(name, failures.get(""))
    for (const k of KNOWN) line(`${name} [${k.bucket}]`, failures.get(k.bucket), k.note)
    // coverage per shape (shapes.ts's report, here): a declared shape never generated fails the file
    for (const [d, m] of seen) console.log(`# coverage delivery on Cloudflare / ${d}: ${[...m].map(([s, n]) => `${JSON.stringify(s)} ${n}`).join(", ")}`)
    const missing = [...seen].flatMap(([d, m]) => [...m].filter(([, n]) => n === 0).map(([s]) => `${d}: ${s}`))
    if (missing.length === 0) console.log(`ok - coverage: delivery on Cloudflare generated every declared shape`)
    else { failed = true; console.log(`not ok - coverage: delivery on Cloudflare never generated ${missing.length} declared shape(s)\n  ${missing.join("\n  ")}`) }
    console.log(`# ${all.length} cases (every pair of shapes); ran in ${Date.now() - started} ms`)
  }
} finally { console.error = saved; rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
