// `shem dev` (ticket 58): `serve` that reloads the application when its sources change, over the same store. Real
// reloads: each test writes an application module (or its source, built by a small build script) into a package
// folder of its own, runs bin/shem.mjs dev on it, rewrites the file while dev serves, and watches the next call answer
// with the new code: an actor's state kept on SQLite, started empty on memory; a build or load that fails keeps the
// previous code answering; a Layer that fails leaves 503 until the next good change; a call in flight is cut (exit 3,
// its key) and a submitted call's receipt attaches to its end under the new code; changes batched into one build.
// Every process started is stopped on every exit path, and none is left running at the end (checked).
import assert from "node:assert/strict"
import { type ChildProcess, execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { runWithChildren, type Spawn, spawnChild } from "./children.js"
import { capturedPromise as run, type Captured, shownText } from "./cli-capture.js"
import { tempDir } from "./temp.js"
import { probe as hopProbe, wrongIn as hopWrong } from "./hop-probe.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const dir = tempDir(join(root, ".cli-dev-test-"))
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const waitFor = async (what: string, test: () => boolean, ms = 30_000) => {
  for (const until = Date.now() + ms; !test(); await sleep(25)) if (Date.now() > until) throw new Error(`${what}: not within ${ms} ms`)
}

// ---------------------------------------------------------------- every process started, stopped on every exit path
// (test/children.ts: each dev a resource of the file's scope; the serves a dev starts end with it, over its IPC channel,
// even when it is killed; `ours` checks that none is left)
/** The processes whose command line names this test's folder (dev, and the serves it started). */
const ours = () => execFileSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" }).split("\n").filter((l) => l.includes(dir) && !l.includes(" ps "))

// ---------------------------------------------------------------- the application, written as the test goes
const shem = pathToFileURL(join(root, "dist", "src", "shem", "index.js")).href
const cli = pathToFileURL(join(root, "dist", "src", "shem", "Cli.js")).href
interface Version { readonly add?: number; readonly work?: "never" | string; readonly provider?: "sqlite" | "memory" | "none"; readonly broken?: boolean; readonly extra?: string }
/** A module: a counter whose `next` adds `add`; a job whose method waits on fn/work (which never answers, or answers
 *  `<work> <id>`), each run noted in `<db>.work`; on SQLite at `db`, or memory, or none (the command chooses it,
 *  ticket 57); a Layer that fails, if `broken`. */
const moduleOf = (db: string, v: Version = {}) => `// ${v.extra ?? ""}
import { appendFileSync } from "node:fs"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Call, Fn, Method, ShemProvider } from ${JSON.stringify(shem)}
import * as Cli from ${JSON.stringify(cli)}
const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { next: ({ state, succeed }) => ({ state: state + ${v.add ?? 1}, do: [succeed(state + ${v.add ?? 1})] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
const Work = Fn.define("work", { argument: { id: Schema.String }, result: Schema.String })
const work = Fn.implement(Work)(({ id }) => Effect.andThen(Effect.sync(() => appendFileSync(${JSON.stringify(`${db}.work`)}, id + "\\n")),
  ${v.work === undefined || v.work === "never" ? "Effect.never" : `Effect.succeed(${JSON.stringify(v.work)} + " " + id)`}))
const Job = Actor.define("job", { make: { id: Schema.String }, methods: { run: { argument: { id: Schema.String }, result: Schema.String } } })
const job = Actor.implement(Job)({
  methods: {
    run: Method.implement(Job.methods.run)({
      calls: { work: Call.one(Work) },
      on: {
        start: ({ argument, request }) => [request.work({ id: argument.id })],
        response: { work: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] }
      }
    })
  }
})
const provider = ${v.provider === "none" ? "Layer.empty" : v.provider === "memory" ? "ShemProvider.memory" : `ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(${JSON.stringify(db)})))`}
${v.broken === true ? `const broken = Layer.effectDiscard(Effect.fail(new Error("the database is not there")))` : "const broken = Layer.empty"}
export default Cli.app([Counter, Work, Job],
  Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(job).pipe(Layer.provideMerge(work))).pipe(Layer.provideMerge(provider), Layer.provideMerge(broken)))
`
/** A package folder: its package.json (`"shem": {"app", "build"?}`), the store outside it (writes to it reload nothing). */
const packageOf = (name: string, shemField: Record<string, string>) => {
  const pkg = join(dir, name)
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ type: "module", shem: shemField }))
  return { pkg, db: join(dir, `${name}.db`) }
}
/** The build script: notes each run in `<dir>/<name>.builds` ("start", then "end"), takes `$BUILD_MS`, fails if the
 *  source says BUILD_FAILS, else copies src/app.js to out/app.js. */
