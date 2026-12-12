// Property suite: delivery on Golem (the Golem half of code/shem/test/properties/delivery.ts, adversarial pass 108,
// decision 289's generation rules; decision 293: no order between messages, so each send is checked to be applied,
// none lost, none twice, in any order).
//
// The actors are delivery.ts's `makeDefinitions` (`ordrecv`, `ordsend`, `ordcallee`, `ordback`), which the repo's
// app does not host (test.sh's app stays as it is): they are hosted by a COPY of this app, deployed under another
// app name and HTTP domain. To deploy it (from code/shem-golem; minutes):
//
//   C=<scratch>/golem-copy; rsync -a --exclude golem-temp --exclude other ./ $C/; cd $C
//   rm -f "$C"/src/host*-types.ts "$C"/src/app.ts "$C"/package-lock.json
//   # package.json: "shem": "file:<abs>/code/shem", and the cards script's esbuild path made absolute
//   # src/delivery-defs.ts: delivery.ts's makeDefinitions (verbatim, exported)
//   # src/ordering.ts: `import { Schema } from "effect"; import { Actor, Call, Method, Mode, Timer } from "shem"`, then
//   #   export const orderingActors = [d.recv, d.send, d.backRecv, d.backer] where d = makeDefinitions(Schema, Actor, Call, Method, Mode, Timer),
//   #   with Actor and Method given as wrappers whose `implement` makes every handler (its `methods`' functions and its
//   #   `on` handlers) first spin a million loop steps (about 0.4 s), changing nothing but a global it writes the
//   #   result to (without one the bundler drops the loop): each turn is then a Golem invocation long enough for the
//   #   restart part's crash or interrupt to land in (see restarts)
//   # src/actors.ts: export { orderingActors as mainActors } from "./ordering.js"
//   # src/main.ts:   (host as any)({ actors: mainActors, http: "/shem" })   (the definitions are untyped)
//   # scripts/cards.ts: cards([{ component: "shemgolem108:effect-main", actors: mainActors }])
//   # golem.yaml: app: shemgolem108; one component shemgolem108:effect-main (dir ""); httpApi domain
//   #   shem108.localhost:9006; `agents:` replaced by `npm run cards`'s output
//   rm -rf "$C/node_modules/shem" && npm install && golem build --force-build -Y && golem deploy -Y -L
//
// then run (from anywhere): SHEM_GOLEM_ORDERING_APP=$C/golem.yaml node scripts/properties-delivery.mjs
// (on another server: SHEM_GOLEM_ORDERING_ENV, the CLI's environment flags, default -L, and SHEM_GOLEM_API_URL and
// SHEM_GOLEM_API_TOKEN, its REST API, default the local server's)
//
// What it checks, per (sender, receiver) pair, by delivery.ts's rules, in any order:
//
// - main: `ordsend.go` (invoked through the ShemCall waiter, `golem agent invoke`) sends `ordrecv` a plan of turns of
//   triggered requests, awaited requests, replies, emitting requests and durable timers whose end triggers; meanwhile
//   Effect code outside Golem (Shem's Http.provider over the copy's ShemHttp router) calls, triggers and triggerAts
//   `ordrecv.mark`. The receiver's log must hold `snd:0..n-1` once each (n = the plan's sends), each reply once, each
//   emitting child's elements 0,1,2 and its end; Effect code's sends once each;
// - callee: `ordback.ask` makes `ordcallee.back` send its caller triggered requests, requests and elements in the
//   turns its plan lists, then a reply or a failure; the caller's log must hold each of those once;
// - restart (properties-restarts.mjs, or SHEM_GOLEM_ORDERING_PART=restart): the same two, with the sender, the
//   receiver, the callee or the caller agent crashed or interrupted and resumed mid-run, in one of its turns; then a
//   send may apply more than once (decision 286), never not at all (duplicates are printed as `# note`). Golem ignores
//   a crash or an interrupt of an agent with no invocation running ("Attempted interrupting worker which is idle", in
//   its log; nothing in the oplog), so each restart is made only once the agent is seen running a turn, through the
//   REST API (`interrupt`, with `recovery-immediately` for a crash), and is proven to have landed: an interrupt by an
//   `Interrupted` entry in the agent's oplog from then on, a crash by the server's restart count (its /metrics:
//   `golem_agent_resource_release_seconds_count{cause="restart",...}`) rising within 5 s (the restarts of all cases
//   are made one at a time, so each rise is one case's). One that does not land (its turn ended first) is made again
//   at the agent's next turn, until the case's work is done; a case whose restart never landed fails (run again, as
//   every failing case is).
//
// Generation (decision 289): each part's dimensions list their shapes; rows cover every pair of shapes of every two
// dimensions (greedy pairwise, as shapes.ts), randomness only picks a representative (a tail of further sends, the
// restart's delay); coverage is printed per shape and a shape never generated fails the file. A failing case is run
// again (fresh keys) and reported only if it fails again; both runs are printed.
//
// Environment: SHEM_GOLEM_ORDERING_APP (the copy's golem.yaml, required), SHEM_GOLEM_ORDERING_PART (main, callee,
// restart; comma-separated; default main,callee), SHEM_GOLEM_ORDERING_PARALLEL (cases at once, default 4),
// SHEM_PROPERTY_SEED, SHEM_PROPERTY_DEBUG (each run on stderr), SHEM_GOLEM_ORDERING_CASE (one main case's JSON, as a
// failure prints it, run SHEM_PROPERTY_RUNS times).
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import http from "node:http"
import { Effect, Layer, Schema } from "effect"
import { Actor, Http, ShemProvider } from "shem"
import * as shapes from "shem/test-properties/shapes"

