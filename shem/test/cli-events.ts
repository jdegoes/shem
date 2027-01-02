// `shem events` (ticket 68): following a `shem serve` (a call's invoke and end, a stream's elements in order, scopes,
// --limit, --for, `| head`, Ctrl-C, the server going away), in process (memory refused; SQLite runs a due timer and
// prints its wires), `Http.handler`'s `GET /?events` (its gate, its refusals, nothing from before the request), the
// command against routers that answer 501, a Shem 405, 403 and 401, its usage mistakes, and `--wrangler` and
// `--golem` over stand-in `wrangler` and `golem` commands that print a platform's log lines. Each check prints
// `ok - <name>`.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { connect, createServer as createTcpServer, type Server, type Socket } from "node:net"
import type { AddressInfo } from "node:net"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type { ChildProcess } from "node:child_process"
import { Effect, Layer, Schema, Scope } from "effect"
import { Actor, Http, ShemProvider } from "../src/shem/index.js"
import { eventLog, eventOfLog } from "../src/shem/internal/inspection.js"
import { golemAgentId, platformLines } from "../src/shem/cli/events.js"
import { runWithChildren, type Spawn } from "./children.js"
import { capturedPromise as run, checked, type Captured } from "./cli-capture.js"
import { anonRequest } from "./anon.js"
import { tempDir } from "./temp.js"
import { deliverInput, finishRequest } from "./golem-oplog.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const app = join(root, "dist", "test", "cli-app-without-provider.js")
const memoryApp = join(root, "dist", "test", "cli-app.js")
const callsApp = join(root, "dist", "test", "cli-app-calls.js")
const dir = tempDir(join(root, ".cli-events-test-"))
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
interface Line { at: string; actor: string; key: string; wire: string; method?: string; handle?: string; end?: string }