const buildScript = (log: string) => `import { appendFileSync, copyFileSync, mkdirSync, readFileSync } from "node:fs"
appendFileSync(${JSON.stringify(log)}, "start\\n")
await new Promise((go) => setTimeout(go, Number(process.env.BUILD_MS ?? "0")))
if (readFileSync("src/app.js", "utf8").includes("BUILD_FAILS")) { console.log("src/app.js(1,1): error TS2322: it does not build"); process.exit(1) }
mkdirSync("out", { recursive: true })
copyFileSync("src/app.js", "out/app.js")
appendFileSync(${JSON.stringify(log)}, "end\\n")
`

// ---------------------------------------------------------------- dev, in a process of its own
interface Dev { readonly child: ChildProcess; readonly url: string; readonly out: () => ReadonlyArray<string>; readonly err: () => string; readonly ended: Promise<number> }
const devIn = async (spawn: Spawn, cwd: string, args: ReadonlyArray<string>, env: Record<string, string> = {}, ports = join(dir, "ports.json")): Promise<Dev> => {
  const child = (spawn(process.execPath, [bin, "dev", "--port", "0", "--ports-file", ports, "--json", ...args], { cwd, env: { PATH: process.env.PATH ?? "", ...env } }))
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  const ended = new Promise<number>((done) => child.on("close", (code, signal) => done(code ?? (signal === null ? -1 : 128))))
  let exited = false
  void ended.then(() => { exited = true })
  // (the URL from this dev's start object, then its ports file, written last: a file already there can be a previous
  // dev's, left by a SIGKILL (DEV8), naming a port no one listens on)
  for (const until = Date.now() + 60_000; !out.includes("\n"); await sleep(25))
    if (exited || Date.now() > until) throw new Error(`dev did not start: ${err}`)
  const url = (JSON.parse(lines(out)[0]!) as { url: string }).url
  await waitFor("the ports file", () => { try { return (JSON.parse(readFileSync(ports, "utf8")) as { url: string }).url === url } catch { return false } })
  const runArgs = ["dev", "--port", "0", "--ports-file", ports, "--json", ...args]
  return { child, url, out: () => lines(out), err: () => shownText(runArgs, out, err), ended }
}
/** The JSON lines dev printed after its start object, from the `from`th on. */
const reloads = (d: Dev) => d.out().slice(1).map((l) => JSON.parse(l) as { reloaded: boolean; stage?: string; error?: string; ms?: number })
/** The next reload line after the `seen` ones. */
const nextReload = async (d: Dev, seen: number) => {
  await waitFor("a reload line", () => reloads(d).length > seen, 60_000).catch((e) => { throw new Error(`${e}: ${d.err()}`) })
  return reloads(d)[seen]!
}
const stopped = async (d: Dev, signal: NodeJS.Signals = "SIGTERM") => { d.child.kill(signal); return d.ended }
/** bin/shem.mjs, to its end. */
const shemRun = (args: ReadonlyArray<string>, cwd = root) => new Promise<Captured>((done) => {
  const child = spawnChild(process.execPath, [bin, ...args], { cwd, env: { PATH: process.env.PATH ?? "" } })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  child.stdin!.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
const called = async (url: string, args: ReadonlyArray<string>, want: ReadonlyArray<string>, what: string) => {
  const got = await shemRun(["call", ...args, "--url", url])
  assert.deepEqual([got.code, got.out], [0, want], `${what} (stderr ${JSON.stringify(got.err)})`)
}

const main = async (spawn: Spawn) => {
  // ---------------------------------------------------------------- DEV1 a build, an edit: new code, state kept
  const b = packageOf("built", { app: "./out/app.js", build: "node build.mjs" })
  const builds = join(dir, "built.builds")
  const buildCount = () => existsSync(builds) ? lines(readFileSync(builds, "utf8")).filter((l) => l === "start").length : 0
  mkdirSync(join(b.pkg, "src"))
  writeFileSync(join(b.pkg, "build.mjs"), buildScript(builds))
  writeFileSync(join(b.pkg, "src", "app.js"), moduleOf(b.db, { add: 1 }))
  const ports = join(dir, "ports.json")
  // (the built module is not there yet: dev builds once before it loads it)
  const d = await devIn(spawn, b.pkg, [], { BUILD_MS: "0" })
  assert.equal(buildCount(), 1, "one build before the first start")
  assert.match(d.err(), /^(src\/app\.js.*\n)?shem: serving \.\/out\/app\.js at http:\/\/127\.0\.0\.1:\d+ on persistent \(Ctrl-C stops\)\n$/, "serve's start line")
  const first = JSON.parse(d.out()[0]!) as Record<string, unknown>
  assert.deepEqual(Object.keys(first), ["url", "port", "host", "provider", "store", "app", "pid"])
  assert.deepEqual([first.url, first.provider, first.app, first.pid], [d.url, "persistent", join(b.pkg, "out", "app.js"), d.child.pid])
  const portsText = readFileSync(ports, "utf8"), portsMtime = statSync(ports).mtimeMs
  const made = await shemRun(["create", "counter", "start:=5", "--url", d.url])
  assert.equal(made.code, 0, made.err.join("\n"))
  const key = (JSON.parse(made.out[0]!) as { key: string }).key
  await called(d.url, ["counter", key, "next"], ["6"], "the first code adds 1")
  writeFileSync(join(b.pkg, "src", "app.js"), moduleOf(b.db, { add: 10 }))
  const r1 = await nextReload(d, 0)
  assert.equal(r1.reloaded, true, JSON.stringify(r1))
  assert.ok(typeof r1.ms === "number" && r1.ms > 0)
  assert.match(d.err(), /\nshem: reloaded in \d+\.\d s \(build \d+\.\d s\)\n$/, "the reload line, with the build's time")
  await called(d.url, ["counter", key, "next"], ["16"], "after the edit: the new code (adds 10), over the kept state (6)")
  ok("DEV1 dev with a build serves on sqlite; an edit to a method rebuilds and reloads: the next --url call answers with the new code, and an actor created before keeps its state")
  // (ticket 509: its front answers with a fetched response, whose hop-by-hop headers, the version's, it drops)
  const hops = hopWrong(await hopProbe(d.url, ["/counter?methods", "/counter?methods", "/counter?methods"]))
  assert.deepEqual(hops, [], hops.join("\n"))
  ok("DEV-HB1 dev's front answers a connection: close read with connection: close and none of its version's hop-by-hop headers: three at once, twice, each 200, no socket reused")

  // ---------------------------------------------------------------- DEV2 with a build, the built module's folder alone reloads nothing
  const before = buildCount()
  writeFileSync(join(b.pkg, "out", "other.js"), "export {}\n")
  writeFileSync(join(b.pkg, "out", "app.js"), readFileSync(join(b.pkg, "out", "app.js"), "utf8") + "\n// touched\n")
  mkdirSync(join(b.pkg, "node_modules"), { recursive: true })
  writeFileSync(join(b.pkg, "node_modules", "x.js"), "export {}\n")
  // (macOS reports changes late under load: long enough for a reload that should not come)
  await sleep(3000)
  assert.deepEqual([reloads(d).length, buildCount()], [1, before], "changes in out/ and node_modules/ alone: no build, no reload")
  ok("DEV2 with --build (from package.json), changes in the built module's folder and node_modules alone build and reload nothing")

  // ---------------------------------------------------------------- DEV3 a build that fails keeps the previous code
  writeFileSync(join(b.pkg, "src", "app.js"), moduleOf(b.db, { add: 100, extra: "BUILD_FAILS" }))
  const r2 = await nextReload(d, 1)
  assert.deepEqual(r2, { reloaded: false, stage: "build", error: "src/app.js(1,1): error TS2322: it does not build" })
  assert.match(d.err(), /\nshem: reload failed: src\/app\.js\(1,1\): error TS2322: it does not build; still serving the previous code\n$/)
  await called(d.url, ["counter", key, "next"], ["26"], "the previous code still answers")
  ok("DEV3 a build that fails leaves the previous code answering; stderr has the failure line; --json prints {\"reloaded\":false,\"stage\":\"build\",...}")

  // ---------------------------------------------------------------- DEV7 changes batched: one build; a change during a build, one more
  const c0 = buildCount()
  for (let i = 0; i < 4; i++) { writeFileSync(join(b.pkg, "src", "app.js"), moduleOf(b.db, { add: 1, extra: `burst ${i}` })); await sleep(10) }
  const r3 = await nextReload(d, 2)
  assert.equal(r3.reloaded, true, JSON.stringify(r3))
  await sleep(600)
  assert.deepEqual([buildCount() - c0, reloads(d).length], [1, 3], "four changes in quick succession: one build, one reload")
  ok("DEV7a changes in quick succession give one build and one reload")
  assert.deepEqual([readFileSync(ports, "utf8"), statSync(ports).mtimeMs], [portsText, portsMtime], "the ports file, unchanged by three reloads")
  assert.equal(JSON.parse(portsText).url, d.url)
  ok("DEV9 the port and URL stay the same across reloads (every call above at one URL); the ports file is written once")
  assert.equal(await stopped(d), 0)

  // (the build takes a while now, so a change lands during it)
  const slow = await devIn(spawn, b.pkg, [], { BUILD_MS: "1500" })
  const c1 = buildCount()
  writeFileSync(join(b.pkg, "src", "app.js"), moduleOf(b.db, { add: 1, extra: "during 1" }))
  await waitFor("the build started", () => buildCount() === c1 + 1)
  writeFileSync(join(b.pkg, "src", "app.js"), moduleOf(b.db, { add: 2, extra: "during 2" }))
  await sleep(300)
  writeFileSync(join(b.pkg, "src", "app.js"), moduleOf(b.db, { add: 3, extra: "during 3" }))
  await nextReload(slow, 0)
  assert.equal(buildCount(), c1 + 1, "never two builds at once")
  assert.equal((await nextReload(slow, 1)).reloaded, true)
  await sleep(1000)
  assert.deepEqual([buildCount() - c1, reloads(slow).length], [2, 2], "changes during a build: exactly one more build after it")
  await called(slow.url, ["counter", key, "next"], [String(26 + 3)], "the last change's code (adds 3) over the state kept across every reload")
  assert.equal(await stopped(slow), 0)
  ok("DEV7b changes during a build give exactly one more build after it ends, never two at once")

  // ---------------------------------------------------------------- DEV4 no build: an edit to the module reloads; one that does not load keeps the previous code
  const a = packageOf("plain", { app: "./app.js" })
  const appFile = join(a.pkg, "app.js")
  writeFileSync(appFile, moduleOf(a.db, { add: 1 }))
  const p = await devIn(spawn, a.pkg, [])
  await called(p.url, ["counter", '{"start":0}', "next"], ["1"], "the first code")
  writeFileSync(appFile, moduleOf(a.db, { add: 5 }))
  assert.equal((await nextReload(p, 0)).reloaded, true)
  assert.match(p.err(), /\nshem: reloaded in \d+\.\d s\n$/, "no build: no build time")
  await called(p.url, ["counter", '{"start":0}', "next"], ["6"], "no build named: the edited module reloaded")
  writeFileSync(appFile, "export default (\n")
  const bad = await nextReload(p, 1)
  assert.equal(bad.stage, "load", JSON.stringify(bad))
  assert.match(bad.error!, /^cannot load .*app\.js: Unexpected end of input$/)
  assert.match(p.err(), /\nshem: reload failed: cannot load [^\n]*; still serving the previous code\n$/)
  await called(p.url, ["counter", '{"start":0}', "next"], ["11"], "a module that does not load: the previous code answers")
  writeFileSync(appFile, "export default 42\n")
  const notApp = await nextReload(p, 2)
  assert.deepEqual([notApp.reloaded, notApp.stage], [false, "load"])
  assert.match(notApp.error!, /does not default-export Cli\.app/)
  await called(p.url, ["counter", '{"start":0}', "next"], ["16"], "a module that is not Cli.app: the previous code answers")
  ok("DEV4 with no build, an edit to the loaded module reloads it; a module that does not load, or is not Cli.app, leaves the previous code answering, with {\"reloaded\":false,\"stage\":\"load\",...}")

  // ---------------------------------------------------------------- DEV5 a Layer that fails: 503 Unavailable NotStarted, until a good change
  writeFileSync(appFile, moduleOf(a.db, { add: 5, broken: true }))
  const broke = await nextReload(p, 3)
  assert.deepEqual(broke, { reloaded: false, stage: "start", error: "the application did not start: the database is not there" })
  assert.match(p.err(), /\nshem: reload failed: the application did not start: the database is not there; no application is serving until the next good change\n$/)
  const raw = await fetch(`${p.url}/counter/arg%3A%7B%22start%22%3A0%7D/next`, { method: "POST", body: "null", headers: { "content-type": "application/json" } })
  assert.equal(raw.status, 503)
  // (decision 635: a 503 is only core's mapping's, an Unavailable NotStarted naming what the path addresses)
  const rawBody = JSON.parse(await raw.text()) as { unavailable?: { kind?: string; name?: string; reason?: { _tag?: string; detail?: string }; ran?: boolean } }
  assert.deepEqual([rawBody.unavailable?.kind, rawBody.unavailable?.name, rawBody.unavailable?.reason?._tag, rawBody.unavailable?.ran], ["actor", "counter", "NotStarted", false])
  assert.match(rawBody.unavailable?.reason?.detail ?? "", /^shem dev: the new code did not start \(the application did not start: the database is not there\)/)
  const refused = await shemRun(["call", "counter", '{"start":0}', "next", "--url", p.url])
  assert.equal(refused.code, 1, `a shem client: exit 1, the call Unavailable (${refused.err.join("\n")})`)
  assert.match(refused.err.join("\n"), /"NotStarted"/)
  writeFileSync(appFile, moduleOf(a.db, { add: 5, extra: "fixed" }))
  assert.equal((await nextReload(p, 4)).reloaded, true)
  await called(p.url, ["counter", '{"start":0}', "next"], ["21"], "the next good change serves again, on the same URL, over the kept state")
  ok("DEV5 a Layer that fails after the swap: requests get 503, an Unavailable NotStarted (ran: false) naming the actor, and a shem client exits 1; the next good change serves again on the same URL")

  // ---------------------------------------------------------------- DEV6 a call in flight is cut; a submitted call attaches after the reload
  const working = () => existsSync(`${a.db}.work`) ? lines(readFileSync(`${a.db}.work`, "utf8")) : []
  const receipt = await shemRun(["submit", "job", '{"id":"j1"}', "run", "id=j1", "--url", p.url])
  assert.equal(receipt.code, 0, receipt.err.join("\n"))
  const inFlight = shemRun(["call", "job", '{"id":"j2"}', "run", "id=j2", "--url", p.url])
  await waitFor("both jobs' work in flight", () => working().includes("j1") && working().includes("j2"))
  writeFileSync(appFile, moduleOf(a.db, { add: 5, work: "worked v2" }))
  const cut = await inFlight
  assert.equal(cut.code, 3, `the call in flight: exit 3 (${cut.err.join("\n")})`)
  assert.match(cut.err.join("\n"), /^shem: the connection to http:\/\/127\.0\.0\.1:\d+ was lost: [^\n]+\nshem: to retry it as the same call: --idempotency-key \S+$/)
  assert.equal((await nextReload(p, 5)).reloaded, true)
  const attached = await shemRun(["attach", receipt.out[0]!, "--url", p.url])
  assert.deepEqual([attached.code, attached.out], [0, ['"worked v2 j1"']], `the receipt attaches to its end under the new code (${attached.err.join("\n")})`)
  ok("DEV6 a call in flight during a reload exits 3 with its idempotency key; a call submitted before the reload attaches to its end, resumed under the new code")

  // ---------------------------------------------------------------- DEV10 SIGINT: exit 0, its serve stopped, the ports file removed
  assert.equal(await stopped(p, "SIGINT"), 0, p.err())
  assert.ok(!existsSync(ports), "the ports file removed")
  assert.deepEqual(ours(), [], "no dev or serve of this test left running")

  // ---------------------------------------------------------------- DEV8 memory: each reload starts empty, and says so
  const m = packageOf("memory", { app: "./app.js" })
  writeFileSync(join(m.pkg, "app.js"), moduleOf(m.db, { provider: "memory" }))
  const mem = await devIn(spawn, m.pkg, [])
  assert.match(mem.err(), /on memory \(Ctrl-C stops\)\nshem: note: this application is on ShemProvider\.memory: nothing it keeps outlives the server, or a reload\n$/)
  await called(mem.url, ["counter", '{"start":5}', "next"], ["6"], "memory")
  await called(mem.url, ["counter", '{"start":5}', "next"], ["7"], "memory, the actor's state")
  writeFileSync(join(m.pkg, "app.js"), moduleOf(m.db, { provider: "memory", extra: "edited" }))
  assert.equal((await nextReload(mem, 0)).reloaded, true)
  assert.match(mem.err(), /\nshem: reloaded in [^\n]*\nshem: note: this application is on ShemProvider\.memory: the reload started it empty\n$/)
  await called(mem.url, ["counter", '{"start":5}', "next"], ["6"], "after the reload, the actor starts over")
  // (dev killed outright: the serve it started ends with it, over its IPC channel)
  assert.equal(ours().length, 2, "dev and its serve")
  await stopped(mem, "SIGKILL")
  await waitFor("the serve of a killed dev ended", () => ours().length === 0)
  ok("DEV8 an application on memory: each reload starts it empty, and a note says so; dev killed (SIGKILL), its serve ends too")

  // ---------------------------------------------------------------- DEV12 a module without its provider (ticket 57)
  const f = packageOf("free", { app: "./app.js" })
  writeFileSync(join(f.pkg, "app.js"), moduleOf(f.db, { provider: "none" }))
  // (the default: sqlite, .shem/store.db (left out of what dev watches); an actor's state kept across a reload)
  const fr = await devIn(spawn, f.pkg, [])
  assert.match(fr.err(), /on sqlite \.shem\/store\.db \(Ctrl-C stops\)\n$/, "the default store, named on the start line")
  assert.ok(existsSync(join(f.pkg, ".shem", "store.db")), ".shem/store.db made")
  await called(fr.url, ["counter", '{"start":5}', "next"], ["6"], "free, on sqlite")
  writeFileSync(join(f.pkg, "app.js"), moduleOf(f.db, { provider: "none", add: 10 }))
  assert.equal((await nextReload(fr, 0)).reloaded, true)
  await called(fr.url, ["counter", '{"start":5}', "next"], ["16"], "after the reload, the state kept and the new code")
  assert.equal(reloads(fr).length, 1, "the store's writes reload nothing")
  assert.equal(await stopped(fr), 0)
  // (--memory: each reload starts empty, and says so)
  const fm = await devIn(spawn, f.pkg, ["--memory"])
  assert.match(fm.err(), /on memory \(Ctrl-C stops\)\nshem: note: this application is on ShemProvider\.memory: nothing it keeps outlives the server, or a reload\n$/)
  await called(fm.url, ["counter", '{"start":5}', "next"], ["15"], "--memory")
  writeFileSync(join(f.pkg, "app.js"), moduleOf(f.db, { provider: "none", add: 1 }))
  assert.equal((await nextReload(fm, 0)).reloaded, true)
  assert.match(fm.err(), /\nshem: note: this application is on ShemProvider\.memory: the reload started it empty\n$/)
  await called(fm.url, ["counter", '{"start":5}', "next"], ["6"], "--memory: after the reload, the actor starts over")
  assert.equal(await stopped(fm), 0)
  // (--provider, passed to each version's serve)
  const fp = await devIn(spawn, f.pkg, ["--provider", "sqlite:other.db"])
  assert.match(fp.err(), /on sqlite other\.db \(Ctrl-C stops\)\n$/, "--provider sqlite:<file>, relative to the working folder")
  await called(fp.url, ["counter", '{"start":1}', "next"], ["2"], "--provider sqlite:<file>")
  await called(fp.url, ["counter", '{"start":1}', "next"], ["3"], "--provider sqlite:<file>, again")
  // (a store in the package folder is the application's to write: its writes reload nothing (they did, and a reload
  // stopping the version cut a call in flight))
  await sleep(1500)
  assert.deepEqual(reloads(fp), [], "the store's writes, in the watched folder, reload nothing")
  assert.equal(await stopped(fp), 0)
  ok("DEV12 a module without its provider: dev serves it on .shem/store.db by default, its state kept across a reload; --memory starts each reload empty, saying so; --provider passed to each version; a store in the watched folder reloads nothing")

  // ---------------------------------------------------------------- DEV13 a request that read the old version as a swap stops it
  // (SHEM_TEST_FORWARD_AFTER_EXIT: the front, having read which version answers, waits for it to exit before it
  // forwards, so the reload always stops it first: the window a request could fall into under load, made certain. The
  // old version refuses the connection; the request was never taken, so it waits for the new version, as the spec
  // says of requests that arrive during a swap, rather than being cut)
  const w = packageOf("window", { app: "./app.js" })
  writeFileSync(join(w.pkg, "app.js"), moduleOf(w.db, { add: 1 }))
  const wd = await devIn(spawn, w.pkg, [], { SHEM_TEST_FORWARD_AFTER_EXIT: "1" })
  const pending = fetch(`${wd.url}/counter/arg%3A%7B%22start%22%3A0%7D/next`, { method: "POST", body: "null", headers: { "content-type": "application/json" } })
    .then(async (r) => ({ status: r.status, body: await r.text() }), (e: unknown) => ({ status: 0, body: String((e as { cause?: unknown }).cause ?? e) }))
  await sleep(300)
  writeFileSync(join(w.pkg, "app.js"), moduleOf(w.db, { add: 7 }))
  assert.equal((await nextReload(wd, 0)).reloaded, true)
  assert.deepEqual(await pending, { status: 200, body: "7" }, "the request, refused by the version the reload stopped, answered by the new code")
  assert.equal(await stopped(wd), 0)
  ok("DEV13 a request that read which version answers just as a reload stopped that version: refused by it, the request waits for the new version and is answered by the new code, not cut")

  // ---------------------------------------------------------------- DEV10 mistakes (exit 2), a first start that fails (exit 3)
  const usage = (got: Captured, err: RegExp, what: string) => { assert.equal(got.code, 2, `${what}: ${got.err.join("\n")}`); assert.deepEqual(got.out, []); assert.match(got.err.join("\n"), err, what) }
  usage(await run(["dev", "--app", appFile, "--watch", join(dir, "nothing-here")]), /^shem: --watch [^\n]*nothing-here: no such file or folder$/, "--watch a path that does not exist")
  usage(await run(["dev", "--app", appFile, "--build", " "]), /^shem: --build is empty/, "--build with an empty command")
  usage(await run(["dev", "--app", appFile, "--url", "http://127.0.0.1:1"]), /^shem: dev runs the application, it calls none: leave out --url/, "--url")
  usage(await run(["dev", "--app", appFile, "--port", "70000"]), /^shem: --port 70000 is not a port/, "a bad port")
  usage(await run(["dev", "--app", appFile, "--store", "x.db"]), /^shem: --store chooses the provider of a module that leaves it out/, "--store with a module that has its provider")
  usage(await run(["dev", "--app", appFile, "--provider", "memory"]), /^shem: this module's Layer includes its provider; leave it out/, "--provider with a module that has its provider")
  usage(await run(["dev", "--app", appFile, "--memory", "--provider", "memory"]), /^shem: --memory and --provider both choose the provider/, "--memory with --provider")
  usage(await run(["dev", "--app", appFile, "--nope"]), /^shem: [^\n]+\nshem: see 'shem dev --help'$/, "an unknown flag")
  usage(await run(["dev"], { env: {} }), /^shem: no application module/, "no module")
  const brokenPkg = packageOf("broken", { app: "./app.js" })
  writeFileSync(join(brokenPkg.pkg, "app.js"), moduleOf(brokenPkg.db, { broken: true }))
  const firstFails = await shemRun(["dev", "--port", "0"], brokenPkg.pkg)
  assert.deepEqual([firstFails.code, firstFails.out], [3, []], firstFails.err.join("\n"))
  assert.match(firstFails.err.join("\n"), /^shem: the application did not start: the database is not there$/)
  writeFileSync(join(b.pkg, "src", "app.js"), moduleOf(b.db, { extra: "BUILD_FAILS" }))
  const buildFails = await shemRun(["dev", "--port", "0"], b.pkg)
  assert.equal(buildFails.code, 3, buildFails.err.join("\n"))
  assert.match(buildFails.err.join("\n"), /\nshem: the build failed: src\/app\.js\(1,1\): error TS2322: it does not build$/)
  ok("DEV10 a --watch path that does not exist, an empty --build, serve's own mistakes and no module exit 2; a first start or first build that fails exits 3; SIGINT exits 0, its serve stopped and the ports file removed")

  // ---------------------------------------------------------------- DEV11 help
  const help = await run(["dev", "--help"])
  assert.equal(help.code, 0)
  for (const flag of ["--watch path", "--build cmd", "--port", "--host", "--store", "--memory", "--ports-file", "--json", "--app", "--provider"]) assert.ok(help.out.some((l) => l.includes(flag)), `dev --help names ${flag}`)
  assert.ok(help.out.some((l) => l.includes("reload it when its sources change")))
  assert.ok((await run(["--help"])).out.some((l) => /^\s+dev\s/.test(l)), "shem --help lists dev")
  ok("DEV11 dev --help prints its description and flags (exit 0); shem --help lists dev")

  await waitFor("no dev or serve of this test left running", () => ours().length === 0, 15_000)
}
runWithChildren(main)