const app = process.env.SHEM_GOLEM_ORDERING_APP
if (!app) { console.log("not ok - SHEM_GOLEM_ORDERING_APP: the copy's golem.yaml (see the top of this file)"); process.exit(1) }
const manifest = readFileSync(app, "utf8")
const domain = /^\s*-\s*domain:\s*(\S+)/m.exec(manifest)?.[1]
if (!domain) { console.log(`not ok - ${app} declares no httpApi domain`); process.exit(1) }
const parts = (process.env.SHEM_GOLEM_ORDERING_PART ?? "main,callee").split(",").map((s) => s.trim())
const parallel = Math.max(1, Number(process.env.SHEM_GOLEM_ORDERING_PARALLEL ?? 4) || 4)
const debug = !!process.env.SHEM_PROPERTY_DEBUG

// ---------------------------------------------------------------- shapes (Shem's own helpers, shem/test-properties/shapes)

const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }
let seed = hash(`${process.env.SHEM_PROPERTY_SEED ?? "shem"}:golem-ordering`)
const r = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const pick = (xs) => xs[Math.floor(r() * xs.length)]
// (Shem's own shapes helpers, from the package: one copy for every provider, pass 109; this file's seeded `r` picks)
const { dimension, Coverage: CoreCoverage } = shapes
const pairwise = (dims) => shapes.pairwise(dims, r)
let failed = false
class Coverage extends CoreCoverage { constructor(suite, dims) { super(suite, dims, () => { failed = true }) } }

// ---------------------------------------------------------------- reaching the copy: the CLI, and Http.provider

