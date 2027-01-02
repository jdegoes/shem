// stream-paths (test.sh, the shared part): an outside caller's streaming call answers as on every other provider
// through each path a user has, now that Shem's waiter (`ShemCall`) is ephemeral (Invariant Q, step 2e) and Golem's
// own CLI refuses a streaming method of an ephemeral agent (G39: `golem agent invoke … ShemCall(…) stream`, the one
// path lost). Folds in long-call (its 70 s call and its paths). The paths:
// - `shem call`, Shem's own command line, streaming: in process (an application module whose provider is
//   `Http.provider` over the Golem router, scripts/stream-cli-app.mjs) and with `--url` aimed at the router;
// - the router's HTTP stream (NDJSON, `POST /shem/slow/<key>/pair`);
// - Golem's REST API, `agents/invoke-agent`: the waiter's `invoke` (the whole answer at once); its `stream` is refused,
//   as Golem 1.6.4 refuses every streaming method over REST (400 TYPE_CHECKER_ERROR, "attached invocation session",
//   README): checked refused once (stream-paths-rest-stream-refused), so that a Golem that lifts it is noticed;
// - a TypeScript bridge Golem generates for the waiter (`golem generate-bridge`): its `stream` and its `invoke`;
// - Golem's CLI with the waiter's `invoke` (its `stream` is G39's: probed, said, not judged).
// Two cases on each: `slow.pair` with `millis` SHORT_MS, and with LONG_MS, longer than an ephemeral agent may wait in
// one go (60 s, G27). `slow.pair` emits 1 and 2 at once, then 3 and its result "done" `millis` later; on every
// provider (code/shem's memory and cluster providers alike) that is success "done" with elements 1, 2, 3, the elements
// before the end on a stream. Each path must give exactly that. A path that streams live (`shem call`, the router, a
// bridge stream that iterates) must also give elements 1 and 2 at least LONG_MS / 2 before the end in the long case:
// a path that held them until the end would pass the order check alone.
// Bounds: the long case's wait is LONG_MS twice (long-call's: the call's own time, a timer's lateness, at most 1 s on a
// server running nothing else, scripts/timer-prompt.mjs's PROMPT, and the waiter's last poll, WAITER_POLL, 250 ms, the
// rest for a shared server's load); the short case's is test.sh's INVOKE_SECONDS, 3 × 34 s, three times the longest
// silence measured for the shared part's checks. Past its bound a path fails as hung.
// Mutants: `waiter-awaits-promise` (q-gate.mjs's, the waiter as before step 2e, applied to src/shem-golem.ts, built and
// deployed) fails the waiter's paths (REST, bridge, Golem's CLI) in the long case at 60 s; `--mutant router-buffered`
// (here, no rebuild) reads the router's answer only once it has ended, as a router that buffered its stream would give
// it, and the router path's long case must fail on liveness.
//   node scripts/stream-paths.mjs <run> [--mutant router-buffered]
//   node scripts/stream-paths.mjs --self-test [--mutant router-buffered]
//     (no Golem, test.sh's setup part: the parsers, the liveness rule, and the shem call and HTTP paths against
//     Shem's own Http.handler on the memory provider, a short call and a 3 s one; under the mutant, the router path's
//     3 s call must be refused as not live)
import { execFile, execFileSync, spawn } from "node:child_process"
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import "./env.mjs"
import { deployPlace } from "./scratch-app.mjs"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const EPHEMERAL_WAIT = 60_000, LONG_MS = EPHEMERAL_WAIT + 10_000, SHORT_MS = 500
const LONG_BOUND = 2 * LONG_MS, SHORT_BOUND = 3 * 34_000
const here = new URL("..", import.meta.url).pathname
const shemRoot = join(here, "..", "shem")
const shemBin = join(shemRoot, "bin", "shem.mjs")
const args = process.argv.slice(2)
const selfTest = args.includes("--self-test")
const mutant = args.includes("--mutant") ? args[args.indexOf("--mutant") + 1] : undefined
if (mutant !== undefined && mutant !== "router-buffered") { console.log(`not ok - stream-paths: no mutant ${mutant} (router-buffered)`); process.exit(2) }
let failed = false
const say = (name, ok, why) => { if (ok) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${why}`) } }
const diag = (text) => console.log(`# ${text}`)

// ---------------------------------------------------------------- reading an answer, whatever carried it

/** Every JSON object in `x`: `x` itself, each string in it parsed (a line at a time, and once more if a line parses
 *  to a string: a waiter's answer is JSON text, which its carrier may quote again). */
const objectsIn = (x, out = []) => {
  if (typeof x === "string") {
    for (const line of x.split("\n")) {
      const l = line.trim()
      if (l === "") continue
      let v
      try { v = JSON.parse(l) } catch { const i = l.indexOf("{"); if (i > 0) { try { v = JSON.parse(l.slice(i)) } catch { v = undefined } } }
      if (v !== undefined && v !== l) objectsIn(v, out)
    }
  } else if (Array.isArray(x)) for (const v of x) objectsIn(v, out)
  else if (x !== null && typeof x === "object") {
    out.push(x)
    for (const v of Object.values(x)) if (typeof v === "string" || (v !== null && typeof v === "object")) objectsIn(v, out)
  }
  return out
}
/** An answer's elements and end, in the forms Shem gives them: a router's or `shem call`'s lines (`{"element"}`,
 *  then `{"result"}`, `{"error"}`, `{"interrupted"}` or `{"defect"}`), or a waiter's (`{"element"}` lines then an
 *  exit, `{"_tag", "value", "elements"}`). */
const outcomeOf = (x) => {
  const os = objectsIn(x)
  const lines = os.filter((o) => Object.keys(o).length === 1 && "element" in o).map((o) => o.element)
  const exit = os.find((o) => typeof o._tag === "string" && ["Success", "Failure", "Interrupt", "Die", "Unavailable"].includes(o._tag))
  const end = exit !== undefined ? { tag: exit._tag, value: exit.value ?? exit.error }
    : (() => { const e = os.find((o) => "result" in o || "error" in o || "interrupted" in o || "defect" in o); return e === undefined ? undefined : "result" in e ? { tag: "Success", value: e.result } : "error" in e ? { tag: "Failure", value: e.error } : { tag: "interrupted" in e ? "Interrupt" : "Die", value: e.defect } })()
  const elements = lines.length > 0 ? lines : Array.isArray(exit?.elements) ? exit.elements : []
  return { elements, end }
}
const EXPECTED = JSON.stringify({ elements: [1, 2, 3], end: { tag: "Success", value: "done" } })
/** A path's answer judged: the outcome every provider gives, within its bound, and live where it streams. */
const judge = (name, r, longCase, live, callMs = LONG_MS) => {
  if (r.error !== undefined) return say(name, false, `no answer after ${r.ms} ms: ${r.error}`)
  const o = outcomeOf(r.text)
  if (JSON.stringify(o) !== EXPECTED) return say(name, false, `answered ${JSON.stringify(o)} after ${r.ms} ms, not ${EXPECTED}: ${String(typeof r.text === "string" ? r.text : JSON.stringify(r.text)).slice(-300)}`)
  if (longCase && r.ms < callMs) return say(name, false, `answered after ${r.ms} ms, before the call's ${callMs} ms`)
  if (longCase && live) {
    const second = r.times?.find((t) => t.line.includes('"element":2'))?.at, end = r.times?.at(-1)?.at
    if (second === undefined || end === undefined || end - second < callMs / 2) return say(name, false, `not live: element 2 at ${second} ms, the end at ${end} ms (the elements must come at least ${callMs / 2} ms before the end)`)
  }
  say(name, true)
}
/** A path, timed: its answer (and, for a stream read here, each line's arrival), or why it has none. */
const timed = async (f) => {
  const t0 = Date.now()
  try { const got = await f(t0); return { ...(typeof got === "object" && got !== null && "text" in got ? got : { text: got }), ms: Date.now() - t0 } }
  catch (e) { return { error: String(e?.message ?? e).split("\n").slice(0, 3).join(" "), ms: Date.now() - t0 } }
}
/** A body read as it comes, each line with its arrival (ms since t0); `buffered`, all at once at its end. */
const readLines = async (body, t0, buffered) => {
  const times = []
  let text = ""
  if (buffered) { text = await new Response(body).text(); for (const line of text.split("\n")) if (line.trim()) times.push({ line, at: Date.now() - t0 }) }
  else {
    const dec = new TextDecoder()
    let rest = ""
    for await (const chunk of body) {
      const s = rest + dec.decode(chunk, { stream: true }), parts = s.split("\n")
      rest = parts.pop()
      for (const line of parts) if (line.trim()) { times.push({ line, at: Date.now() - t0 }); text += `${line}\n` }
    }
    if (rest.trim()) { times.push({ line: rest, at: Date.now() - t0 }); text += rest }
  }
  return { text, times }
}
/** A process's stdout, each line with its arrival, bounded. */
const processLines = (cmd, argv, t0, bound, env = {}) => new Promise((resolve, reject) => {
  const p = spawn(cmd, argv, { cwd: here, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] })
  const times = []
  let text = "", err = "", rest = ""
  const timer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error(`killed at ${bound} ms; ${err.slice(-300)}`)) }, bound)
  p.stdout.setEncoding("utf8").on("data", (s) => {
    const parts = (rest + s).split("\n")
    rest = parts.pop()
    for (const line of parts) if (line.trim()) { times.push({ line, at: Date.now() - t0 }); text += `${line}\n` }
  })
  p.stderr.setEncoding("utf8").on("data", (s) => { err += s })
  p.on("close", (code) => {
    clearTimeout(timer)
    if (rest.trim()) { times.push({ line: rest, at: Date.now() - t0 }); text += rest }
    if (code !== 0) reject(new Error(`exit ${code}: ${(err || text).slice(-300)}`)); else resolve({ text, times })
  })
})

