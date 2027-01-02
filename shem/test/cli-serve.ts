// `shem serve` (ticket 56): the application on a port until stopped, reached by every other command with --url. Two
// serves in turn over one SQLite store (test/cli-app-serve.ts): keys, receipts and timers outlive commands and a
// restart; a stop (SIGTERM, SIGINT) exits 0, cuts a call in flight (its client exits 3 with its key) and leaves its
// pending work to the next serve. Also the ports file, --json, the loopback default and its Host check, --host
// 0.0.0.0's warning, and the mistakes (exit 2) and failures to serve (exit 3). Processes of their own (bin/shem.mjs),
// for the signals; the refusals in this process (Cli.run).
import assert from "node:assert/strict"
import { type ChildProcess, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, request } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import * as Cli from "../src/shem/Cli.js"
import application from "./cli-app.js"
import { runWithChildren, type Spawn, spawnChild } from "./children.js"
import { capturedPromise as run, type Captured, shownText } from "./cli-capture.js"
import { tempDir } from "./temp.js"
import { probe as hopProbe, wrongIn as hopWrong } from "./hop-probe.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const serveApp = join(root, "dist", "test", "cli-app-serve.js")
const memoryApp = join(root, "dist", "test", "cli-app.js")
const dir = tempDir(join(root, ".cli-serve-test-"))
const db = join(dir, "store.db")
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const env = (more: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? "", SHEM_SERVE_DB: db, ...more })