const base = Date.now()
let calls = 0
const where = (process.env.SHEM_GOLEM_ORDERING_ENV ?? "-L").split(" ").filter(Boolean)
const cli = (args, timeout = 120000) => new Promise((resolve) => {
  const t0 = Date.now()
  execFile("golem", [...args.slice(0, 2), "-A", app, ...where, ...args.slice(2)], { encoding: "utf8", timeout }, (err, stdout, stderr) => {
    const out = `${stdout ?? ""}${err ? stderr ?? "" : ""}`.trim()
    resolve({ ok: !err, text: out.split("\n").pop() ?? "", all: out, ms: Date.now() - t0 })
  })
})
/** An invocation through the ShemCall waiter, as test.sh makes them. */
const invoke = (actor, key, method, argument) => cli(["agent", "invoke", `ShemCall("${base}-${++calls}")`, "invoke", actor, key, method, argument])
const agentId = (actor, key) => `Shem${actor[0].toUpperCase()}${actor.slice(1)}(${JSON.stringify(key)})`
const sleep = (ms) => new Promise((res) => setTimeout(res, ms))
/** Node's fetch drops a Host header: the copy's router is reached by domain, so requests go through node:http. */
const hostFetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" ? input : input.url)
  const headers = Object.fromEntries(new Headers(init.headers ?? {}).entries())
  const body = init.body === undefined || init.body === null ? undefined : typeof init.body === "string" ? Buffer.from(init.body) : Buffer.from(init.body instanceof ArrayBuffer ? new Uint8Array(init.body) : init.body)
  return await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: Number(u.port || 80), path: u.pathname + u.search, method: init.method ?? "GET", headers: { ...headers, host: domain } }, (res) => {
      const chunks = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), { status: res.statusCode, headers: Object.entries(res.headers).filter(([, v]) => typeof v === "string") })))
      res.on("error", reject)
    })
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })
}
const Entry = Schema.Struct({ from: Schema.String, seq: Schema.Number })
const Plan = Schema.Array(Schema.Array(Schema.String))
const Recv = Actor.define("ordrecv", { make: { r: Schema.String }, methods: { mark: { argument: Entry }, log: { result: Schema.Array(Schema.String) } } })
const Send = Actor.define("ordsend", { make: { r: Schema.String }, methods: { report: { result: Schema.Array(Schema.String) } } })
const Back = Actor.define("ordback", { make: { r: Schema.String }, methods: { log: { result: Schema.Array(Schema.String) } } })
const env = ShemProvider.remote({ actors: [Recv, Send, Back] }).pipe(Layer.provideMerge(Http.provider(`http://localhost:${domain.split(":")[1] ?? 80}/shem`, { fetch: hostFetch })))
const run = (eff) => Effect.runPromise(Effect.provide(eff, env))
const ask = (d, rid, method) => run(Actor.client(d)({ r: rid })[method]()).then((x) => x, (e) => ({ error: String(e).split("\n")[0].slice(0, 200) }))
const show = (x) => JSON.stringify(x)

// ---------------------------------------------------------------- restarts

const RESTARTS = ["none", "crash receiver", "crash sender", "interrupt receiver", "interrupt sender"]
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const componentName = /^\s{2}(\S+:effect-main):/m.exec(manifest)?.[1]
let componentId
const workers = async (agent, rest = "", o = {}) => {
  componentId ??= await new Promise((resolve) => execFile("golem", ["component", "get", "-A", app, ...where, componentName, "--format", "json"], { encoding: "utf8" },
    (err, out) => resolve(err ? undefined : JSON.parse(out.slice(out.indexOf("{"))).componentId)))
  return await fetch(`${api}/v1/components/${componentId}/workers/${encodeURIComponent(agent)}${rest}`, { ...o, headers: auth, signal: AbortSignal.timeout(10_000) })
}
const statusOf = async (agent) => { const m = await workers(agent).catch(() => undefined); return m?.status === 200 ? (await m.json()).status : undefined }
/** The server's restart count (agents stopped to be restarted: a crash that landed). */
const restartCount = async () => {
  const m = await (await fetch(`${api}/metrics`, { signal: AbortSignal.timeout(10_000) })).text()
  return Number(/^golem_agent_resource_release_seconds_count\{cause="restart",origin="accepted_stop",outcome="released",stage="primary_execution_stopped"\} (\d+)/m.exec(m)?.[1] ?? 0)
}
/** Whether the agent's oplog holds an `Interrupted` entry at or after `since` (this machine's clock, the server's). */
const interruptedSince = async (agent, since) => {
  for (let from = 1; ;) {
    const r = await workers(agent, `/oplog?count=200&from=${from}`).catch(() => undefined)
    if (r?.status !== 200) return false
    const j = await r.json()
    if (j.entries.some((e) => e.entry.type === "Interrupted" && Date.parse(e.entry.timestamp) >= since)) return true
    if (!j.next || j.entries.length === 0) return false
    from = j.next.nextOplogIndex
  }
}
// (restarts are made one at a time, across the cases running at once: a rise in the server's count is then this one's)
let lane = Promise.resolve()
const oneAtATime = (f) => { const p = lane.then(f); lane = p.catch(() => {}); return p }
/** Crash or interrupt-and-resume one agent in one of its turns (see the top): it is watched (every 20 ms) until it
 *  runs an invocation, then the restart is made and its landing checked, again at a later turn if it did not land,
 *  until `done()`. What was done; `landed` (when, this clock) once one landed. */