// ---------------------------------------------------------------- the paths

/** `shem call` and the router's HTTP stream, against `base` (the router's `/shem`, or a stand-in's). */
const shemPaths = (base, httpRoot, keyOf) => [
  ["shem-call", true, (c, t0) => processLines(process.execPath, [shemBin, "call", "slow", JSON.stringify({ run: keyOf(1, c) }), "pair", `millis:=${c.millis}`, "--app", join(here, "scripts", "stream-cli-app.mjs")], t0, c.bound, { SHEM_GOLEM_HTTP: httpRoot })],
  ["shem-call-url", true, (c, t0) => processLines(process.execPath, [shemBin, "call", "slow", JSON.stringify({ run: keyOf(2, c) }), "pair", `millis:=${c.millis}`, "--url", base], t0, c.bound)],
  ["router-http", true, async (c, t0) => {
    const key = encodeURIComponent(`arg:${JSON.stringify({ run: keyOf(3, c) })}`)
    const r = await fetch(`${base}/slow/${key}/pair`, { method: "POST", body: JSON.stringify({ millis: c.millis }), signal: ownSignal(c.bound, routeOwn(`${base}/slow/${key}/pair`)) })
    if (r.status !== 200) throw new Error(`${r.status} ${(await r.text()).slice(0, 300)}`)
    return await readLines(r.body, t0, mutant === "router-buffered")
  }]
]
const cases = [{ name: "short", millis: SHORT_MS, bound: SHORT_BOUND, long: false }, { name: "long", millis: LONG_MS, bound: LONG_BOUND, long: true }]