/** bin/shem.mjs in a process of its own, to its end. */
const shem = (args: ReadonlyArray<string>, more: Record<string, string> = {}, cwd = root) => new Promise<Captured>((done) => {
  const child = spawnChild(process.execPath, [bin, ...args], { cwd, env: env(more) })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  child.stdin!.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
const sh = (command: string, more: Record<string, string> = {}) => new Promise<Captured>((done) => {
  const child = spawnChild("sh", ["-c", command], { cwd: root, env: env(more) })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
const expect = (got: Captured, want: { code: number; out?: ReadonlyArray<string>; err?: RegExp }, what: string) => {
  assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
  if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
  if (want.err !== undefined) assert.match(got.err.join("\n"), want.err, `${what}: stderr`)
}

interface Serving { readonly child: ChildProcess; readonly info: Record<string, unknown>; readonly url: string; readonly out: () => string; readonly err: () => string; readonly ended: Promise<number> }
/** `shem serve` started with a ports file, once the file is there (a request would be answered); `spawn` (test/children.ts) stops it
 *  when the file's scope closes, however the file ends. */
const serving = async (spawn: Spawn, args: ReadonlyArray<string>, ports: string, more: Record<string, string> = {}, cwd = root): Promise<Serving> => {
  const child = spawn(process.execPath, [bin, "serve", "--port", "0", "--ports-file", ports, ...args], { cwd, env: env(more) })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  const ended = new Promise<number>((done) => child.on("close", (code, signal) => done(code ?? (signal === null ? -1 : 128))))
  let exited = false
  void ended.then(() => { exited = true })
  for (const until = Date.now() + 30_000; !existsSync(ports); await sleep(20))
    if (exited || Date.now() > until) throw new Error(`serve did not start: ${err}`)
  // (what it wrote before the file, through pipes that may deliver it after)
  await waitFor("the start line", () => /\(Ctrl-C stops\)(\n|","kind":"step"\}\n)/.test(err) && (!args.includes("--json") || out.endsWith("\n")))
  const info = JSON.parse(readFileSync(ports, "utf8")) as Record<string, unknown>
  const runArgs = ["serve", "--port", "0", "--ports-file", ports, ...args]
  return { child, info, url: info.url as string, out: () => out, err: () => shownText(runArgs, out, err), ended }
}
/** A raw request with the given Host header: its status and body. */
const withHost = (url: string, path: string, host: string, body: string) => new Promise<{ status: number; body: string }>((done, fail) => {
  const u = new URL(url)
  const req = request({ host: u.hostname, port: u.port, path, method: "POST", headers: { host, "content-type": "application/json" } }, (res) => {
    let text = ""
    res.on("data", (b) => { text += b })
    res.on("end", () => done({ status: res.statusCode ?? 0, body: text }))
  })
  req.on("error", fail)
  req.end(body)
})
const waitFor = async (what: string, test: () => boolean, ms = 15_000) => {
  for (const until = Date.now() + ms; !test(); await sleep(25)) if (Date.now() > until) throw new Error(`${what}: not within ${ms} ms`)
}
const reminders = () => existsSync(`${db}.reminders`) ? lines(readFileSync(`${db}.reminders`, "utf8")) : []

const main = async (spawn: Spawn) => {
  // ---------------------------------------------------------------- SERVE1 started: the ports file, --json, the start line
  const ports = join(dir, "ports.json")
  const a = await serving(spawn, ["--app", serveApp, "--json"], ports, { SHEM_SERVE_SLOW: "1" })
  assert.deepEqual(Object.keys(a.info), ["url", "port", "host", "provider", "store", "app", "pid"], "the ports file's fields")
  assert.match(a.url, /^http:\/\/127\.0\.0\.1:\d+$/, "its URL")
  assert.equal(a.info.port, Number(new URL(a.url).port))
  assert.deepEqual([a.info.host, a.info.provider, a.info.store, a.info.app, a.info.pid], ["127.0.0.1", "persistent", null, serveApp, a.child.pid], "host, provider, store, app, pid")
  assert.deepEqual(lines(a.out()), [readFileSync(ports, "utf8").trim()], "--json: the same object, one line on stdout")
  assert.match(a.err(), new RegExp(`^shem: serving \\./dist/test/cli-app-serve\\.js at ${a.url.replace(/\./g, "\\.")} on persistent \\(Ctrl-C stops\\)\n$`), "one start line on stderr, naming the provider")
  ok("SERVE1 serve --port 0 --ports-file writes {url, port, host, provider, store, app, pid} once listening; --json prints it as one line on stdout; one start line on stderr names the module's provider")

  // ---------------------------------------------------------------- SERVE2 keys and receipts across commands
  const made = await shem(["create", "counter", "start:=5", "--url", a.url])
  expect(made, { code: 0, err: /^$/ }, "create")
  const key = (JSON.parse(made.out[0]!) as { key: string }).key
  assert.match(key, /^create:/)
  expect(await shem(["call", "counter", key, "next", "--url", a.url]), { code: 0, out: ["6"], err: /^$/ }, "the created key, called by a later command")
  expect(await sh(`node ${JSON.stringify(bin)} submit counter '{"start":0}' next --url ${a.url} | node ${JSON.stringify(bin)} attach @- --url ${a.url}`), { code: 0, out: ["1"], err: /^$/ }, "submit | attach")
  const submitted = await shem(["submit", "counter", '{"start":10}', "next", "--url", a.url])
  expect(submitted, { code: 0, err: /^$/ }, "submit")
  expect(await shem(["attach", submitted.out[0]!, "--url", a.url]), { code: 0, out: ["11"] }, "a receipt printed by one command attaches in another")
  ok("SERVE2 a key create printed is called by a later command; submit | attach; a receipt one command printed attaches in another")

  // ---------------------------------------------------------------- SERVE3 a timer fires while serve runs
  const soon = new Date(Date.now() + 1000).toISOString()
  const timed = await shem(["trigger", "fn/remind", "note=soon", "--at", soon, "--url", a.url])
  expect(timed, { code: 0, err: /^$/ }, "trigger --at")
  assert.match(timed.out.join("\n"), /^\{"function":"remind","timer":"t-[^"]+"\}$/, "trigger --at prints its timer's reference")
  await waitFor("the trigger --at one second ahead ran", () => reminders().includes("soon"))
  ok("SERVE3 trigger fn/<name> --at a second ahead exits 0, and the function runs while serve runs")

  // ---------------------------------------------------------------- SERVE4 the Host check, bound to loopback
  const port = new URL(a.url).port
  const refused = await withHost(a.url, "/counter/arg%3A%7B%22start%22%3A0%7D/next", `evil.example:${port}`, "null")
  assert.equal(refused.status, 403, "a Host that is no loopback name is refused")
  assert.match((JSON.parse(refused.body) as { error: string }).error, /answers only requests addressed to localhost, 127\.0\.0\.1 or \[::1\]/)
  let n = 100
  for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`])
    assert.deepEqual(await withHost(a.url, "/counter/arg%3A%7B%22start%22%3A100%7D/next", host, "null"), { status: 200, body: String(++n) }, `Host ${host} is served`)
  ok("SERVE4 bound to loopback, a request whose Host is evil.example is refused (403); localhost, 127.0.0.1 and [::1] are served")
  // (ticket 509: hop-by-hop headers dropped both ways, `hop-by-hop.ts`)
  const hops = hopWrong(await hopProbe(a.url, ["/counter?methods", "/counter?methods", "/counter?methods"]))
  assert.deepEqual(hops, [], hops.join("\n"))
  ok("SERVE-HB1 serve answers a connection: close read with connection: close and no other hop's header: three at once, twice, each 200, no socket reused")

  // ---------------------------------------------------------------- SERVE5 a stop: exit 0, a call in flight cut, pending work kept
  const later = Date.now() + 4000
  expect(await shem(["trigger", "fn/remind", "note=later", "--at", new Date(later).toISOString(), "--url", a.url]), { code: 0 }, "a trigger due after the stop")
  const receipt = await shem(["submit", "job", '{"id":"j1"}', "run", "id=j1", "--url", a.url])
  expect(receipt, { code: 0 }, "a job submitted, its work in flight")
  const inFlight = shem(["call", "job", '{"id":"j2"}', "run", "id=j2", "--url", a.url])
  const working = () => existsSync(`${db}.work`) ? lines(readFileSync(`${db}.work`, "utf8")) : []
  await waitFor("both jobs' work in flight", () => working().includes("j1") && working().includes("j2"))
  a.child.kill("SIGTERM")
  assert.equal(await a.ended, 0, `SIGTERM: exit 0 (stderr ${a.err()})`)
  const cut = await inFlight
  assert.equal(cut.code, 3, `the call in flight: exit 3 (stderr ${JSON.stringify(cut.err)})`)
  assert.match(cut.err.join("\n"), /^shem: the connection to http:\/\/127\.0\.0\.1:\d+ was lost: [^\n]+\nshem: to retry it as the same call: --idempotency-key \S+$/, "its key on stderr")
  assert.ok(!existsSync(ports), "the ports file is removed")
  assert.ok(existsSync(db), "the store is left")
  assert.equal(lines(a.out()).length, 1, "nothing more on stdout for the server's life")
  // (the control, judged only if the stop came before its time: a loaded machine can take past it to stop)
  const stoppedBefore = Date.now() < later
  if (stoppedBefore) assert.ok(!reminders().includes("later"), "the control: the trigger was not due before the stop")
  await sleep(Math.max(0, later - Date.now() + 200))
  if (stoppedBefore) assert.ok(!reminders().includes("later"), "nothing ran it while no serve ran")

  // a second serve over the store ($SHEM_URL and $SHEM_TARGET set are not --url and --target: serve leaves them alone)
  const b = await serving(spawn, ["--app", serveApp], ports, { SHEM_URL: "http://127.0.0.1:1", SHEM_TARGET: "elsewhere" })
  await waitFor("the trigger whose time passed while no serve ran fires at the next start", () => reminders().includes("later"))
  expect(await shem(["call", "counter", key, "next", "--url", b.url]), { code: 0, out: ["7"] }, "the key after a restart")
  expect(await shem(["attach", receipt.out[0]!, "--url", b.url]), { code: 0, out: ['"worked j1"'] }, "the receipt of the call in flight attaches to its end")
  b.child.kill("SIGINT")
  assert.equal(await b.ended, 0, `SIGINT: exit 0 (stderr ${b.err()})`)
  assert.ok(!existsSync(ports) && existsSync(db), "the ports file removed, the store left")
  assert.deepEqual(lines(b.out()), [], "without --json, nothing on stdout")
  ok("SERVE5 SIGTERM and SIGINT exit 0, remove the ports file and leave the store; a call in flight exits 3 with its key; the next serve answers the key (7), fires a trigger whose time passed, and a receipt attaches to its end")

  // ---------------------------------------------------------------- SERVE6 --host 0.0.0.0; a module on memory
  const c = await serving(spawn, ["--app", memoryApp, "--host", "0.0.0.0"], ports)
  assert.deepEqual([c.info.host, c.info.provider, c.url.startsWith("http://127.0.0.1:")], ["0.0.0.0", "memory", true], "bound to every address, reached at 127.0.0.1")
  assert.match(c.err(), /^shem: serving \.\/dist\/test\/cli-app\.js at http:\/\/127\.0\.0\.1:\d+ on memory \(Ctrl-C stops\)\nshem: note: this application is on ShemProvider\.memory: nothing it keeps outlives the server\nshem: warning: serve verifies no request: anyone who can reach 0\.0\.0\.0 port \d+ can call every actor and function\n$/, "the memory note and the warning")
  assert.equal((await withHost(c.url, "/fn/double", `evil.example:${new URL(c.url).port}`, "2")).body, "4", "no Host check beyond loopback")
  c.child.kill("SIGHUP")
  assert.equal(await c.ended, 0, `SIGHUP: exit 0 (stderr ${c.err()})`)
  assert.ok(!existsSync(ports), "SIGHUP: the ports file is removed")
  ok("SERVE6 --host 0.0.0.0 warns that serve verifies no request (no Host check there); a module on memory is served on it, with the memory note; SIGHUP (a closed terminal) stops it as SIGTERM does: exit 0, the ports file removed")

  // ---------------------------------------------------------------- SERVE7 mistakes (exit 2) and failures to serve (exit 3)
  const usage = (got: Captured, err: RegExp, what: string) => expect(got, { code: 2, out: [], err }, what)
  const inProcess = (args: ReadonlyArray<string>, e: Record<string, string> = {}) => run(["serve", ...args], { app: application, env: e })
  usage(await inProcess(["--url", "http://127.0.0.1:1"]), /^shem: serve runs the application, it calls none: leave out --url/, "--url")
  usage(await inProcess(["--target", "local"]), /^shem: serve runs the application, it calls none: leave out --target/, "--target")
  usage(await inProcess(["-H", "X-A: b"]), /^shem: serve runs the application, it calls none: leave out --header/, "-H")
  usage(await inProcess(["--store", "x.db"]), /^shem: --store chooses the provider of a module that leaves it out, and this module's Layer includes its provider/, "--store with a module that has its provider")
  usage(await inProcess(["--memory"]), /^shem: --memory chooses the provider of a module that leaves it out/, "--memory with a module that has its provider")
  usage(await inProcess(["--store", "x.db", "--memory"]), /^shem: --store and --memory are two stores: give one$/, "--store with --memory")
  usage(await inProcess(["--port", "70000"]), /^shem: --port 70000 is not a port \(0 to 65535/, "a port out of range")
  usage(await inProcess(["--provider", "sqlite"]), /^shem: this module's Layer includes its provider; leave it out, Cli.app\(definitions, implementations\), to choose one$/, "--provider with a module that has its provider")
  for (const flag of [["--nope"], ["--inspect"], ["--idempotency-key", "k"], ["--at", "2030-01-01T00:00:00Z"]])
    usage(await inProcess(flag), /^shem: [^\n]+\nshem: see 'shem serve --help'$/, `${flag[0]} is not serve's`)
  usage(await run(["serve"], { env: {} }), /^shem: no application module: give --app <module>, set \$SHEM_APP, or add "shem": \{"app": "\.\/dist\/app\.js"\} to package\.json$/, "no module")
  const taken = createServer()
  await new Promise<void>((up) => taken.listen(0, "127.0.0.1", up))
  const takenPort = (taken.address() as AddressInfo).port
  expect(await inProcess(["--port", String(takenPort)]), { code: 3, out: [], err: new RegExp(`^shem: cannot listen on 127\\.0\\.0\\.1:${takenPort}: the port is in use$`) }, "a port in use")
  taken.close()
  expect(await run(["serve", "--port", "0", "--app", join(root, "dist", "test", "cli-app-broken.js")]), { code: 3, out: [], err: /^shem: the application did not start: the database is not there$/ }, "a Layer that fails")
  ok("SERVE7 --url, -H, a store flag with a module that has its provider, --store with --memory, a bad port, --provider with it, an unknown flag (--inspect) and no module exit 2; a port in use or a Layer that fails exits 3 with one shem: line")

  // ---------------------------------------------------------------- SERVE8 help
  const help = await run(["serve", "--help"])
  assert.equal(help.code, 0)
  assert.deepEqual(help.err, [])
  for (const flag of ["--port", "--host", "--store", "--memory", "--ports-file", "--json", "--app"]) assert.ok(help.out.some((l) => l.includes(flag)), `serve --help names ${flag}`)
  assert.ok((await run(["--help"])).out.some((l) => /^\s+serve\s/.test(l)), "shem --help lists serve")
  ok("SERVE8 serve --help prints its flags on stdout (exit 0); shem --help lists serve")

  // ---------------------------------------------------------------- SERVE9 a module without its provider (ticket 57)
  const free = join(root, "dist", "test", "cli-app-without-provider.js")
  const project = join(dir, "project")
  mkdirSync(join(project, "sub"), { recursive: true })
  writeFileSync(join(project, "app.mjs"), `export { default } from ${JSON.stringify(free)}\n`)
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "p", shem: { app: "./app.mjs" } }))
  const store = join(project, ".shem", "store.db")
  const projectPorts = join(project, "ports.json")
  // (ticket 56's criterion 1: the default store beside the package.json naming the app, provider "sqlite")
  const d = await serving(spawn, [], projectPorts, {}, join(project, "sub"))
  assert.deepEqual([d.info.provider, d.info.store], ["sqlite", store], "provider sqlite, the store's absolute path")
  assert.ok(existsSync(store), ".shem/store.db made beside the package.json naming the app")
  assert.match(d.err(), new RegExp(`^shem: serving .*app\\.mjs at ${d.url.replace(/\./g, "\\.")} on sqlite ${store.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(Ctrl-C stops\\)\n$`), "the start line names the store")
  const made9 = await shem(["create", "counter", "start:=1", "--url", d.url])
  const key9 = (JSON.parse(made9.out[0]!) as { key: string }).key
  // (criterion 10: one process per store; a second serve exits 3, an in-process command exits 2, each naming the URL and pid)
  const pid = d.child.pid
  expect(await shem(["serve", "--port", "0"], {}, project), { code: 3, out: [], err: new RegExp(`^shem: \\.shem/store\\.db is served at ${d.url.replace(/\./g, "\\.")} \\(pid ${pid}\\); stop that server first, or reach it with --url ${d.url.replace(/\./g, "\\.")}\n?$`) }, "a second serve over the store")
  expect(await shem(["call", "counter", key9, "next", "--provider", "sqlite"], {}, project), { code: 2, out: [], err: new RegExp(`^shem: \\.shem/store\\.db is served at ${d.url.replace(/\./g, "\\.")} \\(pid ${pid}\\); add --url ${d.url.replace(/\./g, "\\.")}$`) }, "an in-process command over it")
  expect(await shem(["call", "counter", key9, "next", "--url", d.url]), { code: 0, out: ["2"] }, "the URL it names answers")
  d.child.kill("SIGTERM")
  assert.equal(await d.ended, 0)
  assert.ok(!existsSync(`${store}.serve.json`), "the hold is let go on a stop")
  expect(await shem(["call", "counter", key9, "next", "--provider", "sqlite"], {}, project), { code: 0, out: ["3"], err: /^$/ }, "once stopped, the store opens in process, its key kept")
  // (a serve killed: its version, which holds the store in its name, ends with it and lets the store go)
  const k = await serving(spawn, [], projectPorts, {}, project)
  const holder = (JSON.parse(readFileSync(`${store}.serve.json`, "utf8")) as { pid: number; url: string; holder: number })
  assert.deepEqual([holder.pid, holder.url], [k.child.pid, k.url], "held in the serve's name, its URL and pid")
  assert.notEqual(holder.holder, k.child.pid, "by its version, the process with the store open")
  k.child.kill("SIGKILL")
  await k.ended
  rmSync(projectPorts, { force: true }) // (its ports file, which the next serving would read before it is rewritten)
  // (a hold whose holder is gone (killed, the file left) is taken over)
  const dead = spawnSync(process.execPath, ["-e", ""]).pid
  writeFileSync(`${store}.serve.json`, `${JSON.stringify({ pid: dead, url: "http://127.0.0.1:1", holder: dead })}\n`)
  expect(await shem(["call", "counter", key9, "next", "--provider", "sqlite"], {}, project), { code: 0, out: ["4"], err: /^$/ }, "a dead holder's hold: the store opens in process")
  const t = await serving(spawn, [], projectPorts, {}, project)
  expect(await shem(["call", "counter", key9, "next", "--url", t.url]), { code: 0, out: ["5"] }, "taken over by the next serve")
  t.child.kill("SIGTERM")
  assert.equal(await t.ended, 0)
  // (criterion 9: --memory, the note, no store; --store <file>; --provider)
  const m = await serving(spawn, ["--memory"], projectPorts, {}, project)
  assert.deepEqual([m.info.provider, m.info.store], ["memory", null], "--memory: provider memory, store null")
  assert.match(m.err(), /on memory \(Ctrl-C stops\)\nshem: note: this application is on ShemProvider\.memory: nothing it keeps outlives the server\n$/, "--memory: the note")
  m.child.kill("SIGTERM")
  assert.equal(await m.ended, 0)
  const own = join(project, "own.db")
  const o = await serving(spawn, ["--store", "own.db"], projectPorts, {}, project)
  assert.deepEqual([o.info.provider, o.info.store, existsSync(own)], ["sqlite", own, true], "--store <file>")
  o.child.kill("SIGTERM")
  assert.equal(await o.ended, 0)
  const pm = await serving(spawn, ["--provider", "memory"], projectPorts, {}, project)
  assert.equal(pm.info.provider, "memory", "--provider memory")
  pm.child.kill("SIGTERM")
  assert.equal(await pm.ended, 0)
  const freeApp = (await import(free)).default as Cli.App
  expect(await run(["serve", "--store", "x.db", "--provider", "memory"], { app: freeApp }), { code: 2, out: [], err: /^shem: --store and --provider both choose the provider: give one/ }, "--store with --provider")
  expect(await run(["serve", "--provider", "cluster"], { app: freeApp }), { code: 2, out: [], err: /^shem: --provider cluster: Cluster is not offered in process/ }, "--provider cluster")
  ok("SERVE9 a module without its provider: served on .shem/store.db beside the package.json naming it (provider sqlite, the store's path), or --store, --memory (the note, no store) or --provider; one process per store (a second serve exits 3, an in-process command exits 2, each naming the URL and pid; a killed holder taken over)")
}
runWithChildren(main)