const restart = async (how, receiver, sender, done) => {
  if (how === "none") return { lines: [] }
  const id = how.endsWith("receiver") ? receiver : sender
  const crash = how.startsWith("crash")
  const lines = []
  for (let attempts = 0; !done();) {
    if ((await statusOf(id)) !== "Running") { await sleep(20); continue }
    const got = await oneAtATime(async () => {
      const before = crash ? await restartCount() : 0
      const at = Date.now()
      const res = await workers(id, `/interrupt${crash ? "?recovery-immediately=true" : ""}`, { method: "POST" }).catch((e) => ({ status: 0, text: async () => String(e) }))
      const said = res.status === 200 ? "ok" : `${res.status} ${(await res.text()).slice(0, 200)}`
      attempts++
      if (crash) {
        for (const until = Date.now() + 5000; Date.now() < until; await sleep(100)) if ((await restartCount()) > before) return { at, said }
        return { said }
      }
      const landed = await interruptedSince(id, at - 50)
      await sleep(200 + Math.floor(r() * 800))
      const back = await workers(id, "/resume", { method: "POST" }).catch((e) => ({ status: 0, text: async () => String(e) }))
      const resumed = back.status === 200 ? "resumed" : `resume ${back.status} ${(await back.text()).slice(0, 160)}`
      return landed ? { at, said: `${said}, ${resumed}` } : { said: `${said}, ${resumed}` }
    })
    if (got.at !== undefined) {
      lines.push(`${crash ? "crash" : "interrupt"} ${id} landed on attempt ${attempts} (${crash ? "the server's restart count rose" : "an Interrupted oplog entry"}): ${got.said}`)
      return { lines, landed: got.at }
    }
    lines.push(`${crash ? "crash" : "interrupt"} ${id} attempt ${attempts} did not land (${got.said})`)
  }
  lines.push(`${how}: never landed (${id} was not seen running a turn that a restart landed in before the case's work was done)`)
  return { lines }
}
const unlanded = (c, x) => c.restart !== "none" && x.restart.landed === undefined ? `the restart never landed: ${x.restart.lines.join("; ")}` : undefined

// ---------------------------------------------------------------- main: the handler sender and Effect code to one receiver