if (selfTest) {
  // Shem's own Http.handler, the memory provider, a `slow` like the app's: the parsers and the first three paths
  const shem = pathToFileURL(`${shemRoot}/`)
  const { Effect, Layer, Schema } = await import(pathToFileURL(createRequire(new URL("package.json", shem)).resolve("effect")).href)
  const { Actor, Call, Http, Method, ShemProvider, Timer } = await import(new URL("dist/src/shem/index.js", shem).href)
  const Slow = Actor.define("slow", { make: { run: Schema.Number }, methods: { pair: { argument: { millis: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
  const slow = Actor.implement(Slow)({ methods: { pair: Method.implement(Slow.methods.pair)({ calls: { t: Call.one(Timer.Sleep) },
    on: { start: ({ argument, emit, request }) => [emit(1), emit(2), request.t({ millis: argument.millis })], response: { t: ({ emit, succeed }) => [emit(3), succeed("done")] } } }) } })
  // (the handler lives while the self-test runs: its provider is torn down with the Effect that built it)
  let handler
  const ready = new Promise((up) => { handler = up })
  let release
  const held = new Promise((done) => { release = done })
  const life = Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    handler(yield* Http.handler(Slow))
    yield* Effect.promise(() => held)
  })).pipe(Effect.provide(ShemProvider.host(slow).pipe(Layer.provideMerge(ShemProvider.memory)))))
  const handle = await Promise.race([ready, life.then(() => { throw new Error("the handler ended") })])
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const url = new URL(req.url, "http://127.0.0.1"), path = url.pathname.replace(/^\/shem/, "")
    const r = await handle(new Request(`http://127.0.0.1${path}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }))
    res.writeHead(r.status, Object.fromEntries(r.headers))
    if (r.body) for await (const c of r.body) res.write(c)
    res.end()
  })
  await new Promise((up) => server.listen(0, "127.0.0.1", up))
  const root = `http://127.0.0.1:${server.address().port}`
  const c = { ...cases[0], bound: 30_000 }
  for (const [name, , f] of shemPaths(`${root}/shem`, root, (p) => p)) judge(`stream-paths-self-test-${name}`, await timed((t0) => f(c, t0)), false, false)
  // (a longer call, 3 s, judged as the long case is: live on each path; under the `router-buffered` mutant the router
  // path is not, and must fail)
  const longer = { name: "longer", millis: 3000, bound: 30_000, long: true }
  for (const [name, , f] of shemPaths(`${root}/shem`, root, (p) => p + 10)) {
    const r = await timed((t0) => f(longer, t0))
    if (mutant === "router-buffered" && name === "router-http") {
      const was = failed, log = console.log
      let refused = false
      console.log = (l) => { if (String(l).startsWith("not ok")) refused = true }
      judge(name, r, true, true, 3000)
      console.log = log
      failed = was
      say("stream-paths-self-test-mutant-router-buffered", refused, "the router path held until its end passed as live")
    } else judge(`stream-paths-self-test-${name}-live`, r, true, true, 3000)
  }
  // (the waiter's forms, as Golem's carriers bring them)
  const waiter = JSON.stringify({ _tag: "Success", value: "done", elements: [1, 2, 3] })
  for (const [form, text] of [["cli-invoke", `Invoking agent x\n${JSON.stringify(waiter)}`], ["rest-invoke", { result: { kind: "string", value: waiter } }],
    ["stream-lines", ['{"element":1}', '{"element":2}', '{"element":3}', JSON.stringify({ _tag: "Success", value: "done" })]]])
    judge(`stream-paths-self-test-parse-${form}`, { text, ms: 0 }, false, false)
  say("stream-paths-self-test-parse-wrong", JSON.stringify(outcomeOf('{"element":1}\n{"element":3}\n{"result":"done"}')) !== EXPECTED, "a stream missing element 2 passed")
  // (the liveness rule: a long answer whose elements came only with the end is refused)
  const heldAnswer = { text: '{"element":1}\n{"element":2}\n{"element":3}\n{"result":"done"}', ms: LONG_MS + 1, times: [1, 2, 3, 4].map((i) => ({ line: i === 2 ? '{"element":2}' : "x", at: LONG_MS })) }
  const wasFailed = failed
  failed = false
  const log = console.log
  let liveRefused = false
  console.log = (l) => { if (String(l).startsWith("not ok")) liveRefused = true }
  judge("held", heldAnswer, true, true)
  console.log = log
  failed = wasFailed
  say("stream-paths-self-test-liveness", liveRefused, "an answer held until its end passed as live")
  server.close()
  release()
  await life
  process.exit(failed ? 1 : 0)
}

// ---------------------------------------------------------------- on a Golem server
const { need } = await import("./env.mjs")
const run = Number(args.find((a) => /^\d+$/.test(a)))
if (!Number.isFinite(run)) { console.log("not ok - stream-paths: give the run (a number)"); process.exit(2) }
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
// (each path and case its own `slow` actor: they all run at once)
const keyOf = (path, c) => run * 1000 + path * 10 + (c.long ? 1 : 0)
const rest = async (path, o = {}, bound = LONG_BOUND) => {
  const r = await fetch(`${api}/v1/${path}`, { ...o, headers: { authorization: `Bearer ${token}`, ...(o.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(bound) })
  return { status: r.status, text: await r.text() }
}
const component = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))) })()
const envName = JSON.parse((await rest(`envs/${component.environmentId}`)).text).name
const str = (value) => ({ kind: "string", value })
const golemCli = (argv, bound) => new Promise((resolve, reject) => execFile("golem", argv, { cwd: here, encoding: "utf8", timeout: bound, maxBuffer: 16 * 1024 * 1024 }, (e, out, err) =>
  e ? reject(new Error(`${e.killed ? `killed at ${bound} ms; ` : ""}${String(err || out || e.message).slice(-400)}`)) : resolve(out)))