const expect = (got: Captured, want: { code: number; out?: ReadonlyArray<string>; err?: RegExp }, what: string) => {
  assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
  if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout (stderr ${JSON.stringify(got.err)})`)
  if (want.err !== undefined) assert.match(got.err.join("\n"), want.err, `${what}: stderr ${JSON.stringify(got.err)}`)
}
/** The proxies opened (`watched`), closed at the end. */
const proxies: Array<{ readonly server: Server; readonly sockets: Set<Socket> }> = []
/**
 * A proxy to the server at `target` (ticket 595): the URL to give the command instead, and `open`, settled once the
 * server has answered a `GET /?events` through it with 200, its head passed on: the stream is open, by the server's
 * own answer, not after a wait (a fixed 1,500 ms let EV5 kill the server before a loaded machine's command had asked).
 * Every byte passes through as it comes, both ways, and one side's end or close ends the other's.
 */
const watched = async (target: string) => {
  const t = new URL(target)
  let opened!: () => void
  const open = new Promise<void>((go) => { opened = go })
  const sockets = new Set<Socket>()
  const server = createTcpServer((c) => {
    const u = connect(Number(t.port), t.hostname)
    sockets.add(c); sockets.add(u)
    let asked = "", answered: string | undefined = ""
    c.on("data", (b: Buffer) => { if (asked.length < 4096) asked += b.toString("latin1"); u.write(b) })
    u.on("data", (b: Buffer) => {
      c.write(b)
      if (answered === undefined) return
      answered += b.toString("latin1")
      // (the answer's head whole: open if its request asked for the events, and the server said 200)
      if (!answered.includes("\r\n\r\n")) return
      if (/^GET [^ ]*[?&]events[ &=]/.test(asked) && /^HTTP\/1\.[01] 200 /.test(answered)) opened()
      answered = undefined
    })
    c.on("end", () => u.end()); u.on("end", () => c.end())
    c.on("error", () => u.destroy()); u.on("error", () => c.destroy())
    c.on("close", () => { sockets.delete(c); u.destroy() }); u.on("close", () => { sockets.delete(u); c.destroy() })
  })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
  proxies.push({ server, sockets })
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, open }
}
const env = (more: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? "", ...more })

const main = async (spawn: Spawn) => {
  /** bin/shem.mjs in a process of its own, to its end (its lines checked against `shem output-schema`). */
  const shem = (args: ReadonlyArray<string>, more: Record<string, string> = {}, cwd = root) => new Promise<Captured>((done) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd, env: env(more) })
    let out = "", err = ""
    child.stdout!.on("data", (b) => { out += b })
    child.stderr!.on("data", (b) => { err += b })
    child.stdin!.end()
    child.on("close", (code) => done(checked(args, { code: code ?? -1, out: lines(out), err: lines(err) })))
  })
  /** `shem events ...` running: its lines as they come, until it ends; returned once its stream is open (its `--url`
   *  through a proxy that sees the server answer the events request: `watched`), or once it has ended. */
  const following = async (given: ReadonlyArray<string>, more: Record<string, string> = {}) => {
    const at = given.indexOf("--url")
    const proxy = await watched(given[at + 1]!)
    const args = given.map((a, i) => i === at + 1 ? proxy.url : a)
    const child: ChildProcess = spawn(process.execPath, [bin, "events", ...args], { cwd: root, env: env(more) })
    let out = "", err = ""
    child.stdout!.on("data", (b) => { out += b })
    child.stderr!.on("data", (b) => { err += b })
    const ended = new Promise<Captured>((done) => child.on("close", (code, signal) => done(checked(["events", ...args], { code: code ?? (signal === "SIGINT" ? 130 : -1), out: lines(out), err: lines(err) }))))
    // (following once the route has answered 200: the server subscribes the stream before it answers, so nothing after
    // is missed; or the command ended first, for its caller to judge)
    await Promise.race([proxy.open, ended])
    const got = () => lines(out).map((l) => JSON.parse(l) as Line)
    const until = async (n: number) => { for (const t = Date.now() + 15_000; got().length < n; await sleep(20)) if (Date.now() > t) assert.fail(`${n} lines never came: ${out} ${err}`); return got() }
    return { child, got, until, ended }
  }
  /** `shem serve` of the application on memory, once listening. */
  const serving = async (name: string) => {
    const ports = join(dir, `${name}.ports.json`)
    const child = spawn(process.execPath, [bin, "serve", "--app", app, "--memory", "--port", "0", "--ports-file", ports], { cwd: root, env: env() })
    let err = ""
    child.stderr!.on("data", (b) => { err += b })
    let exited = false
    child.on("close", () => { exited = true })
    for (const until = Date.now() + 30_000; !existsSync(ports) || !/\(Ctrl-C stops\)\n/.test(err); await sleep(20))
      if (exited || Date.now() > until) throw new Error(`serve did not start: ${err}`)
    const info = JSON.parse(readFileSync(ports, "utf8")) as { url: string }
    return { url: info.url.replace("0.0.0.0", "127.0.0.1"), stop: (signal: NodeJS.Signals = "SIGTERM") => child.kill(signal) }
  }

  const served = await serving("main")
  const url = served.url
  const c0 = '{"start":0}', c1 = '{"start":1}'
  // ---------------------------------------------------------------- EV1 a call's invoke, then its end; nothing from before
  {
    expect(await shem(["call", "counter", c0, "next", "--url", url]), { code: 0, out: ["1"] }, "a call before the follower")
    const f = await following(["--url", url, "--limit", "2"])
    expect(await shem(["call", "counter", c0, "next", "--url", url]), { code: 0, out: ["2"] }, "the call followed")
    const [invoke, end] = await f.until(2)
    expect(await f.ended, { code: 0, err: /^$/ }, "--limit 2")
    assert.deepEqual([invoke!.actor, invoke!.key, invoke!.wire, invoke!.method], ["counter", 'arg:{"start":0}', "invoke", "next"])
    assert.match(invoke!.handle!, /^c-/)
    assert.deepEqual([end!.wire, end!.handle, end!.end, end!.method], ["end", invoke!.handle, "result", undefined])
    assert.ok(!Number.isNaN(Date.parse(invoke!.at)) && Date.parse(end!.at) >= Date.parse(invoke!.at), "at: ISO 8601, in order")
  }
  ok("EV1 over serve, a call to counter's next prints an invoke line (method next, its handle), then that handle's end line (end result); nothing delivered before the command started")
  // ---------------------------------------------------------------- EV2 a stream's elements, in order
  {
    const f = await following(["ticker", "--url", url, "--limit", "4"])
    expect(await shem(["call", "ticker", "null", "count", "to:=2", "--url", url]), { code: 0, out: ['{"element":1}', '{"element":2}', '{"result":"done"}'] }, "a streaming call")
    const got = await f.until(4)
    expect(await f.ended, { code: 0 }, "--limit 4")
    assert.deepEqual(got.map((l) => l.wire), ["invoke", "element", "element", "end"])
    assert.equal(new Set(got.map((l) => l.handle)).size, 1, "one invocation's")
    assert.deepEqual([got[0]!.actor, got[0]!.method, got[3]!.end], ["ticker", "count", "result"])
  }
  ok("EV2 a streaming call prints its element lines between its invoke and end, in order")
  // ---------------------------------------------------------------- EV3 an actor type, one actor
  // (each follower ends by its count of lines, not after a window (ticket 630: on a loaded machine, a 12 s window ran
  // out before the three calls' processes had made their calls): the calls go in order, a ticker's, counter 0's, then
  // counter 1's, so a follower that let a line of another type or actor through prints it within its count)
  {
    const type = await following(["counter", "--url", url, "--limit", "4"])
    const one = await following(["counter", c1, "--url", url, "--limit", "2"])
    expect(await shem(["call", "ticker", "null", "count", "to:=1", "--url", url]), { code: 0 }, "a ticker")
    expect(await shem(["call", "counter", c0, "next", "--url", url]), { code: 0 }, "counter 0")
    expect(await shem(["call", "counter", c1, "next", "--url", url]), { code: 0 }, "counter 1")
    const byType = await type.ended, byOne = await one.ended
    expect(byType, { code: 0 }, "events counter --limit 4")
    expect(byOne, { code: 0 }, "events counter <key> --limit 2")
    const t = byType.out.map((l) => JSON.parse(l) as Line), o = byOne.out.map((l) => JSON.parse(l) as Line)
    assert.deepEqual(t.map((l) => [l.actor, l.key, l.wire]), [["counter", 'arg:{"start":0}', "invoke"], ["counter", 'arg:{"start":0}', "end"], ["counter", 'arg:{"start":1}', "invoke"], ["counter", 'arg:{"start":1}', "end"]], `events counter printed another type's lines, or not counter's: ${JSON.stringify(t)}`)
    assert.deepEqual(o.map((l) => [l.actor, l.key, l.wire]), [["counter", 'arg:{"start":1}', "invoke"], ["counter", 'arg:{"start":1}', "end"]], `events counter <key> printed another actor's lines, or not its own: ${JSON.stringify(o)}`)
  }
  ok("EV3 <actor> prints only that type's lines, <actor> <key> only that actor's")
  // ---------------------------------------------------------------- EV4 --limit, --for, | head
  {
    const started = Date.now()
    expect(await shem(["events", "--url", url, "--for", "1s"]), { code: 0, out: [], err: /^$/ }, "--for 1s with nothing")
    const took = Date.now() - started
    assert.ok(took >= 1000 && took < 10_000, `--for 1s took ${took} ms`)
    const proxy = await watched(url)
    const head = spawn("bash", ["-c", `set -o pipefail; node ${JSON.stringify(bin)} events --url ${proxy.url} | head -1`], { cwd: root, env: env() })
    let out = "", err = ""
    head.stdout!.on("data", (b) => { out += b })
    head.stderr!.on("data", (b) => { err += b })
    const done = new Promise<number>((go) => head.on("close", (code) => go(code ?? -1)))
    // (once the stream is open: the server's 200 through the proxy)
    await Promise.race([proxy.open, done])
    let code: number | undefined
    void done.then((c) => { code = c })
    for (const until = Date.now() + 15_000; code === undefined && Date.now() < until; await sleep(100)) await shem(["call", "counter", c0, "next", "--url", url])
    assert.equal(await done, 0, `| head -1 (pipefail): ${err}`)
    assert.equal(lines(out).length, 1)
    assert.equal(err, "", "no error")
  }
  ok("EV4 --limit 2 exits 0 after two lines; --for 1s exits 0 after a second with whatever came; | head -1 exits without an error (exit 0 under pipefail)")
  // ---------------------------------------------------------------- EV5 Ctrl-C, the server going away
  {
    const f = await following(["--url", url])
    f.child.kill("SIGINT")
    expect(await f.ended, { code: 130 }, "Ctrl-C")
    const other = await serving("going")
    const g = await following(["--url", other.url])
    other.stop("SIGKILL")
    expect(await g.ended, { code: 3, out: [], err: /^shem: .*(lost|went away|stopped)/ }, "the server killed mid-stream")
    const h = await serving("stopping")
    const s = await following(["--url", h.url])
    h.stop("SIGTERM")
    expect(await s.ended, { code: 3, out: [], err: /^shem: / }, "the server stopped mid-stream")
  }
  ok("EV5 Ctrl-C exits 130; the server going away mid-stream (killed, or stopped) exits 3 with a shem: line on stderr")
  // ---------------------------------------------------------------- EV7 in process: memory refused, SQLite runs a due timer
  {
    expect(await shem(["events", "--app", memoryApp]), { code: 5, out: [], err: /"unsupported":"events".*\nshem: .*shem serve/ }, "memory, the module's own")
    expect(await shem(["events", "--app", app, "--provider", "memory"]), { code: 5, err: /shem serve.*--provider sqlite/ }, "memory, chosen")
    const db = join(dir, "timer.db")
    const at = new Date(Date.now() + 2500).toISOString()
    expect(await shem(["trigger", "counter", c0, "add", "by:=1", "--at", at, "--app", callsApp], { SHEM_CALLS_DB: db }), { code: 0 }, "a timer kept in the store")
    const r = await shem(["events", "--app", callsApp, "--for", "6s"], { SHEM_CALLS_DB: db })
    expect(r, { code: 0 }, "events on SQLite")
    const got = r.out.map((l) => JSON.parse(l) as Line)
    assert.ok(got.some((l) => l.actor === "counter" && l.wire === "invoke" && l.method === "add"), `the timer's invoke: ${r.out.join("\n")}`)
    assert.ok(Date.now() >= Date.parse(at))
  }
  ok("EV7 in process on memory the command exits 5 naming shem serve (Unsupported on stderr); on SQLite a timer due in the store fires while it runs and its wires are printed")
  // ---------------------------------------------------------------- EV8 the route: its gate, its refusals
  {
    const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
    const counter = Actor.implement(Counter)({ state: Schema.Number, on: { start: ({ argument: { start } }) => ({ state: start }) }, methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) } })
    const onMemory = (options?: { inspection?: Http.Verifier }) => Effect.runPromise(Effect.gen(function* () {
      const ctx = yield* Layer.buildWithScope(ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory)), yield* Scope.make())
      return yield* Effect.provide((options === undefined ? Http.handler(Counter) : Http.handler(Counter, options)) as Effect.Effect<Http.Handler, never, any>, ctx)
    }) as never) as Promise<Http.Handler>
    const off = await onMemory()
    const r = await off(anonRequest("http://x/?events"))
    assert.equal(r.status, 403)
    assert.deepEqual(await r.json(), { error: "inspection is not enabled on this server" })
    assert.equal((await (await onMemory({ inspection: () => Effect.succeed(false) }))(anonRequest("http://x/?events"))).status, 401)
    const on = await onMemory({ inspection: Http.bearer({ token: "t" }) })
    const auth = { authorization: "Bearer t" }
    assert.equal((await on(new Request("http://x/?events&actor=nope", { headers: auth }))).status, 404)
    assert.equal((await on(new Request("http://x/?events&actor=counter&key=nope", { headers: auth }))).status, 400)
    assert.equal((await on(new Request("http://x/?events&key=arg:1", { headers: auth }))).status, 400)
    assert.equal((await on(new Request("http://x/?events&actor=counter&key=arg:%22x%22", { headers: auth }))).status, 400, "a key its constructor refuses")
    assert.equal((await on(new Request("http://x/?events&fn=greet", { headers: auth }))).status, 400)
    const before = await on(new Request("http://x/counter/arg:%7B%22start%22:5%7D/next", { method: "POST" }))
    assert.equal(await before.text(), "6")
    const stream = await on(new Request("http://x/?events&actor=counter&key=arg:%7B%22start%22:5%7D", { headers: auth }))
    assert.deepEqual([stream.status, stream.headers.get("content-type"), stream.headers.get("cache-control")], [200, "application/x-ndjson", "no-store"])
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
    // (a call right after the answer: in it; the one before it: not)
    assert.equal(await (await on(new Request("http://x/counter/arg:%7B%22start%22:5%7D/next", { method: "POST" }))).text(), "7")
    let text = ""
    while (text.split("\n").length < 3) { const c = await reader.read(); text += c.value ?? "" }
    await reader.cancel()
    const got = lines(text).map((l) => JSON.parse(l) as Line)
    assert.deepEqual(got.map((l) => [l.wire, l.method ?? null, l.end ?? null]), [["invoke", "next", null], ["end", null, "result"]])
    // (the command: a refusing router's exit codes)
    const answers: Record<string, { status: number; body: string; type?: string }> = {
      "/cloudflare": { status: 501, body: JSON.stringify({ error: "a Cloudflare Worker has no process-wide stream of its objects' events", unsupported: "events", instead: "shem events --wrangler <worker> (the objects' event log lines, through wrangler tail <worker> --format json)" }) },
      "/golem": { status: 501, body: JSON.stringify({ error: "Golem has no process-wide stream of its agents' events", unsupported: "events", instead: "shem events <actor> <key> --golem (one actor's agent's event log lines, through golem agent stream)" }) },
      "/older": { status: 405, body: JSON.stringify({ error: "use POST /<actor>/<key>/<method>" }) },
      "/off": { status: 403, body: JSON.stringify({ error: "inspection is not enabled on this server" }) },
      "/refused": { status: 401, body: JSON.stringify({ error: "the request is not verified" }) }
    }
    const server = createServer((req, res) => {
      const a = answers[`/${(req.url ?? "").split("/")[1]!.split("?")[0]}`]!
      res.writeHead(a.status, { "content-type": a.type ?? "application/json", ...(a.status === 501 ? { "cache-control": "no-store" } : {}) }).end(a.body)
    })
    await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      expect(await run(["events", "--url", `${base}/off`]), { code: 4, err: /inspection is not enabled on this server/ }, "403")
      expect(await run(["events", "--url", `${base}/refused`]), { code: 4 }, "401")
      expect(await run(["events", "--url", `${base}/cloudflare`]), { code: 5, out: [], err: /"unsupported":"events".*\nshem: .*cannot stream its events here: use shem events --wrangler/ }, "a Worker's 501")
      expect(await run(["events", "--url", `${base}/golem`]), { code: 5, out: [], err: /cannot stream its events here: use shem events <actor> <key> --golem/ }, "Golem's 501")
      expect(await run(["events", "--url", `${base}/older`]), { code: 5, err: /older Shem/ }, "a Shem 405")
    } finally {
      server.close()
    }
  }
  ok("EV8 GET /?events is 403 (inspection is not enabled) without a verifier, 401 when it refuses, 200 NDJSON (no-store) when it accepts, with what is delivered after the request and nothing before; 404 an unknown actor, 400 a bad key, a key without its actor and fn; the command exits 4 on 403 and 401")
  ok("EV9 a router's 501 (unsupported events, instead naming --wrangler or --golem) or a Shem 405 exits 5, its body and a shem: line naming what to use on stderr")
  // ---------------------------------------------------------------- EV12 usage mistakes
  {
    const two = (r: Captured, what: string, err?: RegExp) => expect(r, { code: 2, out: [], ...(err === undefined ? {} : { err }) }, what)
    two(await shem(["events", "fn/greet", "--url", url]), "fn/greet", /function/)
    two(await shem(["events", "nope", "--url", url]), "an unknown actor over --url (the route's 404)", /no actor/)
    two(await shem(["events", "nope", "--app", app, "--provider", "sqlite:" + join(dir, "u.db")]), "an unknown actor with the module", /the application has: counter, ticker/)
    two(await shem(["events", "counter", "{nope", "--url", url]), "a key that does not decode", /key/)
    two(await shem(["events", "counter", '"x"', "--app", app, "--provider", "sqlite:" + join(dir, "u.db")]), "a key its constructor refuses", /does not match/)
    two(await shem(["events", "--for", "x", "--url", url]), "--for x", /--for "x" is not a duration/)
    two(await shem(["events", "--limit", "0", "--url", url]), "--limit 0")
    two(await shem(["events", "--wrangler", "w", "--url", url]), "--wrangler with --url", /give one of them/)
    two(await shem(["events", "--wrangler", "w", "--golem", "counter", c0]), "--wrangler with --golem", /give one of them/)
    two(await shem(["events", "counter", "--golem"]), "--golem without a key", /give <actor> <key>/)
    two(await shem(["events", "counter", c0, "more", "--url", url]), "a third word", /at most an actor and its key/)
    two(await shem(["events", "--url", url, "--", "-E", "local"]), "words after -- without --golem", /--golem/)
  }
  ok("EV12 fn/greet, an unknown actor, a key that does not decode, --for x, --limit 0, --wrangler with --url or --golem, --golem without a key, a third word and words after -- without --golem each exit 2")
  // ---------------------------------------------------------------- EV10 --wrangler, over a stand-in wrangler
  const fake = tempDir(join(dir, "bin-"))
  const invoke = { at: "2026-12-17T10:00:00.000Z", actor: "counter", key: 'arg:{"start":0}', wire: "invoke", method: "next", handle: "c-1" }
  const end = { at: "2026-12-17T10:00:00.002Z", actor: "counter", key: 'arg:{"start":0}', wire: "end", handle: "c-1", end: "result" }
  const other = { at: "2026-12-17T10:00:00.003Z", actor: "ticker", key: "arg:", wire: "invoke", method: "count", handle: "c-2" }
  {
    // (wrangler tail --format json: one document per invocation, pretty-printed, each log's message an array)
    const tail = (logs: ReadonlyArray<string>) => JSON.stringify({ outcome: "ok", scriptName: "app", logs: logs.map((m) => ({ message: [m], level: "log", timestamp: 1 })), exceptions: [], eventTimestamp: 1 }, null, 2)
    const printed = [tail([eventLog(invoke as never), "the application's own line", eventLog(end as never)]), tail([eventLog(other as never)])].join("\n")
    writeFileSync(join(dir, "tail.txt"), printed + "\n")
    writeFileSync(join(fake, "wrangler"), `#!/bin/sh\necho "$@" > ${JSON.stringify(join(dir, "wrangler-args.txt"))}\nif [ "$2" = "broken" ]; then echo "not logged in" >&2; exit 1; fi\ncat ${JSON.stringify(join(dir, "tail.txt"))}\nsleep 30\n`)
    chmodSync(join(fake, "wrangler"), 0o755)
    const PATH = `${fake}:${process.env.PATH ?? ""}`
    const r = await shem(["events", "counter", "--wrangler", "app", "--limit", "2"], { PATH }, dir)
    expect(r, { code: 0, out: [JSON.stringify(invoke), JSON.stringify(end)] }, "--wrangler, the counter's lines")
    assert.equal(readFileSync(join(dir, "wrangler-args.txt"), "utf8").trim(), "tail app --format json")
    const all = await shem(["events", "--wrangler", "app", "--for", "2s"], { PATH }, dir)
    expect(all, { code: 0, out: [invoke, end, other].map((l) => JSON.stringify(l)) }, "--wrangler, every line")
    expect(await shem(["events", "--wrangler", "broken"], { PATH }, dir), { code: 3, err: /not logged in\nshem: wrangler tail broken exited 1/ }, "Wrangler failing")
    expect(await shem(["events", "--wrangler", "app"], { PATH: "/nonexistent" }, dir), { code: 3, err: /wrangler is not installed/ }, "no Wrangler")
  }
  ok("EV10 --wrangler runs wrangler tail <worker> --format json and prints the Shem event lines its documents carry, in the same shape, scoped; its failure exits 3 with Wrangler's stderr and a shem: line")
  // ---------------------------------------------------------------- EV11 --golem, over a stand-in golem
  {
    // (an actor agent's oplog as `golem agent oplog --format json` prints it: its documents, by index)
    let index = 0
    const doc = (entry: Record<string, unknown>) => ({ $type: "agent.oplog", index: ++index, attribution: { type: "Agent" }, entry })
    const time = (ms: number) => new Date(Date.parse("2026-12-17T10:00:00.000Z") + ms).toISOString()
    const input = (wire: unknown) => deliverInput(wire)
    const deliver = (ms: number, wire: unknown) => doc({ type: "AgentInvocationStarted", timestamp: time(ms),
      invocation: { type: "AgentMethodInvocation", idempotencyKey: `k-${index}`, methodName: "deliver", functionInput: input(wire), traceId: "t", traceStates: [], invocationContext: [] }, walletPin: {} })
    const finished = (ms: number) => doc({ type: "AgentInvocationFinished", timestamp: time(ms), methodName: "deliver", result: { type: "AgentMethod", output: { graph: {}, value: { kind: "tuple", value: { elements: [] } } } }, consumedFuel: 1, componentRevision: 0 })
    const handed = (ms: number, inbox: string, wire: unknown) => doc({ type: "Start", timestamp: time(ms), parentStartIndex: null, functionName: "golem::rpc::wasm-rpc::invoke", invocationId: null, observationalOwner: null,
      request: finishRequest(inbox, wire),
      durableFunctionType: { type: "WriteRemote" }, spanStarted: null, denial: null })
    const replyTo = { kind: "client", id: '{"inbox":"pool-2-3"}' }
    const before = [
      doc({ type: "Create", timestamp: time(0), agentId: { componentId: "x", agentId: 'ShemCounter("arg:{\\"start\\":0}")' } }),
      deliver(0, { t: "init", argument: { start: 0 } }), finished(0),
      deliver(0, { t: "invoke", handle: "c-0", method: "next", argument: null, key: "arg:{}", replyTo }), finished(0)
    ]
    // (after the follow began: a call's invoke and the end handed to its caller's inbox; a call that is not over yet)
    const after = [
      deliver(0, { t: "invoke", handle: "c-1", method: "next", argument: null, key: "arg:{}", replyTo }),
      handed(1, 'ShemInbox("pool-2-3")', { t: "end", handle: "c-1", exit: { _tag: "Success", value: 1 }, toCaller: true }),
      finished(2),
      deliver(3, { t: "invoke", handle: "c-2", method: "next", argument: null, key: "arg:{}", replyTo })
    ]
    writeFileSync(join(dir, "oplog-before.txt"), before.map((d) => JSON.stringify(d)).join("\n") + "\n")
    writeFileSync(join(dir, "oplog-all.txt"), [...before, ...after].map((d) => JSON.stringify(d)).join("\n") + "\n")
    // (the first read, without --from: the oplog so far; each later one, with it: the whole oplog, as a stand-in that
    // ignores --from, so the command keeps only what is after the last index it read)
    writeFileSync(join(fake, "golem"), `#!/bin/sh
echo "$@" >> ${JSON.stringify(join(dir, "golem-args.txt"))}
case "$3" in *missing*) echo "error: Agent not found" >&2; exit 1;; esac
case "$*" in *--from*) cat ${JSON.stringify(join(dir, "oplog-all.txt"))};; *) cat ${JSON.stringify(join(dir, "oplog-before.txt"))};; esac
`)
    chmodSync(join(fake, "golem"), 0o755)
    const PATH = `${fake}:${process.env.PATH ?? ""}`
    const r = await shem(["events", "counter", c0, "--golem", "--limit", "2", "--", "-E", "local"], { PATH }, dir)
    const k = 'arg:{"start":0}'
    expect(r, { code: 0, out: [
      JSON.stringify({ at: time(0), actor: "counter", key: k, wire: "invoke", method: "next", handle: "c-1" }),
      JSON.stringify({ at: time(0), actor: "counter", key: k, wire: "end", handle: "c-1", end: "result" })] }, "--golem")
    const asked = readFileSync(join(dir, "golem-args.txt"), "utf8").trim().split("\n")
    assert.equal(asked[0], `agent oplog ShemCounter("arg:{\\"start\\":0}") --format json -E local`)
    assert.equal(asked[1], `agent oplog ShemCounter("arg:{\\"start\\":0}") --format json --from ${before.length + 1} -E local`)
    // (an invocation not over yet is not printed: it is read again later)
    const waiting = await shem(["events", "counter", c0, "--golem", "--limit", "3", "--for", "2s"], { PATH }, dir)
    expect(waiting, { code: 0 }, "--golem, a call not over")
    assert.equal(waiting.out.length, 2)
    expect(await shem(["events", "counter", '"missing"', "--golem"], { PATH }, dir), { code: 2, err: /Agent not found\n\{"error":"no actor \\"counter\\" with key/ }, "--golem, no such agent")
    expect(await shem(["events", "counter", c0, "--golem"], { PATH: "/nonexistent" }, dir), { code: 3, err: /golem is not installed/ }, "no golem")
    assert.equal(golemAgentId("my-actor", "arg:1"), 'ShemMyActor("arg:1")')
    assert.match(golemAgentId("counter", `arg:"${"x".repeat(600)}"`), /^ShemCounter\("h:[0-9a-f]{64}"\)$/)
  }
  ok("EV11 --golem <actor> <key> follows that actor's agent's oplog (golem agent oplog <its id as shem-golem names it> --format json, then --from the entry after the last read, the words after -- passed on): each deliver's wire and each end it handed a caller that is no actor, for invocations over, nothing from before; no such agent exits 2, no golem 3")
  // ---------------------------------------------------------------- EV13 help; the log lines read back
  {
    const help = await shem(["events", "--help"])
    expect(help, { code: 0 }, "--help")
    assert.match(help.out.join("\n"), /follow wires as they are delivered to actors/)
    assert.match(help.out.join("\n"), /--wrangler/)
    assert.deepEqual(eventOfLog(`2026-12-17 INFO ${eventLog(invoke as never)} trailing`), invoke)
    assert.equal(eventOfLog("shem-event {not json"), undefined)
    const p = platformLines()
    const doc = JSON.stringify({ logs: [{ message: [eventLog(invoke as never)] }] })
    assert.deepEqual([...p.feed(doc.slice(0, 20)), ...p.feed(doc.slice(20) + "\nplain " + eventLog(end as never) + "\n")], [invoke, end])
  }
  ok("EV13 shem events --help prints its help on stdout and exits 0; an event log line is read back from a platform's line or JSON document, split anywhere")
  served.stop()
}
await runWithChildren(main)
// (the proxies' sockets and listeners, closed: their processes are gone)
for (const p of proxies) { for (const so of p.sockets) so.destroy(); p.server.close() }