const HKINDS = ["trigger", "request", "reply", "emit", "timer"]
const FXKINDS = ["none", "call", "trigger", "triggerAt-past", "triggerAt-now", "triggerAt-future"]
const AHEAD = 60
let cases = 0
let restartsDone = 0, restartsMidRun = 0
const runMain = async (c) => {
  const rid = `g${base}-${++cases}`
  const key = `arg:${JSON.stringify({ r: rid })}`
  // (both agents exist before the case starts, so a restart finds them)
  await Promise.all([ask(Send, rid, "report"), ask(Recv, rid, "log")])
  const go = invoke("ordsend", key, "go", JSON.stringify({ plan: c.plan }))
  let done = false
  const restarted = restart(c.restart, agentId("ordrecv", key), agentId("ordsend", key), () => done)
  const fx = [], troubles = []
  for (const [seq, kind] of c.fx.entries()) {
    const issued = Date.now()
    const at = kind === "triggerAt-past" ? new Date(issued - 5000) : kind === "triggerAt-now" ? new Date(issued) : kind === "triggerAt-future" ? new Date(issued + AHEAD) : undefined
    const arg = { from: "fx", seq }
    const send = Effect.suspend(() => { const m = Actor.client(Recv)({ r: rid }); return kind === "call" ? m.mark(arg) : kind === "trigger" ? m.mark.trigger(arg) : m.mark.triggerAt(at, arg) })
    // (a call triggered at a time holds its lane in this process: not awaited, so later sends are made meanwhile)
    const p = run(send).catch((e) => troubles.push(`fx ${seq} (${kind}): ${String(e).split("\n")[0].slice(0, 200)}`))
    if (kind === "call") await p
    fx.push({ seq, kind, issued, due: at === undefined ? issued : Math.max(issued, at.getTime()), ...(at ? { at: at.getTime() } : {}) })
  }
  const goOut = await go
  const goEnd = Date.now()
  const want = c.plan.flat().length
  let hosted = [], log = []
  for (const t0 = Date.now(); Date.now() - t0 < 90000;) {
    hosted = await ask(Send, rid, "report"); log = await ask(Recv, rid, "log")
    if (Array.isArray(hosted) && hosted.length > 0 && Array.isArray(log) && log.filter((l) => l.startsWith("fx:")).length >= c.fx.length && log.filter((l) => l.startsWith("snd:")).length >= want) break
    await sleep(300)
  }
  done = true
  const restartOut = await restarted
  if (restartOut.landed !== undefined) { restartsDone++; if (restartOut.landed < goEnd) restartsMidRun++ }
  await sleep(1500)   // (a little longer: a send applied twice shows)
  hosted = await ask(Send, rid, "report"); log = await ask(Recv, rid, "log")
  if (!Array.isArray(hosted)) { troubles.push(`report: ${hosted.error}`); hosted = [] }
  if (!Array.isArray(log)) { troubles.push(`log: ${log.error}`); log = [] }
  let report
  if (hosted.length !== 1) report = `hosted ${hosted.length} times: ${show(hosted)}`
  else { try { report = JSON.parse(hosted[0]) } catch { report = `hosted ${hosted[0]}` } }
  return { rid, go: goOut.text, goMs: goOut.ms, restart: restartOut, log, report, fx, troubles }
}
/** delivery.ts's judge, plus the count the plan makes (memory's: every planned send, timers' at their end). */
const judge = (c, run, atLeastOnce) => {
  const t = run.troubles.length > 0 ? `; troubles: ${run.troubles.join("; ")}` : ""
  const missed = unlanded(c, run)
  if (missed) return missed
  if (typeof run.report === "string") return `the handler sender: ${run.report}${t}`
  const rep = run.report
  const planned = c.plan.flat().length
  if (rep.sent !== planned) return `the handler sender reports ${rep.sent} sends, its plan makes ${planned} (memory: ${planned})${t}`
  const seqsOf = (from) => run.log.filter((l) => l.startsWith(`${from}:`)).map((l) => Number(l.slice(from.length + 1)))
  const sorted = (xs) => [...xs].sort((a, b) => a - b).join()
  const snd = seqsOf("snd")
  for (let s = 0; s < rep.sent; s++) {
    const n = snd.filter((x) => x === s).length
    if (n === 0 || (n > 1 && !atLeastOnce)) return `the handler sender's send ${s} applied ${n} times (receiver's log: ${show(snd)}; memory: ${show([...Array(planned).keys()])})${t}`
  }
  if (snd.some((s) => s >= rep.sent)) return `the receiver applied a send never sent (${show(snd)}, ${rep.sent} sent)${t}`
  if (sorted(rep.replies) !== sorted(rep.echoSent)) return `replies came back as ${show(rep.replies)}, asked ${show(rep.echoSent)}${t}`
  const feeds = c.plan.flat().filter((k) => k === "emit").length
  const ends = rep.elements.filter((e) => e.startsWith("end:")).length
  if (ends !== feeds) return `${ends} emitting children ended, ${feeds} started (${show(rep.elements)})${t}`
  const byFeed = new Map()
  for (const e of rep.elements) {
    if (!e.startsWith("el:")) continue
    const v = Number(e.slice(3)), f = Math.floor(v / 100)
    byFeed.set(f, [...(byFeed.get(f) ?? []), v % 100])
  }
  for (const [f, vs] of byFeed) if ((atLeastOnce ? sorted([...new Set(vs)]) : sorted(vs)) !== "0,1,2") return `the emitting child of send ${f} gave its elements as ${show(vs)}, emitted 0, 1, 2${t}`
  const fxs = seqsOf("fx")
  for (const x of run.fx) {
    const n = fxs.filter((s) => s === x.seq).length
    if (n === 0 || (n > 1 && !atLeastOnce)) return `Effect code's send ${x.seq} (${x.kind}) applied ${n} times (log ${show(fxs)})${t}`
  }
  if (t) return `troubles${t}`
  return undefined
}
const duplicates = (log) => log.filter((l, i) => log.indexOf(l) !== i)
const showMain = (c) => `turns ${c.plan.map((s) => `[${s.join(" ")}]`).join(" ")}; Effect code: ${c.fx.join(", ") || "nothing"}; restart: ${c.restart}\n    as JSON: ${JSON.stringify(c)}`
const showMainRun = (x) => `run ${x.rid}: go answered (${x.goMs} ms) ${x.go}\n      restart: ${x.restart.lines.join("; ") || "none"}\n      receiver's log: ${show(x.log)}\n      sender's report: ${show(x.report)}${x.troubles.length ? `\n      troubles: ${x.troubles.join("; ")}` : ""}`
const mainCase = (row, restartShape) => {
  const a = row["first handler send"], b = row["second handler send"]
  const tail = Array.from({ length: Math.floor(r() * 3) }, () => [pick(HKINDS), ...(r() < 0.4 ? [pick(HKINDS)] : [])])
  const plan = row["handler turns"] === "one turn" ? [[a, b], ...tail] : [[a], [b], ...tail]
  const fx = [row["first fx send"] ?? "none", row["second fx send"] ?? "none", ...Array.from({ length: Math.floor(r() * 2) }, () => pick(FXKINDS.slice(1)))].filter((k) => k !== "none")
  return { plan, fx, restart: restartShape ?? row["restart"] ?? "none" }
}