const slowKey = (p, c) => `arg:${JSON.stringify({ run: keyOf(p, c) })}`
const restWaiter = (method, p, c, label) => async () => {
  const r = await rest("agents/invoke-agent", { method: "POST", body: JSON.stringify({
    appName: "shemgolem", envName, agentTypeName: "ShemCall", mode: "await", methodName: method,
    parameters: { kind: "record", value: { fields: [str(`${run}-sp-${label}`)] } },
    methodParameters: { kind: "record", value: { fields: [str("slow"), str(slowKey(p, c)), str("pair"), str(JSON.stringify({ millis: c.millis }))] } } }) }, c.bound)
  if (c.long === false) diag(`${label}: Golem's answer, its shape: ${JSON.stringify(shapeOf(tryJson(r.text)))}`)
  if (r.status !== 200) throw new Error(`${r.status} ${r.text.slice(0, 400)}`)
  return tryJson(r.text)
}
const tryJson = (t) => { try { return JSON.parse(t) } catch { return t } }
const shapeOf = (x, depth = 3) => x === null ? "null" : Array.isArray(x) ? (x.length ? [shapeOf(x[0], depth - 1)] : []) : typeof x === "object" ? (depth === 0 ? "object" : Object.fromEntries(Object.entries(x).slice(0, 16).map(([k, v]) => [k, shapeOf(v, depth - 1)]))) : typeof x

