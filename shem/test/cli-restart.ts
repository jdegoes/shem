// `shem restart` (ticket 72): the application behind `shem serve` (and `shem dev`) stopped and started again over its
// SQLite store, on demand (test/cli-app-restart.ts). A crash mid-call: a submitted call sleeping on a timer ends after
// the restart, its side effect kept once per idempotency key; a call in flight, held on a gate the test opens only once
// the crash has landed (ticket 300), exits 3 with its key, its work done once after
// the restart. A graceful restart runs the finalizers, a crash does not. The port, URL and ports file stay. The
// refusals (no --url, a deployment's router, nothing listening, memory, one actor on SQLite) and a restart whose new
// application does not start (503 until restarted again). The Golem form's refusals and --dry-run, which run nothing
// (no Golem server here: its pass-through is checked by shem-golem's scripts/restart-actor.mjs), and one
// actor behind serve on golem-local, over a stand-in launcher (on a Golem server: shem-golem's CLI-GLS3). Processes of their own
// (bin/shem.mjs), each stopped on every exit path (test/children.ts).
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { Effect } from "effect"
import * as Http from "../src/shem/Http.js"
import { ShemProvider } from "../src/shem/index.js"
import { golemAgentId } from "../src/shem/cli/restart.js"
import { runWithChildren, type Spawn, spawnChild } from "./children.js"
import { capturedPromise as run, type Captured } from "./cli-capture.js"
import { tempDir } from "./temp.js"
import { ledgerRows, ledgerSettled } from "./ledger.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const restartApp = join(root, "dist", "test", "cli-app-restart.js")
const memoryApp = join(root, "dist", "test", "cli-app.js")
const dir = tempDir(join(root, ".cli-restart-test-"))
const db = join(dir, "store.db")
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const env = (more: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? "", SHEM_RESTART_DB: db, ...more })
const count = (file: string, line: string) => existsSync(file) ? lines(readFileSync(file, "utf8")).filter((l) => l === line).length : 0
const starts = () => count(`${db}.starts`, "started")
const released = () => count(`${db}.released`, "released")
/** The ledger's rows for an id: its side effect, once per idempotency key. */
// (read only once the application has made it, on a read-only connection with no busy timeout, a read refused while
// the application commits looked at again: a read during its write failed "database is locked", ticket 110, and the
// 5 s busy timeout that answered it blocked the event loop; a read at its load can fail the load, ticket 323)
const marksNow = (id: string) => ledgerRows<{ key: string }>(`${db}.ledger`, "SELECT key FROM marks WHERE id = ?", id)?.map((r) => r.key)
const marks = (id: string) => ledgerSettled(`nap ${id}'s marks`, () => marksNow(id))