// ---------------------------------------------------------------- callee: the callee to its caller

const CKINDS = ["trigger", "request", "element"]
const CRESTARTS = ["none", "crash callee", "crash caller", "interrupt callee", "interrupt caller"]
const expectedBack = (c) => { const out = []; let seq = 0; for (const t of c.plan) for (const k of t) out.push(`${k === "element" ? "el" : "note"}:${seq++}`); return [...out, `end:${c.end}`] }
const judgeBack = (c, log, atLeastOnce) => {
  const want = expectedBack(c)
  for (const w of want) { const n = log.filter((l) => l === w).length; if (n === 0 || (n > 1 && !atLeastOnce)) return `the caller logged ${w} ${n} times: ${show(log)}; memory: ${show(want)}` }
  if (log.some((l) => !want.includes(l))) return `the caller logged what the callee never sent: ${show(log)}; memory: ${show(want)}`
  return undefined
}
const runBack = async (c) => {
  const rid = `b${base}-${++cases}`
  const key = `arg:${JSON.stringify({ r: rid })}`
  await ask(Back, rid, "log")
  const started = invoke("ordback", key, "ask", JSON.stringify({ plan: c.plan, end: c.end }))
  const how = c.restart.replace("callee", "receiver").replace("caller", "sender")
  let done = false
  const restarted = restart(how, agentId("ordcallee", key), agentId("ordback", key), () => done)
  const a = await started
  let log = []
  for (const t0 = Date.now(); Date.now() - t0 < 90000;) {
    log = await ask(Back, rid, "log")
    if (Array.isArray(log) && log.some((l) => l.startsWith("end:"))) break
    await sleep(300)
  }
  done = true
  const rs = await restarted
  await sleep(1500)
  log = await ask(Back, rid, "log")
  return { rid, ask: a.text, restart: rs, log: Array.isArray(log) ? log : [`(no log: ${log.error})`] }
}
const backCase = (row) => {
  const a = row["first callee send"], b = row["second callee send"]
  let plan = row["callee turns"] === "one turn" ? [[a, b]] : [[a], [b]]
  if (r() < 0.4) plan[plan.length - 1].push(pick(CKINDS))
  if (plan[plan.length - 1].includes("request")) plan = [...plan, []]
  return { plan, end: row["end"], restart: row["restart"] ?? "none" }
}
const showBack = (c) => `the callee's turns ${c.plan.map((t) => `[${t.join(" ")}]`).join(" ")}, then a ${c.end}; restart: ${c.restart}\n    as JSON: ${JSON.stringify(c)}`
const showBackRun = (x) => `run ${x.rid}: ask answered ${x.ask}\n      restart: ${x.restart.lines.join("; ") || "none"}\n      caller's log: ${show(x.log)}`

// ---------------------------------------------------------------- the passes