// the bridge, generated and built first (its build is not the call's time)
const bridgeDir = join(here, "golem-temp", `stream-paths-bridge-${run}`)
const bridge = await timed(async () => {
  rmSync(bridgeDir, { recursive: true, force: true })
  // (generate-bridge runs Golem's check, which writes its managed files into the folder it runs in and, in a tree
  // without them, asks to (non-interactive: refused): in a run, from a scratch copy, its changes applied there with
  // -Y, never here; ticket 318, f318b, scripts/scratch-app.mjs)
  const place = deployPlace(here)
  try {
    execFileSync("golem", ["generate-bridge", ...(place === here ? [] : ["-Y"]), "-L", "--language", "typescript", "--agent-type-name", "ShemCall", "--output-dir", bridgeDir], { cwd: place, stdio: ["ignore", "pipe", "pipe"], timeout: LONG_BOUND })
  } catch (e) { throw new Error(`golem generate-bridge in ${place} failed: ${String(e.stderr ?? e.message).replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").slice(-3).join(" ")}`) }
  const pkg = readdirSync(bridgeDir).map((d) => join(bridgeDir, d)).find((d) => existsSync(join(d, "package.json")))
  if (pkg === undefined) throw new Error(`no package generated in ${bridgeDir}`)
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: pkg, stdio: ["ignore", "pipe", "pipe"], timeout: LONG_BOUND })
  execFileSync("npm", ["run", "build", "--silent"], { cwd: pkg, stdio: ["ignore", "pipe", "pipe"], timeout: LONG_BOUND })
  const meta = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"))
  const dot = meta.exports?.["."] ?? meta.exports
  const entry = typeof dot === "string" ? dot : dot?.import ?? dot?.default ?? meta.module ?? meta.main
  if (typeof entry !== "string") throw new Error(`the generated package names no entry (${JSON.stringify(meta.exports ?? meta.main)})`)
  const m = await import(pathToFileURL(join(pkg, entry)).href)
  m.configure({ server: { type: "custom", url: api, token }, application: "shemgolem", environment: envName })
  return m
})
if (bridge.error !== undefined) say("stream-paths-bridge-built", false, bridge.error)
/** The bridge's answer read: an async iterable (a stream) line by line, with arrivals; else as it is. */
const bridgeRead = async (got, t0, label) => {
  diag(`${label}: the bridge's answer, its shape: ${got !== null && typeof got === "object" && Symbol.asyncIterator in got ? "async iterable" : JSON.stringify(shapeOf(got))}`)
  if (got === null || typeof got !== "object" || !(Symbol.asyncIterator in got)) return got
  const times = []
  let text = ""
  for await (const item of got) { const line = typeof item === "string" ? item : JSON.stringify(item); times.push({ line, at: Date.now() - t0 }); text += `${line}\n` }
  return { text, times }
}
const bridgeWaiter = (method, p, c, label) => async (t0) => {
  const waiter = await bridge.text.ShemCall.newPhantom(`${run}-sp-${label}`)
  return await Promise.race([
    (async () => bridgeRead(await waiter[method]("slow", slowKey(p, c), "pair", JSON.stringify({ millis: c.millis })), t0, label))(),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer by ${c.bound} ms`)), c.bound).unref())])
}

const all = []
for (const c of cases) {
  for (const [name, live, f] of shemPaths(`${http}/shem`, http, keyOf)) all.push([`stream-paths-${name}-${c.name}`, c.long, live, (t0) => f(c, t0)])
  all.push([`stream-paths-rest-invoke-${c.name}`, c.long, false, restWaiter("invoke", 5, c, `rest-invoke-${c.name}`)])
  if (bridge.error === undefined) {
    all.push([`stream-paths-bridge-stream-${c.name}`, c.long, "if-iterable", bridgeWaiter("stream", 6, c, `bridge-stream-${c.name}`)])
    all.push([`stream-paths-bridge-invoke-${c.name}`, c.long, false, bridgeWaiter("invoke", 7, c, `bridge-invoke-${c.name}`)])
  }
  all.push([`stream-paths-golem-cli-invoke-${c.name}`, c.long, false, () => golemCli(["agent", "invoke", "-L", `ShemCall("${run}-sp-cli-${c.name}")`, "invoke", "slow", slowKey(8, c), "pair", JSON.stringify({ millis: c.millis })], c.bound)])
}
// (REST streaming, refused by Golem 1.6.4: its documented refusal checked once, short; an answer fails the check, so
// that the docs and this path are revisited)
const restStream = timed(restWaiter("stream", 4, cases[0], "rest-stream"))
// (G39's path, probed once, short: said, not judged; when Golem accepts it, the check says so)
const g39 = timed(() => golemCli(["agent", "invoke", "-L", `ShemCall("${run}-sp-g39")`, "stream", "slow", slowKey(9, cases[0]), "pair", JSON.stringify({ millis: SHORT_MS })], SHORT_BOUND))
// (all at once: each its own actor, so they wait together, LONG_MS in all)
const results = await Promise.all(all.map(([, , , f]) => timed(f)))
all.forEach(([name, long, live], k) => judge(name, results[k], long, live === "if-iterable" ? Array.isArray(results[k].times) : live))
const refused = await restStream
say("stream-paths-rest-stream-refused", refused.error !== undefined && /^400 /.test(refused.error) && refused.error.includes("TYPE_CHECKER_ERROR") && refused.error.includes("attached invocation session"),
  refused.error !== undefined ? `not the documented refusal: ${refused.error.slice(0, 300)}` : `Golem now answers REST streaming (${JSON.stringify(outcomeOf(refused.text ?? refused))}): judge it as the other paths, and update the README`)
const probe = await g39
diag(`G39: golem agent invoke … ShemCall(…) stream: ${probe.error !== undefined ? `refused (${probe.error.slice(0, 200)})` : `now answers: ${JSON.stringify(outcomeOf(probe.text))} (G39 may be fixed: say so)`}`)
rmSync(bridgeDir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