/** bin/shem.mjs in a process of its own, to its end. */
const shem = (args: ReadonlyArray<string>, more: Record<string, string> = {}) => new Promise<Captured>((done) => {
  const child = spawnChild(process.execPath, [bin, ...args], { cwd: root, env: env(more) })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  child.stdin!.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
const expect = (got: Captured, want: { code: number; out?: ReadonlyArray<string>; err?: RegExp }, what: string) => {
  assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
  if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
  if (want.err !== undefined) assert.match(got.err.join("\n"), want.err, `${what}: stderr`)
}
const waitFor = async (what: string, test: () => boolean, ms = 30_000) => {
  for (const until = Date.now() + ms; !test(); await sleep(25)) if (Date.now() > until) throw new Error(`${what}: not within ${ms} ms`)
}
const waitForAsync = async (what: string, test: () => Promise<boolean>, ms = 30_000) => {
  for (const until = Date.now() + ms; !(await test()); await sleep(25)) if (Date.now() > until) throw new Error(`${what}: not within ${ms} ms`)
}
interface Serving { readonly url: string; readonly err: () => string; readonly ended: Promise<number>; readonly kill: (s: NodeJS.Signals) => void }
/** `shem serve` (or `dev`) started with a ports file, once the file is there. */
const serving = async (spawn: Spawn, command: "serve" | "dev", args: ReadonlyArray<string>, ports: string): Promise<Serving> => {
  const child = spawn(process.execPath, [bin, command, "--port", "0", "--ports-file", ports, ...args], { cwd: root, env: env() })
  let err = ""
  child.stderr!.on("data", (b) => { err += b })
  child.stdout!.on("data", () => {})
  const ended = new Promise<number>((done) => child.on("close", (code, signal) => done(code ?? (signal === null ? -1 : 128))))
  let exited = false
  void ended.then(() => { exited = true })
  for (const until = Date.now() + 30_000; !existsSync(ports); await sleep(20))
    if (exited || Date.now() > until) throw new Error(`${command} did not start: ${err}`)
  const info = JSON.parse(readFileSync(ports, "utf8")) as { url: string }
  return { url: info.url, err: () => err, ended, kill: (s) => child.kill(s) }
}
/** A restart's answer: `{"restarted":true,"crash":...,"ms":...}` on stdout, exit 0. */
const restarted = (got: Captured, crash: boolean, what: string) => {
  expect(got, { code: 0, err: /^$/ }, what)
  assert.equal(got.out.length, 1, `${what}: one line on stdout`)
  const o = JSON.parse(got.out[0]!) as { restarted: boolean; crash: boolean; ms: number }
  assert.deepEqual([o.restarted, o.crash, typeof o.ms], [true, crash, "number"], `${what}: ${got.out[0]}`)
}

const main = async (spawn: Spawn) => {
  // ---------------------------------------------------------------- RESTART1 a crash with a call sleeping on a timer
  const ports = join(dir, "ports.json")
  const a = await serving(spawn, "serve", ["--app", restartApp], ports)
  const portsText = readFileSync(ports, "utf8"), portsTime = statSync(ports).mtimeMs
  const receipt = await shem(["submit", "nap", '{"id":"a"}', "run", "id=a", "millis:=1500", "--url", a.url])
  expect(receipt, { code: 0, err: /^$/ }, "submit")
  const before = starts()
  restarted(await shem(["restart", "--crash", "--url", a.url]), true, "restart --crash")
  assert.equal(starts(), before + 1, "a new application started")
  expect(await shem(["attach", receipt.out[0]!, "--url", a.url]), { code: 0, out: ['"marked a"'] }, "the receipt attaches to the call's end after the crash")
  const marked = await marks("a")
  assert.equal(marked.length, 1, `the side effect once per idempotency key: ${JSON.stringify(marked)}`)
  ok("RESTART1 serve on sqlite, a submitted call sleeping on a timer: restart --crash exits 0 printing {\"restarted\":true,\"crash\":true,\"ms\":...}; the receipt then attaches to the call's result, its side effect once per idempotency key")

  // ---------------------------------------------------------------- RESTART2 a call in flight is cut, its work done after
  // (its turn taken: the actor's turn committed, serving the call and asleep on its timer, seen through `shem inspect`,
  // not guessed from a fixed sleep, which a loaded machine outran: ticket 110)
  const turnTaken = (id: string, ms?: number) => waitForAsync(`the call's turn taken (nap ${id} serves run on its timer)`, async () => {
    const got = await shem(["inspect", "nap", JSON.stringify({ id }), "--json", "--url", a.url])
    if (got.code !== 0) return false
    const o = JSON.parse(got.out[0]!) as { serving: Array<{ method: string }>; timers: Array<unknown> }
    return o.serving.some((s) => s.method === "run") && o.timers.length > 0
  }, ms)
  // (the mutant: an actor whose call was never made, so its turn is never taken: the wait fails by its name)
  await assert.rejects(turnTaken("never", 1_000), /^Error: the call's turn taken \(nap never serves run on its timer\): not within 1000 ms$/,
    "RESTART2-MUTANT the wait for the turn passes without one")
  ok("RESTART2-MUTANT the wait for a call's turn fails by name when no turn is taken")
  // (the call held on its gate, `$SHEM_RESTART_DB.hold-b`, not on a timer's length: a 2500 ms nap ended before the
  // crash landed on a loaded machine, exit 0, ticket 300. The gate opens only once the crash has landed, judged by
  // state: the new application started and the call ended, cut)
  const held = `${db}.hold-b`
  writeFileSync(held, "")
  const inFlight = shem(["call", "nap", '{"id":"b"}', "run", "id=b", "millis:=0", "--url", a.url])
  await turnTaken("b")
  const startsBefore = starts()
  restarted(await shem(["restart", "--crash", "--url", a.url]), true, "restart --crash mid-call")
  assert.equal(starts(), startsBefore + 1, "the crash landed: a new application started")
  const cut = await inFlight
  assert.equal(cut.code, 3, `the call in flight: exit ${cut.code} (stderr ${JSON.stringify(cut.err)})`)
  assert.match(cut.err.join("\n"), /shem: to retry it as the same call: --idempotency-key \S+$/, "its key on stderr")
  assert.deepEqual(await marks("b"), [], "no work done while the gate is held")
  rmSync(held)
  await waitFor("the cut call's work done after the restart, its gate opened", () => marksNow("b")?.length === 1)
  ok("RESTART2 a shem call in flight during restart --crash exits 3 with its idempotency key on stderr; its work completes once after the restart, its gate opened")

  // ---------------------------------------------------------------- RESTART3 finalizers: graceful yes, crash no
  const r0 = released(), s0 = starts()
  restarted(await shem(["restart", "--url", a.url]), false, "restart")
  assert.deepEqual([released(), starts()], [r0 + 1, s0 + 1], "a graceful restart runs the finalizers, then starts again")
  restarted(await shem(["restart", "--crash", "--url", a.url]), true, "restart --crash")
  assert.deepEqual([released(), starts()], [r0 + 1, s0 + 2], "a crash runs no finalizer")
  ok("RESTART3 without --crash the application's finalizers run (its Layer's release noted); with --crash they do not")

  // ---------------------------------------------------------------- RESTART4 the port, URL and ports file stay; ready on return
  expect(await shem(["call", "nap", '{"id":"c"}', "run", "id=c", "millis:=0", "--url", a.url]), { code: 0, out: ['"marked c"'] }, "a call at the same URL right after")
  assert.equal(JSON.parse(readFileSync(ports, "utf8")).url, a.url)
  assert.deepEqual([readFileSync(ports, "utf8"), statSync(ports).mtimeMs], [portsText, portsTime], "the ports file is not rewritten")
  const dry = await shem(["restart", "--crash", "--dry-run", "--url", a.url])
  expect(dry, { code: 0, out: [JSON.stringify({ restarted: false, url: a.url, crash: true })] }, "--dry-run")
  ok("RESTART4 after restarts the port and URL are the same and the ports file is not rewritten; restart returns once the new application answers; --dry-run restarts nothing")

  // ---------------------------------------------------------------- RESTART5 a new application that does not start
  writeFileSync(`${db}.break`, "")
  expect(await shem(["restart", "--url", a.url]), { code: 3, out: [], err: /^shem: the application did not start again: the application did not start: the database is not there$/ }, "a restart whose application fails")
  // ---------------------------------------------------------------- RESTART12 no version serving: typed 503s
  // (decision 635: a 503 is only ever core's mapping's. With no version serving, the switcher answers each request an
  // Unavailable NotStarted, ran: false, naming what its path addresses as Http.handler reads a path: an actor, a
  // function, else Shem's own version switcher; and the restart route's own failure is one too)
  type Gone = { defect?: string; unavailable?: { kind?: string; name?: string; reason?: { _tag?: string; detail?: string }; ran?: boolean; via?: string } }
  const answered = async (path: string, init: RequestInit = { method: "POST", body: "{}" }) => {
    const r = await fetch(`${a.url}${path}`, init)
    const text = await r.text()
    let body: Gone = {}
    try { body = JSON.parse(text) as Gone } catch { /* below */ }
    return { status: r.status, retry: r.headers.get("retry-after"), type: r.headers.get("content-type") ?? "", text, u: body.unavailable }
  }
  for (const [path, kind, name] of [["/nap/x/run", "actor", "nap"], ["/fn/mark", "function", "mark"], ["/?calls", "shem", "version switcher (shem serve)"]] as const) {
    const got = await answered(path, path === "/?calls" ? { method: "GET" } : undefined)
    assert.equal(got.status, 503, `${path}: ${got.status} ${got.text.slice(0, 200)}`)
    assert.match(got.type, /^application\/json/, `${path}: JSON, not plain text`)
    assert.deepEqual([got.u?.kind, got.u?.name, got.u?.reason?._tag, got.u?.ran, got.u?.via], [kind, name, "NotStarted", false, undefined], `${path}: an Unavailable NotStarted, ran: false, naming what it addresses: ${got.text.slice(0, 300)}`)
    assert.match(got.u?.reason?.detail ?? "", /did not start again/, `${path}: its detail says why`)
    assert.equal(got.retry, null, `${path}: no Retry-After (endStatus gives it only Exhausted)`)
  }
  const again = await answered("/.shem/restart", { method: "POST", body: "{}", headers: { "content-type": "application/json" } })
  assert.deepEqual([again.status, again.u?.kind, again.u?.name, again.u?.reason?._tag, again.u?.ran], [503, "shem", "version switcher (shem serve)", "NotStarted", false], `the restart route's own failure: ${again.text.slice(0, 300)}`)
  ok("RESTART12 with no version serving, the switcher answers 503, an Unavailable NotStarted that did not run (ran false) naming the actor or function the path addresses, else Shem's version switcher; the restart route's failure the same")
  rmSync(`${db}.break`)
  restarted(await shem(["restart", "--url", a.url]), false, "restarted again")
  expect(await shem(["call", "nap", '{"id":"d"}', "run", "id=d", "millis:=0", "--url", a.url]), { code: 0, out: ['"marked d"'] }, "served again")
  ok("RESTART5 a new application that fails to start: restart exits 3, the server answers 503 until restarted again")

  // ---------------------------------------------------------------- RESTART6 one actor on sqlite; memory; bad words
  expect(await shem(["restart", "nap", '{"id":"a"}', "--url", a.url]), { code: 2, out: [], err: /^shem: one provider holds every actor here \(SQLite\): restart the whole application/ }, "one actor on sqlite")
  expect(await shem(["restart", "nap", "--url", a.url]), { code: 2, err: /^shem: restart takes <actor> <key> for one actor/ }, "one word")
  expect(await shem(["restart", "nap", "bob", "--url", a.url]), { code: 2, err: /^shem: the key "bob" is none of/ }, "a key that is not a key")
  a.kill("SIGTERM")
  assert.equal(await a.ended, 0, `serve stops: exit 0 (stderr ${a.err()})`)
  assert.match(a.err(), /shem: restarted after a crash in \d+\.\d s\n/, "serve says each restart on its stderr")
  const memPorts = join(dir, "memory.json")
  const m = await serving(spawn, "serve", ["--app", memoryApp], memPorts)
  expect(await shem(["restart", "--url", m.url]), { code: 2, out: [], err: /^shem: this application is on ShemProvider\.memory: it keeps nothing to restart over$/ }, "memory")
  m.kill("SIGTERM")
  assert.equal(await m.ended, 0)
  ok("RESTART6 the one-actor form on sqlite exits 2 naming the whole-application form; serve on memory exits 2; a key that is not a key, or one word, exits 2")

  // ---------------------------------------------------------------- RESTART7 no --url, a deployment's router, nothing listening
  expect(await run(["restart"], { env: {} }), { code: 2, out: [], err: /^shem: restart restarts the application behind a running shem serve or dev: give its --url \(or set \$SHEM_URL\)$/ }, "no --url")
  const handle = await Effect.runPromise(Http.handler().pipe(Effect.provide(ShemProvider.memory)))
  const router = createServer((req, res) => {
    const chunks: Array<Buffer> = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => {
      void handle(new Request(`http://localhost${req.url}`, { method: req.method, headers: { "content-type": "application/json" }, ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}) }))
        .then(async (r) => { res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(await r.text()) })
    })
  })
  await new Promise<void>((up) => router.listen(0, "127.0.0.1", up))
  const routerUrl = `http://127.0.0.1:${(router.address() as AddressInfo).port}`
  expect(await run(["restart", "--url", routerUrl], { env: {} }), { code: 2, out: [], err: new RegExp(`^shem: ${routerUrl.replace(/\./g, "\\.")} is not a shem serve or dev \\(deployments have no restart route\\)$`) }, "a deployment's router")
  await new Promise<void>((done) => router.close(() => done()))
  expect(await run(["restart", "--url", routerUrl], { env: {} }), { code: 3, out: [], err: /^shem: cannot reach / }, "nothing listening")
  ok("RESTART7 restart without --url exits 2; against a deployment's router (Http.handler) exits 2 with the not-a-shem-serve line; against nothing listening, 3")

  // ---------------------------------------------------------------- RESTART8 dev: the same route, the same port
  const watched = join(dir, "watched")
  mkdirSync(watched)
  const devPorts = join(dir, "dev.json")
  const d = await serving(spawn, "dev", ["--app", restartApp, "--watch", watched], devPorts)
  const devText = readFileSync(devPorts, "utf8")
  const devReceipt = await shem(["submit", "nap", '{"id":"e"}', "run", "id=e", "millis:=1000", "--url", d.url])
  expect(devReceipt, { code: 0 }, "submit to dev")
  restarted(await shem(["restart", "--crash", "--url", d.url]), true, "restart --crash under dev")
  expect(await shem(["attach", devReceipt.out[0]!, "--url", d.url]), { code: 0, out: ['"marked e"'] }, "the receipt under dev")
  assert.equal(readFileSync(devPorts, "utf8"), devText, "dev's ports file is not rewritten")
  d.kill("SIGINT")
  assert.equal(await d.ended, 0)
  ok("RESTART8 under shem dev, restart --crash keeps the port and ports file, and a submitted call's receipt attaches to its end")

  // ---------------------------------------------------------------- RESTART9 Golem: refusals and --dry-run (nothing run)
  assert.equal(golemAgentId("counter", "arg:null"), 'ShemCounter("arg:null")')
  assert.equal(golemAgentId("turn-once", 'arg:{"run":"x"}'), 'ShemTurnOnce("arg:{\\"run\\":\\"x\\"}")')
  assert.match(golemAgentId("counter", `arg:${JSON.stringify("x".repeat(600))}`), /^ShemCounter\("h:[0-9a-f]{64}"\)$/, "a key past Golem's limit is its hash")
  // (no golem on PATH: a command that ran it would fail, exit 1)
  const noGolem = { PATH: "/nonexistent" }
  expect(await run(["restart", "counter", "null", "-E", "prod"], { env: noGolem }), { code: 2, out: [], err: /^shem: this restarts counter arg:null \(agent ShemCounter\("arg:null"\)\) in Golem environment -E prod, not a local one: add --yes/ }, "a non-local environment without --yes")
  expect(await run(["restart", "counter", "null", "-C", "--crash"], { env: noGolem }), { code: 2, err: /add --yes/ }, "-C without --yes")
  expect(await run(["restart", "counter", "null", "-E", "prod", "--dry-run"], { env: noGolem }),
    { code: 0, out: [JSON.stringify({ restarted: false, actor: "counter", key: "arg:null", crash: false, run: [`golem agent interrupt -E prod 'ShemCounter("arg:null")'`, `golem agent resume -E prod 'ShemCounter("arg:null")'`] })] }, "--dry-run")
  expect(await run(["restart", "counter", "null", "-L", "--crash", "--dry-run"], { env: noGolem }),
    { code: 0, out: [JSON.stringify({ restarted: false, actor: "counter", key: "arg:null", crash: true, run: [`golem agent simulate-crash -L 'ShemCounter("arg:null")'`] })] }, "--dry-run --crash")
  expect(await run(["restart", "-L"], { env: {} }), { code: 2, err: /^shem: on a Golem environment restart restarts one actor/ }, "-L without an actor")
  expect(await run(["restart", "counter", "null", "-L", "--url", "http://127.0.0.1:1"], { env: {} }), { code: 2, err: /give one of them/ }, "-L with --url")
  expect(await run(["restart", "counter", "null", "-L", "-C"], { env: {} }), { code: 2, err: /give one$/ }, "two environments")
  ok("RESTART9 Golem: the actor's agent id is shem-golem's; a non-local environment without --yes exits 2 and runs nothing; --dry-run prints the golem commands (interrupt and resume, or simulate-crash) and runs nothing")

  // ---------------------------------------------------------------- RESTART11 one actor behind serve on golem-local
  // (a stand-in shem-golem beside the module: its launcher's restartActor records each agent asked, cuts a turn of
  // "busy" alone, answers null for a simulated crash (Golem records none, decision 708), and fails for "broken"; the
  // real one, on a Golem server, is shem-golem's CLI-GLS3)
  const beside = join(dir, "golem-local")
  mkdirSync(join(beside, "node_modules", "shem-golem"), { recursive: true })
  writeFileSync(join(beside, "app.mjs"), `export { default } from ${JSON.stringify(join(root, "dist", "test", "cli-app-without-provider.js"))}\n`)
  writeFileSync(join(beside, "node_modules", "shem-golem", "package.json"), JSON.stringify({ name: "shem-golem", type: "module", exports: { "./local": "./local.mjs" } }))
  const asked = join(beside, "asked")
  writeFileSync(join(beside, "node_modules", "shem-golem", "local.mjs"), `import { appendFileSync } from "node:fs"
export const launcher = { start: async () => ({ store: null, stop: async () => {},
  handle: async () => new Response("{}", { headers: { "content-type": "application/json" } }),
  restartActor: async ({ agent, crash }) => {
    appendFileSync(${JSON.stringify(asked)}, JSON.stringify({ agent, crash }) + "\\n")
    if (agent.includes("broken")) throw new Error("golem agent interrupt " + agent + " failed: refused")
    return crash ? { cut: null } : agent.includes("busy") ? { cut: true } : { cut: false }
  } }) }
`)
  const golemPorts = join(dir, "golem-ports.json")
  const g = await serving(spawn, "serve", ["--app", join(beside, "app.mjs"), "--provider", "golem-local"], golemPorts)
  const idle = await shem(["restart", "counter", '"idle"', "--url", g.url])
  expect(idle, { code: 0 }, "one actor, idle")
  assert.deepEqual({ ...JSON.parse(idle.out[0]!), ms: 0 }, { restarted: true, crash: false, actor: "counter", key: 'arg:"idle"', cut: false, ms: 0 })
  const busy = await shem(["restart", "counter", '"busy"', "--url", g.url])
  expect(busy, { code: 0 }, "one actor, mid-turn")
  assert.deepEqual({ ...JSON.parse(busy.out[0]!), ms: 0 }, { restarted: true, crash: false, actor: "counter", key: 'arg:"busy"', cut: true, ms: 0 })
  const crashed = await shem(["restart", "counter", '"busy"', "--crash", "--url", g.url])
  expect(crashed, { code: 0 }, "one actor, --crash")
  assert.deepEqual({ ...JSON.parse(crashed.out[0]!), ms: 0 }, { restarted: true, crash: true, actor: "counter", key: 'arg:"busy"', cut: null, ms: 0 })
  assert.deepEqual(lines(readFileSync(asked, "utf8")).map((l) => JSON.parse(l)), [{ agent: golemAgentId("counter", 'arg:"idle"'), crash: false }, { agent: golemAgentId("counter", 'arg:"busy"'), crash: false }, { agent: golemAgentId("counter", 'arg:"busy"'), crash: true }], "each actor's agent, as shem-golem names it")
  await waitFor("serve's lines", () => /restarted ShemCounter\(.*busy.*\) \(a simulated crash\) in [0-9.]+ s: Golem keeps no record of a simulated crash, so whether it cut an invocation cannot be told\n/.test(g.err()))
  assert.match(g.err(), /restarted ShemCounter\(.*idle.*\) in [0-9.]+ s: Golem's oplog records no interruption, so it cut nothing\n/)
  assert.match(g.err(), /restarted ShemCounter\(.*busy.*\) in [0-9.]+ s\n/)
  expect(await shem(["restart", "counter", '"broken"', "--url", g.url]), { code: 3, out: [], err: /^shem: the application did not restart ShemCounter\(.*broken.*\) \(golem agent interrupt ShemCounter\(.*broken.*\) failed: refused\)$/ }, "Golem refusing")
  g.kill("SIGTERM")
  await g.ended
  ok("RESTART11 one actor behind serve on golem-local: its agent (shem-golem's id) restarted by the launcher, interrupted or (--crash) a simulated crash, \"cut\" whether a turn was cut (null with --crash), serve saying each; a Golem refusal exits 3 naming it")

  // ---------------------------------------------------------------- RESTART10 help
  const help = await run(["restart", "--help"])
  assert.equal(help.code, 0)
  for (const flag of ["--crash", "--local", "--cloud", "--environment", "--yes", "--dry-run", "--url"]) assert.ok(help.out.some((l) => l.includes(flag)), `restart --help names ${flag}`)
  assert.ok((await run(["--help"])).out.some((l) => /^\s+restart\s/.test(l)), "shem --help lists restart")
  ok("RESTART10 restart --help prints its flags; shem --help lists restart")
}
runWithChildren(main)