/** Runs `rows` `parallel` at a time; each case checked, a failing one run again; prints ok / not ok. */
const pass = async (name, coverage, rows, toCase, runCase, judgeRun, showCase, showRun, dupsOf) => {
  const cs = rows.map((row) => { coverage.saw(row); return toCase(row) })
  const fails = [], notes = []
  let i = 0
  const worker = async () => {
    while (i < cs.length) {
      const c = cs[i++]
      const x = await runCase(c)
      if (debug) console.error(`# ${showCase(c)}\n#   ${showRun(x)}`)
      const d = dupsOf(x)
      if (d.length > 0) notes.push(`${showCase(c).split("\n")[0]}: applied again ${show(d)}`)
      const why = judgeRun(c, x)
      if (why === undefined) continue
      const y = await runCase(c)
      const again = judgeRun(c, y)
      if (again === undefined) { notes.push(`${showCase(c).split("\n")[0]}: failed once (${why}), held on a second run`); continue }
      fails.push(`${showCase(c)}\n    why: ${why}\n    ${showRun(x)}\n    again: ${again}\n    ${showRun(y)}`)
    }
  }
  await Promise.all(Array.from({ length: parallel }, worker))
  if (fails.length === 0) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${fails.length} of ${cs.length} cases fail:\n  ${fails.join("\n  ").split("\n").join("\n  ")}`) }
  for (const n of notes) console.log(`# note: ${n}`)
  coverage.report()
  console.log(`# ${cs.length} cases`)
}
const started = Date.now()
// (one main case, as a failure prints it: SHEM_GOLEM_ORDERING_CASE='<as JSON>', run SHEM_PROPERTY_RUNS times, default 3)
if (process.env.SHEM_GOLEM_ORDERING_CASE) {
  const c = JSON.parse(process.env.SHEM_GOLEM_ORDERING_CASE)
  let bad = 0
  const n = Math.max(1, Number(process.env.SHEM_PROPERTY_RUNS ?? 3) || 3)
  for (let i = 0; i < n; i++) {
    const x = await runMain(c)
    const why = judge(c, x, c.restart !== "none")
    if (why) bad++
    console.log(`${why ? "not ok" : "ok"} - ${showMain(c).split("\n")[0]} (run ${i + 1})${why ? `\n  why: ${why}` : ""}\n  ${showMainRun(x)}`)
  }
  process.exit(bad > 0 ? 1 : 0)
}
const mainDims = [
  dimension("first handler send", HKINDS), dimension("second handler send", HKINDS), dimension("handler turns", ["one turn", "two turns"]),
  dimension("first fx send", FXKINDS), dimension("second fx send", FXKINDS)
]
const backDims = [dimension("first callee send", CKINDS), dimension("second callee send", CKINDS), dimension("callee turns", ["one turn", "two turns"]), dimension("end", ["reply", "failure"])]
if (parts.includes("main")) {
  await pass("Golem delivery: a handler's triggers, requests, replies, emitting requests and timers, and Effect code's calls, triggers and triggerAts (Http.provider), each applied once, none lost, in any order; each reply and each of a child's elements arrives",
    new Coverage("golem delivery", mainDims), pairwise(mainDims), (row) => mainCase(row, "none"), runMain, (c, x) => judge(c, x, false), showMain, showMainRun, (x) => duplicates(x.log))
}
if (parts.includes("callee")) {
  await pass("Golem delivery, the callee to its caller: triggers, requests, elements and the reply or failure each arrive, none lost, nothing never sent",
    new Coverage("golem callee to caller", backDims), pairwise(backDims), backCase, runBack, (c, x) => judgeBack(c, x.log, false), showBack, showBackRun, (x) => duplicates(x.log))
}
if (parts.includes("restart")) {
  const rDims = [dimension("first handler send", HKINDS), dimension("second handler send", HKINDS), dimension("handler turns", ["one turn", "two turns"]),
    dimension("restart", RESTARTS.slice(1)), dimension("first fx send", ["none", "call", "trigger", "triggerAt-future"])]
  await pass("Golem delivery across a crash or an interrupt (sender or receiver agent): each send applied at least once, none lost; each reply and each of a child's elements arrives",
    new Coverage("golem delivery across a restart", rDims), pairwise(rDims), (row) => mainCase(row), runMain, (c, x) => judge(c, x, true), showMain, showMainRun, (x) => duplicates(x.log))
  const rbDims = [...backDims, dimension("restart", CRESTARTS.slice(1))]
  await pass("Golem callee to caller across a crash or an interrupt (callee or caller agent): triggers, requests, elements and the end each at least once",
    new Coverage("golem callee to caller across a restart", rbDims), pairwise(rbDims), backCase, runBack, (c, x) => unlanded(c, x) ?? judgeBack(c, x.log, true), showBack, showBackRun, (x) => duplicates(x.log))
}
if (restartsDone > 0) console.log(`# ${restartsMidRun} of ${restartsDone} handler-sender restarts landed before \`go\` answered (the rest after its end, while late sends and Effect code's may still be in flight)`)
console.log(`# parts ${parts.join(",")} on ${app} (${domain}); ran in ${Math.round((Date.now() - started) / 1000)} s`)
process.exit(failed ? 1 : 0)
