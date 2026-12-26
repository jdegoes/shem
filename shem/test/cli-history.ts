// `shem history` (ticket 69): in process on memory and SQLite it exits 5 with the reason, and a SQLite store chosen
// with --provider is not opened; `Http.handler`'s `GET /<actor>/<key>/history` (its gate, 404 and 400, then 501
// no-store with unsupported and instead); the command against `shem serve` and against routers that answer 501, 403,
// 401, 404, a Shem 405, and none; its usage mistakes; and `--golem` over a stand-in `golem` that prints an oplog as
// `golem agent oplog --format json` does (Golem's own output schema, `golem output-schema --type agent.oplog`): each
// turn's input and state after, an omitted body, paging with --limit and --after, --raw, and golem's failures. Each
// check prints `ok - <name>`.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Effect, Layer, Schema, Scope } from "effect"
import { Actor, Http, ShemProvider } from "../src/shem/index.js"
import { eventLog } from "../src/shem/internal/inspection.js"
import { turnText } from "../src/shem/cli/history.js"
import { oplogEvents } from "../src/shem/cli/events.js"
import { historyOfOplog, jsonDocuments, oplogDocumentOfHost, oplogDocumentOfRest, oplogDocuments, queuedCallsOfOplog, queuedOfOplog } from "../src/shem/internal/history.js"
import { callPageFrom, keptCall } from "../src/shem/internal/inspection.js"
import { callLine } from "../src/shem/cli/calls.js"
import { runWithChildren, type Spawn } from "./children.js"
import { capturedPromise as run, checked, type Captured } from "./cli-capture.js"
import { anonRequest } from "./anon.js"
import { deliverInput, enveloped, rpcRequest } from "./golem-oplog.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const app = join(root, "dist", "test", "cli-app-without-provider.js")
const memoryApp = join(root, "dist", "test", "cli-app.js")
const dir = tempDir(join(root, ".cli-history-test-"))
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))

const expect = (got: Captured, want: { code: number; out?: ReadonlyArray<string>; err?: RegExp }, what: string) => {
  assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
  if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
  if (want.err !== undefined) assert.match(got.err.join("\n"), want.err, `${what}: stderr`)
}
const env = (more: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? "", ...more })
const c0 = '{"start":0}'
const k0 = 'arg:{"start":0}'

// ---------------------------------------------------------------- an oplog, as golem agent oplog --format json prints it

let index = 0
const doc = (entry: Record<string, unknown>) => ({ $type: "agent.oplog", index: ++index, attribution: { type: "Agent" }, entry })
const time = (s: number) => `2026-12-17T10:00:${String(s).padStart(2, "0")}.000Z`
const input = deliverInput
const log = (s: number, line: Record<string, unknown>) => doc({ type: "Log", timestamp: time(s), level: "Stdout", context: "", message: `${eventLog(line as never)}\n`, traceContext: null })
/** An actor agent's snapshot (shem-golem's `State`, its `host` the actor's `HostSnapshot` as JSON). */
const snapshotOf = (state: unknown, turn: number) => ({ type: "Json", data: { key: k0, host: JSON.stringify({ node: { state, children: {} }, outgoing: {}, incoming: {}, turn }), timers: [] } })
const saved = (s: number, state: unknown, turn: number) => [
  doc({ type: "AgentInvocationStarted", timestamp: time(s), invocation: { type: "SaveSnapshot" }, walletPin: {} }),
  doc({ type: "AgentInvocationFinished", timestamp: time(s), result: { type: "SaveSnapshot", snapshot: snapshotOf(state, turn) }, consumedFuel: 0, componentRevision: 0 })
]
const deliver = (s: number, wire: unknown, idem: string) => doc({ type: "AgentInvocationStarted", timestamp: time(s),
  invocation: { type: "AgentMethodInvocation", idempotencyKey: idem, methodName: "deliver", functionInput: input(wire), traceId: "t", traceStates: [], invocationContext: [] }, walletPin: {} })
const finished = (s: number) => doc({ type: "AgentInvocationFinished", timestamp: time(s), methodName: "deliver", result: { type: "AgentMethod", output: { graph: {}, value: { kind: "tuple", value: { elements: [] } } } }, consumedFuel: 1, componentRevision: 0 })
const replyTo = { kind: "client", id: '{"inbox":"i-1"}' }
const ev = (s: number, wire: string, more: Record<string, unknown>) => log(s, { at: time(s), actor: "counter", key: k0, wire, ...more })
/** A counter's oplog: created, `add by:=2` (the end handed to its caller's inbox), `next`, a turn whose snapshot Golem
 *  left out, and a `next` from a deployment before the event lines (no `shem-event`). */
const counterOplog = () => {
  index = 0
  const add = { t: "invoke", handle: "c-1", method: "add", argument: { by: 2 }, key: k0, replyTo }
  const next = { t: "invoke", handle: "c-2", method: "next", argument: null, key: k0, replyTo }
  const more = { t: "invoke", handle: "c-3", method: "add", argument: { by: 5 }, key: k0, replyTo }
  const older = { t: "invoke", handle: "c-4", method: "next", argument: null, key: k0, replyTo }
  return [
    doc({ type: "Create", timestamp: time(0), agentId: { componentId: "x", agentId: `ShemCounter("${k0}")` }, ownerKind: "component-agent", agentMode: "durable", componentRevision: 0, env: {}, createdBy: "a", environmentId: "e", componentSize: 1, initialTotalLinearMemorySize: 1, initialActivePlugins: [], localAgentConfig: [], instanceId: "i" }),
    deliver(1, { t: "init", argument: { start: 0 } }, "k-0"), ev(1, "init", {}), finished(1), ...saved(1, { n: 0 }, 0),
    deliver(2, add, "k-1"), ev(2, "invoke", { method: "add", handle: "c-1" }), ev(2, "end", { handle: "c-1", end: "result" }),
    doc({ type: "Start", timestamp: time(2), parentStartIndex: null, functionName: "golem::rpc::wasm-rpc::invoke", invocationId: null, observationalOwner: null,
      request: rpcRequest("ShemInbox(\"i-1\")", "finish", { value: JSON.stringify({ t: "end", handle: "c-1", exit: { _tag: "Success", value: 2 }, toCaller: true }), holder: JSON.stringify({ name: "ShemCounter(\"x\")" }) }),
      durableFunctionType: { type: "WriteRemote" }, spanStarted: null, denial: null }),
    finished(2), ...saved(2, { n: 2 }, 1),
    deliver(3, next, "k-2"), ev(3, "invoke", { method: "next", handle: "c-2" }), ev(3, "end", { handle: "c-2", end: "result" }), finished(3), ...saved(3, { n: 3 }, 2),
    deliver(4, more, "k-3"), ev(4, "invoke", { method: "add", handle: "c-3" }), finished(4),
    doc({ type: "AgentInvocationStarted", timestamp: time(4), invocation: { type: "SaveSnapshot" }, walletPin: {} }),
    doc({ type: "Omitted", entryType: "AgentInvocationFinished", timestamp: time(4), size: 2_000_000 }),
    deliver(5, older, "k-4"), finished(5),
    doc({ type: "Snapshot", timestamp: time(5), data: snapshotOf({ n: 9 }, 4), filesystemSnapshot: null })
  ]
}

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
  // ---------------------------------------------------------------- HI1 in process: memory and SQLite keep none
  {
    expect(await shem(["history", "counter", c0, "--app", memoryApp]), { code: 5, out: [],
      err: /^\{"error":"ShemProvider.memory keeps no history of an actor's turns, only its latest snapshot","unsupported":"history","instead":"shem inspect"\}\nshem: ShemProvider.memory keeps no history of an actor's turns, only its latest snapshot; see shem inspect$/ }, "memory, the module's own")
    expect(await shem(["history", "counter", c0, "--app", app, "--provider", "memory"]), { code: 5, err: /ShemProvider.memory keeps no history/ }, "memory, chosen")
    // (a store with an actor in it: the command refuses before opening it, so not a byte of it changes)
    const db = join(dir, "store.db")
    expect(await shem(["call", "counter", c0, "add", "by:=2", "--app", app, "--provider", `sqlite:${db}`]), { code: 0, out: ["2"] }, "a counter kept in the store")
    const files = [db, `${db}-wal`, `${db}-shm`].filter(existsSync)
    const before = files.map((f) => createHash("sha256").update(readFileSync(f)).digest("hex"))
    expect(await shem(["history", "counter", c0, "--app", app, "--provider", `sqlite:${db}`]), { code: 5, out: [], err: /shem: ShemProvider.persistent keeps no history of an actor's turns, only its latest snapshot; see shem inspect/ }, "SQLite")
    assert.deepEqual(files.map((f) => createHash("sha256").update(readFileSync(f)).digest("hex")), before, "the store, unchanged")
    assert.deepEqual([db, `${db}-wal`, `${db}-shm`].filter(existsSync), files, "no file added")
    expect(await shem(["history", "counter", c0, "--app", app, "--provider", `sqlite:${join(dir, "none.db")}`]), { code: 5 }, "SQLite, no store yet")
    assert.ok(!existsSync(join(dir, "none.db")), "no store made")
    expect(await shem(["call", "counter", c0, "next", "--app", app, "--provider", `sqlite:${db}`]), { code: 0, out: ["3"] }, "the counter answers as before")
    const json = await run(["history", "counter", c0, "--app", memoryApp, "--json"])
    expect(json, { code: 5, out: [] }, "--json")
    assert.deepEqual(json.err.map((l) => JSON.parse(l).kind ?? "Unsupported"), ["Unsupported", "unsupported"])
  }
  ok("HI1 in process on memory and SQLite the command exits 5 with the reason on stderr (Unsupported, then a shem: line naming shem inspect); a store chosen with --provider is not opened: not a byte changes, and the actor answers as before")
  // ---------------------------------------------------------------- HI2 the route on Http.handler
  {
    const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
    const counter = Actor.implement(Counter)({ state: Schema.Number, on: { start: ({ argument: { start } }) => ({ state: start }) }, methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) } })
    const onMemory = (options?: { inspection?: Http.Verifier }) => Effect.runPromise(Effect.gen(function* () {
      const ctx = yield* Layer.buildWithScope(ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory)), yield* Scope.make())
      return yield* Effect.provide((options === undefined ? Http.handler(Counter) : Http.handler(Counter, options)) as Effect.Effect<Http.Handler, never, any>, ctx)
    }) as never) as Promise<Http.Handler>
    const path = "http://x/counter/arg:%7B%22start%22:5%7D/history"
    const off = await (await onMemory())(anonRequest(path))
    assert.deepEqual([off.status, await off.json()], [403, { error: "inspection is not enabled on this server" }])
    assert.equal((await (await onMemory({ inspection: () => Effect.succeed(false) }))(anonRequest(path))).status, 401)
    const on = await onMemory({ inspection: Http.bearer({ token: "t" }) })
    const auth = { authorization: "Bearer t" }
    assert.equal((await on(new Request("http://x/nope/arg:1/history", { headers: auth }))).status, 404)
    assert.equal((await on(new Request("http://x/counter/arg:%22x%22/history", { headers: auth }))).status, 400, "a key its constructor refuses")
    assert.equal(await (await on(new Request("http://x/counter/arg:%7B%22start%22:5%7D/next", { method: "POST" }))).text(), "6")
    const r = await on(new Request(`${path}?limit=5&after=1`, { headers: auth }))
    assert.deepEqual([r.status, r.headers.get("cache-control")], [501, "no-store"])
    assert.deepEqual(await r.json(), { error: "ShemProvider.memory keeps no history of an actor's turns, only its latest snapshot", unsupported: "history", instead: "shem inspect" })
    assert.equal(await (await on(new Request("http://x/counter/arg:%7B%22start%22:5%7D/next", { method: "POST" }))).text(), "7", "the actor, as before")
    // (a POST to .../history is still a call, of a method of that name: none here)
    assert.equal((await on(new Request(path, { method: "POST" }))).status, 404)
  }
  ok("HI2 GET /<actor>/<key>/history on Http.handler is 403 without a verifier, 401 when it refuses; then 404 an unknown actor, 400 a key its constructor refuses, else 501 no-store with error, unsupported history and instead shem inspect; reading changes nothing")
  // ---------------------------------------------------------------- HI3 the command over --url
  {
    const answers: Record<string, { status: number; body: string }> = {
      "/memory": { status: 501, body: JSON.stringify({ error: "ShemProvider.persistent keeps no history of an actor's turns, only its latest snapshot", unsupported: "history", instead: "shem inspect" }) },
      "/golem": { status: 501, body: JSON.stringify({ error: "Golem's router does not read its agents' oplogs", unsupported: "history", instead: "shem history <actor> <key> --golem (the actor's agent's oplog, through golem agent oplog)" }) },
      "/missing": { status: 404, body: JSON.stringify({ error: `no actor "counter" with key "${k0}"` }) },
      "/served": { status: 200, body: JSON.stringify({ actor: "counter", key: k0, turns: [
        { turn: 1, at: time(2), input: { wire: "invoke", method: "add", handle: "c-1", argument: { by: 2 } }, sent: [{ to: "external", wire: "end", handle: "c-1", end: { result: 2 } }], state: { n: 2 } },
        { turn: 2, at: time(3), input: { wire: "invoke", method: "next", handle: "c-2", argument: null }, sent: [], state: { n: 3 } }], next: 2, starts: "oplog entry 9 (Snapshot)" }) },
      "/older": { status: 405, body: JSON.stringify({ error: "use POST /<actor>/<key>/<method>" }) },
      "/off": { status: 403, body: JSON.stringify({ error: "inspection is not enabled on this server" }) },
      "/refused": { status: 401, body: JSON.stringify({ error: "the request is not verified" }) }
    }
    const asked: Array<string> = []
    const server = createServer((req, res) => {
      asked.push(req.url ?? "")
      const a = answers[`/${(req.url ?? "").split("/")[1]!}`]!
      res.writeHead(a.status, { "content-type": "application/json", ...(a.status === 501 ? { "cache-control": "no-store" } : {}) }).end(a.body)
    })
    await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      expect(await run(["history", "counter", c0, "--url", `${base}/memory`, "--limit", "5", "--after", "2"]), { code: 5, out: [], err: /"unsupported":"history".*\nshem: ShemProvider.persistent keeps no history.*; see shem inspect$/ }, "a store's 501")
      assert.match(asked.at(-1)!, /^\/memory\/counter\/[^/]+\/history\?limit=5&after=2$/, "the route asked, with the page")
      expect(await run(["history", "counter", c0, "--url", `${base}/golem`]), { code: 5, err: /see shem history <actor> <key> --golem/ }, "Golem's 501")
      expect(await run(["history", "counter", c0, "--url", `${base}/missing`]), { code: 2, err: /no actor \\"counter\\" with key/ }, "an actor never created")
      const served = await run(["history", "counter", c0, "--url", `${base}/served`])
      expect(served, { code: 0, out: [`turn 1  ${time(2)}  invoke add {"by":2}`, "  -> end {\"result\":2}", "  state {\"n\":2}", `turn 2  ${time(3)}  invoke next null`, "  state {\"n\":3}"],
        err: /note: counter arg:\{"start":0\}'s log starts at oplog entry 9 \(Snapshot\).*\n.*more: shem history counter 'arg:\{"start":0\}' --after 2/ }, "a router that keeps a history (Golem's): its page, as text")
      const servedJson = await run(["history", "counter", c0, "--url", `${base}/served`, "--json"])
      expect(servedJson, { code: 0 }, "--json")
      assert.deepEqual(JSON.parse(servedJson.out.join("\n")).turns.map((t: { input: { method: string } }) => t.input.method), ["add", "next"])
      expect(await run(["history", "counter", c0, "--url", `${base}/older`]), { code: 5, err: /older Shem/ }, "a Shem 405")
      expect(await run(["history", "counter", c0, "--url", `${base}/off`]), { code: 4, err: /inspection is not enabled on this server/ }, "403")
      expect(await run(["history", "counter", c0, "--url", `${base}/refused`]), { code: 4 }, "401")
    } finally {
      server.close()
    }
    expect(await run(["history", "counter", c0, "--url", base.replace(/:\d+$/, ":9")]), { code: 3, err: /cannot reach|lost/ }, "nothing listening")
    // (shem serve: its inspection on, bound to loopback; its store keeps no history)
    const ports = join(dir, "serve.ports.json")
    spawn(process.execPath, [bin, "serve", "--app", app, "--provider", `sqlite:${join(dir, "served.db")}`, "--port", "0", "--ports-file", ports], { cwd: root, env: env() })
    for (const until = Date.now() + 30_000; !existsSync(ports); await sleep(20)) if (Date.now() > until) throw new Error("serve did not start")
    const url = (JSON.parse(readFileSync(ports, "utf8")) as { url: string }).url.replace("0.0.0.0", "127.0.0.1")
    expect(await shem(["call", "counter", c0, "next", "--url", url]), { code: 0, out: ["1"] }, "a call")
    expect(await shem(["history", "counter", c0, "--url", url]), { code: 5, out: [], err: /ShemProvider.persistent keeps no history.*\nshem: .*see shem inspect/ }, "over serve")
    expect(await shem(["history", "nope", c0, "--url", url]), { code: 2, err: /no actor \\"nope\\"/ }, "an unknown actor, by the route")
    expect(await shem(["call", "counter", c0, "next", "--url", url]), { code: 0, out: ["2"] }, "the counter, as before")
  }
  ok("HI3 over --url a router's 200 (Golem's) prints its page (text: each turn, a note where the log starts after creation, a more: line; --json the document); a 501 exits 5 with its body and the reason (see what to use); a 404 for an actor never created exits 2; a Shem 405 exits 5; 403 and 401 exit 4; nothing listening exits 3; against shem serve on SQLite, 501 and exit 5, the actor unchanged")
  // ---------------------------------------------------------------- HI4 usage mistakes
  {
    const two = (r: Captured, what: string, err?: RegExp) => expect(r, { code: 2, out: [], ...(err === undefined ? {} : { err }) }, what)
    two(await run(["history", "fn/greet", "x", "--app", memoryApp]), "fn/greet", /function/)
    two(await run(["history", "nope", c0, "--app", memoryApp]), "an unknown actor", /the application has: counter/)
    two(await run(["history", "counter", "{nope", "--app", memoryApp]), "a key that does not decode", /key/)
    two(await run(["history", "counter", '"x"', "--app", memoryApp]), "a key its constructor refuses", /does not match/)
    two(await run(["history", "counter", c0, "--limit", "0", "--app", memoryApp]), "--limit 0", /out of range/)
    two(await run(["history", "counter", c0, "--limit", "1001", "--app", memoryApp]), "--limit 1001", /out of range/)
    two(await run(["history", "counter", c0, "--after", "-1", "--app", memoryApp]), "--after -1")
    two(await run(["history", "counter", c0, "--raw", "--app", memoryApp]), "--raw without --golem", /--golem/)
    two(await run(["history", "counter", c0, "--golem", "--url", "http://127.0.0.1:9"]), "--golem with --url", /give one of them/)
    two(await run(["history", "counter", c0, "--golem", "--raw", "--json"]), "--raw with --json", /give one of them/)
    two(await run(["history", "counter", "--golem"]), "no key")
    two(await run(["history", "counter", c0, "more", "--app", memoryApp]), "a third word", /golem agent oplog's flags go after --/)
    two(await run(["history", "counter", c0, "--app", memoryApp, "--", "-E", "local"]), "words after -- without --golem", /--golem/)
  }
  ok("HI4 fn/greet, an unknown actor, a key that does not decode or that its constructor refuses, --limit 0 or 1001, --after -1, --raw without --golem or with --json, --golem with --url, no key, a third word and words after -- without --golem each exit 2")
  // ---------------------------------------------------------------- HI5 --golem, over a stand-in golem: turns, states, sent
  const fake = tempDir(join(dir, "bin-"))
  const oplog = counterOplog()
  writeFileSync(join(dir, "oplog.txt"), oplog.map((d) => JSON.stringify(d)).join("\n") + "\n")
  writeFileSync(join(fake, "golem"), `#!/bin/sh
echo "$@" > ${JSON.stringify(join(dir, "golem-args.txt"))}
case "$3" in
  *missing*) echo "error: Agent not found" >&2; exit 1;;
  *broken*) echo "error: cannot connect to the server" >&2; exit 1;;
esac
cat ${JSON.stringify(join(dir, "oplog.txt"))}
`)
  chmodSync(join(fake, "golem"), 0o755)
  const PATH = `${fake}:${process.env.PATH ?? ""}`
  const golemJson = async (more: ReadonlyArray<string> = []) => {
    const r = await shem(["history", "counter", c0, "--golem", "--json", ...more], { PATH }, dir)
    expect(r, { code: 0 }, `--golem --json ${more.join(" ")}`)
    return JSON.parse(r.out.join("\n")) as { actor: string; key: string; turns: Array<{ turn: number; at: string; input: Record<string, unknown>; sent: Array<Record<string, unknown>>; state?: unknown }>; next: number | null; starts?: string }
  }
  {
    const h = await golemJson(["--", "-E", "local"])
    assert.equal(readFileSync(join(dir, "golem-args.txt"), "utf8").trim(), `agent oplog ShemCounter("arg:{\\"start\\":0}") --format json -E local`)
    assert.deepEqual([h.actor, h.key, h.next, h.starts], ["counter", k0, null, "creation"])
    assert.deepEqual(h.turns.map((t) => [t.turn, t.input.wire, t.input.method ?? null, t.input.argument ?? null]),
      [[1, "init", null, { start: 0 }], [2, "invoke", "add", { by: 2 }], [3, "invoke", "next", null], [4, "invoke", "add", { by: 5 }], [5, "invoke", "next", null]], "each call's input, in order")
    assert.deepEqual(h.turns.slice(0, 3).map((t) => t.state), [{ n: 0 }, { n: 2 }, { n: 3 }], "the state after each")
    assert.deepEqual(h.turns[1]!.sent, [{ to: "external", wire: "end", handle: "c-1", end: { result: 2 } }], "add's end, its value from the inbox's call")
    assert.deepEqual(h.turns[2]!.sent, [{ to: "external", wire: "end", handle: "c-2", end: "result" }], "next's end, its tag from the log line")
    assert.equal(h.turns[1]!.at, time(2))
    assert.equal(h.turns[1]!.input.handle, "c-1")
    // (criterion 2: a snapshot Golem left out)
    assert.deepEqual(h.turns[3]!.state, { omitted: 2_000_000 })
    // (a deployment before the event lines: its deliver's wire is the turn; the state from a Snapshot entry)
    assert.deepEqual(h.turns[4]!.state, { n: 9 })
    const text = await shem(["history", "counter", c0, "--golem"], { PATH }, dir)
    expect(text, { code: 0 }, "--golem, as text")
    assert.deepEqual(text.out.slice(0, 7), [
      `turn 1  ${time(1)}  init {"start":0}`, "  state {\"n\":0}",
      `turn 2  ${time(2)}  invoke add {"by":2}`, "  -> end {\"result\":2}", "  state {\"n\":2}",
      `turn 3  ${time(3)}  invoke next null`, "  -> end result"])
  }
  ok("HI5 --golem reads the actor's agent's oplog (golem agent oplog <ShemCounter(key)> --format json, the words after -- passed on): after add by:=2 then next, the turns list each input (method, argument) in order and the state after each; an end sent to its caller with its value where the oplog holds it; exit 0")
  ok("HI6 a turn whose snapshot body Golem left out shows {\"omitted\": <bytes>}, not an error; a deliver with no event line (an older deployment) is a turn of its own")
  // ---------------------------------------------------------------- HI7 paging, --raw
  {
    const all = (await golemJson()).turns
    const pages: Array<Array<number>> = []
    let after = 0
    for (let n = 0; n < 10; n++) {
      const p = await golemJson(["--limit", "2", "--after", String(after)])
      pages.push(p.turns.map((t) => t.turn))
      if (p.next === null) break
      after = p.next
    }
    assert.deepEqual(pages, [[1, 2], [3, 4], [5]], "pages of two")
    assert.deepEqual(pages.flat(), all.map((t) => t.turn), "no turn repeated or skipped")
    const textPage = await shem(["history", "counter", c0, "--golem", "--limit", "1"], { PATH }, dir)
    expect(textPage, { code: 0, err: /more: shem history counter 'arg:\{"start":0\}' --after 1/ }, "a text page says where the next starts")
    const raw = await shem(["history", "counter", c0, "--golem", "--raw"], { PATH }, dir)
    expect(raw, { code: 0 }, "--raw")
    assert.deepEqual(raw.out.map((l) => JSON.parse(l)), oplog, "Golem's entries, unmapped")
    const rawPage = await shem(["history", "counter", c0, "--golem", "--raw", "--after", "3", "--limit", "2"], { PATH }, dir)
    assert.deepEqual(rawPage.out.map((l) => (JSON.parse(l) as { index: number }).index), [4, 5])
  }
  ok("HI7 --limit and --after page by turn, no turn repeated or skipped (next names the turn to page after, null on the last); --raw prints Golem's entries unmapped (--after an index, --limit entries)")
  // ---------------------------------------------------------------- HI8 golem's failures; the mapping's edges
  {
    expect(await shem(["history", "counter", '"missing"', "--golem"], { PATH }, dir), { code: 2, err: /Agent not found\n\{"error":"no actor \\"counter\\" with key \\"arg:.*missing/ }, "an agent Golem does not have")
    expect(await shem(["history", "counter", '"broken"', "--golem"], { PATH }, dir), { code: 3, err: /cannot connect to the server\nshem: golem agent oplog .* exited 1/ }, "golem failing")
    expect(await shem(["history", "counter", c0, "--golem"], { PATH: "/nonexistent" }, dir), { code: 3, err: /golem is not installed/ }, "no golem")
    // (documents split anywhere, text between them skipped; an oplog that starts after creation says so)
    const text = `Selected environment local\n${JSON.stringify(oplog[0])}\n  ${JSON.stringify(oplog[1], null, 2)}\nnoise {not json\n`
    assert.equal(jsonDocuments(text).length, 2)
    assert.deepEqual(oplogDocuments(text).map((d) => d.index), [1, 2])
    const later = historyOfOplog(oplogDocuments(oplog.slice(5).map((d) => JSON.stringify(d)).join("")))
    assert.match(later.starts!, /^oplog entry 6 \(/)
    // (an invocation input Golem left out: the turn shows its size)
    index = 100
    const omitted = historyOfOplog([doc({ type: "Omitted", entryType: "AgentInvocationStarted", timestamp: time(1), size: 3_000_000 }), finished(1)] as never)
    assert.deepEqual(omitted.turns.map((t) => [t.turn, t.input]), [[1, { omitted: 3_000_000 }]])
    assert.deepEqual(turnText(omitted.turns[0]!), [`turn 1  ${time(1)}  (omitted, 3000000 bytes)`])
  }
  // ---------------------------------------------------------------- HI10 Golem's host oplog API: the same turns
  {
    const at = (iso: string) => ({ seconds: BigInt(Math.floor(Date.parse(iso) / 1000)), nanoseconds: (Date.parse(iso) % 1000) * 1_000_000 })
    const bytes = (x: unknown) => new TextEncoder().encode(JSON.stringify(x))
    const kebab = (t: string) => t.replace(/[A-Z]/g, (c, i) => (i === 0 ? "" : "-") + c.toLowerCase())
    // (each entry as Golem's host gives it: `{ tag, val }`, WIT datetimes, snapshot bytes; an omitted body does not occur)
    const hostOf = (e: Record<string, any>): { tag: string; val?: unknown } => {
      const timestamp = at(e.timestamp)
      switch (e.type) {
        case "AgentInvocationStarted": return { tag: "agent-invocation-started", val: { timestamp, walletPin: {}, invocation: e.invocation.type === "AgentMethodInvocation"
          ? { tag: "agent-method-invocation", val: { idempotencyKey: e.invocation.idempotencyKey, methodName: e.invocation.methodName, functionInput: e.invocation.functionInput, traceId: "t", traceStates: [], invocationContext: [] } }
          : { tag: kebab(e.invocation.type) } } }
        case "AgentInvocationFinished": return { tag: "agent-invocation-finished", val: { timestamp, consumedFuel: 0n, componentRevision: 0n, methodName: e.methodName,
          result: e.result.type === "SaveSnapshot" ? { tag: "save-snapshot", val: { snapshot: { data: bytes(e.result.snapshot.data), mimeType: "application/json" } } } : { tag: "agent-method", val: {} } } }
        case "Log": return { tag: "log", val: { timestamp, level: { tag: "stdout" }, context: "", message: e.message } }
        case "Start": return { tag: "start", val: { timestamp, functionName: e.functionName, request: e.request, durableFunctionType: { tag: "write-remote" } } }
        case "Snapshot": return { tag: "snapshot", val: { timestamp, data: { data: bytes(e.data.data), mimeType: "application/json" } } }
        default: return { tag: kebab(e.type), val: { timestamp } }
      }
    }
    const json = counterOplog().filter((d) => d.entry.type !== "Omitted")
    const viaHost = historyOfOplog(json.map((d) => oplogDocumentOfHost(d.index, hostOf(d.entry as Record<string, any>))))
    const viaCli = historyOfOplog(json as never)
    assert.deepEqual(viaHost, viaCli, "the same history from either")
    assert.deepEqual(viaHost.turns.map((t) => [t.input.method ?? t.input.wire, t.state ?? null]),
      [["init", { n: 0 }], ["add", { n: 2 }], ["next", { n: 3 }], ["add", null], ["next", { n: 9 }]])
    assert.equal(viaHost.starts, "creation")
  }
  ok("HI10 an oplog as Golem's host oplog API gives it ({tag, val} entries, WIT datetimes, snapshot bytes), as Golem's router reads it, maps to the same turns as golem agent oplog's JSON")
  // ---------------------------------------------------------------- HI11 Golem's REST oplog API: the same turns
  {
    // (each entry as a page of Golem's REST API gives it: included, its entry as the CLI prints it; omitted, described)
    const restOf = (d: { index: number; attribution: unknown; entry: Record<string, any> }): unknown => d.entry.type === "Omitted"
      ? { type: "Omitted", oplogIndex: d.index, attribution: d.attribution, timestamp: d.entry.timestamp, entryType: d.entry.entryType, size: d.entry.size, componentRevision: 0 }
      : { type: "Included", oplogIndex: d.index, attribution: d.attribution, entry: d.entry }
    const docs = counterOplog()
    const viaRest = historyOfOplog(docs.map(restOf).map((x) => oplogDocumentOfRest(x)!))
    assert.deepEqual(viaRest, historyOfOplog(docs as never), "the same history, an omitted entry included")
    assert.deepEqual(docs.map(restOf).map((x) => oplogDocumentOfRest(x)), docs.map(({ index, entry }) => ({ index, entry })), "each entry as the CLI prints it")
    assert.equal(oplogDocumentOfRest({ type: "Other", oplogIndex: 1 }), undefined, "an item of no known kind")
    assert.equal(oplogDocumentOfRest({ type: "Included", entry: {} }), undefined, "an item with no index")
  }
  ok("HI11 an oplog as Golem's REST API pages it (Included and Omitted items), as Golem's router reads it for GET /<actor>/<key>/history, maps to the same turns as golem agent oplog's JSON")
  // ---------------------------------------------------------------- HI12 calls queued in Golem's invocation queue (ticket 67)
  {
    const queued = (s: number, wire: unknown, idem?: string) => doc({ type: "PendingAgentInvocation", timestamp: time(s),
      invocation: { type: "AgentMethodInvocation", ...(idem === undefined ? {} : { idempotencyKey: idem }), methodName: "shem-counter.{deliver}", functionInput: input(wire), traceId: "t", traceStates: [], invocationContext: [] } })
    const started = (s: number, wire: unknown, idem?: string) => doc({ type: "AgentInvocationStarted", timestamp: time(s),
      invocation: { type: "AgentMethodInvocation", ...(idem === undefined ? {} : { idempotencyKey: idem }), methodName: "deliver", functionInput: input(wire), traceId: "t", traceStates: [], invocationContext: [] }, walletPin: {} })
    const trigger = (h: string, key: string) => ({ t: "invoke", handle: h, method: "add", argument: { by: 1 }, key, replyTo: { kind: "void" } })
    const a = trigger("wt-a", "ka"), c = trigger("wt-c", "kc"), e = trigger("wt-e", "ke"), f = trigger("wt-f", "kf")
    const b = { t: "invoke", handle: "h-b", method: "next", argument: null, key: "kb", replyTo }
    const long = "arg:" + JSON.stringify({ start: "x".repeat(300) })
    const d = trigger("wt-d", "kd")
    let omittedQueued: { index: number } = undefined as never
    const docs = [
      doc({ type: "Create", timestamp: time(0) }),
      queued(1, a, "ga"), queued(2, b, "gb"), queued(3, c, "gc"), queued(4, { t: "~keyed", key: long, wire: JSON.stringify(d) }, "gd"), queued(5, e),
      doc({ type: "PendingAgentInvocation", timestamp: time(6), invocation: { type: "ManualUpdate", targetRevision: 2 } }),
      omittedQueued = doc({ type: "Omitted", entryType: "PendingAgentInvocation", timestamp: time(7), size: 3_000_000 }),
      started(8, a, "ga"), finished(8),
      doc({ type: "CancelPendingInvocation", timestamp: time(9), idempotencyKey: "gc" }),
      started(10, e), finished(10),
      queued(11, f, "gf")
    ]
    const want = [{ wire: b, at: time(2) }, { wire: d, at: time(4), key: long }, { omitted: 3_000_000, at: time(7), index: omittedQueued.index }, { wire: f, at: time(11) }]
    assert.deepEqual(queuedOfOplog(docs as never), want, "queued: not started (by Golem's key, or the wire where none), not cancelled; an update not listed, an omitted entry listed by its oplog index (HI15)")
    // (as Golem's REST API pages it, which Golem's router reads)
    const viaRest = docs.map((x) => oplogDocumentOfRest({ type: "Included", oplogIndex: x.index, attribution: x.attribution, entry: x.entry })!)
    assert.deepEqual(queuedOfOplog(viaRest), want, "the same through the REST API's items")
    // (as the router lists them: a trigger is a kept call, a request a caller waits on is not)
    const listed = queuedOfOplog(docs as never).flatMap((q) => { if (!("wire" in q)) return []; const k = keptCall({ kind: "actor", actor: "counter", key: q.key ?? k0 }, q.wire as never, undefined, Date.parse(q.at)); return k === undefined ? [] : [k] })
    assert.deepEqual(listed, [
      { kind: "triggered", target: { actor: "counter", key: long, method: "add" }, handle: "wt-d", status: "pending", idempotencyKey: "kd", submitted: time(4) },
      { kind: "triggered", target: { actor: "counter", key: k0, method: "add" }, handle: "wt-f", status: "pending", idempotencyKey: "kf", submitted: time(11) }
    ])
    const allStarted = [...docs, started(12, f, "gf"), started(13, b, "gb"), started(14, d, "gd")]
    assert.deepEqual(queuedOfOplog(allStarted as never), [want[2]], "each started: none queued by key; the omitted entry, which no start can be matched to (G59), stays")
    assert.deepEqual(queuedCallsOfOplog(allStarted as never, "counter", `ShemCounter("${k0}")`, k0, 0), [], "Golem counting none pending: none listed (HI15)")
  }
  ok("HI12 an actor agent's queued calls from its oplog (Golem's router, GET /?calls): each deliver queued and not yet started (by Golem's idempotency key, else by its wire) nor cancelled, with when it was queued and a ~keyed wire's actor key; listed as triggered calls with their idempotency keys, a request a caller waits on left out; the same through the REST API's items")
  // ---------------------------------------------------------------- HI13 a body of a protocol the reader does not know
  {
    index = 0
    const add = { t: "invoke", handle: "c-1", method: "add", argument: { by: 2 }, key: k0, replyTo }
    const next = { t: "invoke", handle: "c-2", method: "next", argument: null, key: k0, replyTo }
    const end = JSON.stringify({ t: "end", handle: "c-2", exit: { _tag: "Success", value: 3 }, toCaller: true })
    const p4 = (s: number, wire: unknown, idem: string) => doc({ type: "AgentInvocationStarted", timestamp: time(s),
      invocation: { type: "AgentMethodInvocation", idempotencyKey: idem, methodName: "deliver", functionInput: input(wire, 4), traceId: "t", traceStates: [], invocationContext: [] }, walletPin: {} })
    const docs = [
      doc({ type: "Create", timestamp: time(0) }),
      deliver(1, { t: "init", argument: { start: 0 } }, "k-0"), finished(1),
      p4(2, add, "k-1"), finished(2),
      deliver(3, next, "k-2"),
      doc({ type: "Start", timestamp: time(3), functionName: "golem::rpc::wasm-rpc::invoke", request: rpcRequest("ShemInbox(\"i-1\")", "finish", { value: end, holder: "{}" }, 4) }),
      finished(3)
    ]
    const h = historyOfOplog(docs as never)
    assert.deepEqual(h.turns.map((t) => [t.input, t.sent]), [
      [{ wire: "init", argument: { start: 0 } }, []],
      [{ unread: "protocol 4, unread" }, []],
      [{ wire: "invoke", method: "next", handle: "c-2", argument: null }, [{ to: "ShemInbox(\"i-1\")", unread: "protocol 4, unread" }]]
    ], "a protocol-4 deliver and a protocol-4 finish: each named unread, neither skipped nor read as protocol 5")
    assert.deepEqual(h.turns.flatMap(turnText).filter((l) => l.includes("unread")).map((l) => l.replace(/^turn \d+ +\S+ +/, "")), ["(protocol 4, unread)", "  -> ShemInbox(\"i-1\") (protocol 4, unread)"])
    assert.deepEqual(oplogEvents(docs as never, "counter", k0).map((e) => [e.wire, e.method ?? e.unread ?? null]),
      [["init", null], ["unread", "protocol 4, unread"], ["invoke", "next"], ["unread", "protocol 4, unread"]], "shem events --golem: the same, named")
  }
  ok("HI13 a deliver, or a host call's finish, whose envelope names a protocol the reader does not know (4) is a named entry in the history and in shem events --golem (protocol 4, unread), never skipped and never read as the known protocol (5)")
  // ---------------------------------------------------------------- HI14 a queued call of a protocol the reader does not know
  {
    index = 0
    const trigger = { t: "invoke", handle: "wt-a", method: "add", argument: { by: 1 }, key: "ka", replyTo: { kind: "void" } }
    const queued = (s: number, wire: unknown, idem: string, p: number) => doc({ type: "PendingAgentInvocation", timestamp: time(s),
      invocation: { type: "AgentMethodInvocation", idempotencyKey: idem, methodName: "deliver", functionInput: input(wire, p), traceId: "t", traceStates: [], invocationContext: [] } })
    const agent = `ShemCounter("${k0}")`
    const docs = [doc({ type: "Create", timestamp: time(0) }), queued(1, trigger, "g-5", 5), queued(2, trigger, "g-4", 4)]
    const listed = queuedCallsOfOplog(docs as never, "counter", agent, k0)
    assert.deepEqual(listed, [
      { kind: "triggered", target: { actor: "counter", key: k0, method: "add" }, handle: "wt-a", status: "pending", idempotencyKey: "ka", submitted: time(1) },
      { kind: "unread", target: { agent, actor: "counter", key: k0 }, handle: "g-4", status: "pending", unread: "protocol 4, unread", submitted: time(2) }
    ], "GET /?calls: the protocol-4 call listed by its agent and Golem's key, unread, not skipped")
    // (in a listing scoped to the actor, and of its kind; once it starts, by Golem's key, no longer listed)
    const page = callPageFrom(listed, { scope: { actor: "counter", key: k0 }, state: "pending", kinds: ["unread"], limit: 10 })
    assert.deepEqual(page.calls.map((c) => c.handle), ["g-4"])
    const started = doc({ type: "AgentInvocationStarted", timestamp: time(3), invocation: { type: "AgentMethodInvocation", idempotencyKey: "g-4", methodName: "deliver", functionInput: input(trigger, 4), traceId: "t", traceStates: [], invocationContext: [] }, walletPin: {} })
    assert.deepEqual(queuedCallsOfOplog([...docs, started] as never, "counter", agent, k0).map((c) => c.kind), ["triggered"])
    // (shem calls prints it as such)
    assert.equal(callLine(listed[1]!), `unread     pending   ${agent}  g-4  (protocol 4, unread)`)
  }
  ok("HI14 a queued call whose envelope names a protocol the reader does not know is listed (GET /?calls, shem calls) by its agent and Golem's idempotency key, unread with its reason, never skipped; scoped to its actor, and gone once it starts")
  // ---------------------------------------------------------------- HI15 a queued entry whose body Golem left out
  {
    index = 0
    const trigger = { t: "invoke", handle: "wt-a", method: "add", argument: { by: 1 }, key: "ka", replyTo: { kind: "void" } }
    const agent = `ShemCounter("${k0}")`
    const queued = (s: number) => doc({ type: "PendingAgentInvocation", timestamp: time(s),
      invocation: { type: "AgentMethodInvocation", idempotencyKey: "g-5", methodName: "deliver", functionInput: input(trigger), traceId: "t", traceStates: [], invocationContext: [] } })
    const omitted = (s: number) => doc({ type: "Omitted", entryType: "PendingAgentInvocation", timestamp: time(s), size: 3_000_000 })
    const docs = [doc({ type: "Create", timestamp: time(0) }), omitted(1), queued(2), omitted(3)]
    const unread = (i: number, s: number) => ({ kind: "unread", target: { agent, actor: "counter", key: k0 }, handle: String(i), status: "pending", unread: "body not recorded by Golem (3000000 bytes) (G59: its start can't be matched)", submitted: time(s) })
    const triggered = { kind: "triggered", target: { actor: "counter", key: k0, method: "add" }, handle: "wt-a", status: "pending", idempotencyKey: "ka", submitted: time(2) }
    // (Golem's count of pending invocations unknown: each listed; three pending: both; two: the newer only; one: none)
    assert.deepEqual(queuedCallsOfOplog(docs as never, "counter", agent, k0), [unread(2, 1), triggered, unread(4, 3)], "each listed, by its oplog index, unread")
    assert.deepEqual(queuedCallsOfOplog(docs as never, "counter", agent, k0, 3), [unread(2, 1), triggered, unread(4, 3)])
    assert.deepEqual(queuedCallsOfOplog(docs as never, "counter", agent, k0, 2), [triggered, unread(4, 3)], "the newest, as many as Golem's count leaves room for")
    assert.deepEqual(queuedCallsOfOplog(docs as never, "counter", agent, k0, 1), [triggered])
    assert.equal(callLine(queuedCallsOfOplog(docs as never, "counter", agent, k0)[0]!), `unread     pending   ${agent}  2  (body not recorded by Golem (3000000 bytes) (G59: its start can't be matched))`)
  }
  ok("HI15 a queued call whose body Golem left out (G59: no key, its start not matched) is listed unread by its oplog index, never skipped: while Golem's count of the agent's pending invocations leaves room for it beyond those the oplog shows by key, the newest first")
  // ---------------------------------------------------------------- HI16 Shem's own control wires (GOLEM_CONTROL_WIRES)
  {
    index = 0
    const agent = `ShemCounter("${k0}")`
    const next = { t: "invoke", handle: "c-2", method: "next", argument: null, key: k0, replyTo }
    const later = { t: "invoke", handle: "c-9", method: "add", argument: { by: 4 }, key: "k9", replyTo: { kind: "void" } }
    const tick = { t: "~tick", at: 1_797_645_693_326, p: 5 }
    const start = (s: number, functionName: string, request: unknown) => doc({ type: "Start", timestamp: time(s), functionName, request })
    const pendingTick = (s: number, idem: string) => doc({ type: "PendingAgentInvocation", timestamp: time(s),
      invocation: { type: "AgentMethodInvocation", idempotencyKey: idem, methodName: "deliver", functionInput: input(tick), traceId: "t", traceStates: [], invocationContext: [] } })
    const docs = [
      doc({ type: "Create", timestamp: time(0) }),
      deliver(1, { t: "init", argument: { start: 0 } }, "k-0"), ev(1, "init", {}), finished(1),
      // (a call that ends, and its end kept: a wake-up scheduled to let it go, `~receipts`, and a waker's `~tick`; a
      // wire sent to be applied later, `~later`, shown as the wire it carries)
      deliver(2, next, "k-2"), ev(2, "invoke", { method: "next", handle: "c-2" }), ev(2, "end", { handle: "c-2", end: "result" }),
      start(2, "golem::rpc::wasm-rpc::schedule_invocation", rpcRequest(agent, "deliver", { wire: JSON.stringify({ t: "~receipts", p: 5 }) })),
      start(2, "golem::rpc::wasm-rpc::invoke", rpcRequest("ShemWaker(\"w\")", "deliver", { wire: JSON.stringify(tick) })),
      start(2, "golem::rpc::wasm-rpc::invoke", rpcRequest("ShemCounter(\"k9\")", "deliver", { wire: JSON.stringify({ t: "~later", at: 9, wire: JSON.stringify(later), p: 5 }) })),
      finished(2),
      // (the wake-ups: no turn; the timer a tick fires, a turn of its own, from its event line)
      deliver(3, { t: "~receipts", p: 5 }, "k-3"), finished(3),
      deliver(4, tick, "k-4"), ev(4, "invoke", { method: "add", handle: "tm-1" }), finished(4),
      deliver(5, { t: "~keyed", key: k0, wire: JSON.stringify(tick) }, "k-5"), finished(5),
      pendingTick(6, "g-6"), pendingTick(7, "g-7"), doc({ type: "AgentInvocationStarted", timestamp: time(8), invocation: { type: "AgentMethodInvocation", idempotencyKey: "g-6", methodName: "deliver", functionInput: input(tick), traceId: "t", traceStates: [], invocationContext: [] }, walletPin: {} }), finished(8)
    ]
    const h = historyOfOplog(docs as never)
    assert.deepEqual(h.turns.map((t) => [t.input.wire, t.input.method ?? null, t.input.handle ?? null, t.sent.map((x) => [x.to, x.wire ?? x.unread, x.handle ?? null])]), [
      ["init", null, null, []],
      ["invoke", "next", "c-2", [["external", "end", "c-2"], ["ShemCounter(\"k9\")", "invoke", "c-9"]]],
      ["invoke", "add", "tm-1", []]
    ], "a history: no turn and no wire sent for a control wire; a ~later's wire sent as the wire it carries; the timer a tick fires a turn of its own")
    assert.ok(!h.turns.flatMap(turnText).some((l) => l.includes("unread")), "nothing read as unread")
    assert.deepEqual(oplogEvents(docs as never, "counter", k0).map((e) => [e.wire, e.method ?? null]), [["init", null], ["invoke", "next"], ["end", null], ["invoke", "add"]],
      "shem events --golem: no line for a control wire, as on Cluster and Cloudflare")
    // (queued: a wake-up is no call, listed by none, but one of the agent's pending invocations Golem counts)
    assert.deepEqual(queuedOfOplog(docs as never), [{ control: "~tick", at: time(7), golemKey: "g-7" }])
    assert.deepEqual(queuedCallsOfOplog(docs as never, "counter", agent, k0, 1), [], "GET /?calls lists no wake-up")
  }
  ok("HI16 Shem's own control wires (GOLEM_CONTROL_WIRES: a ~tick, ~receipts, a ~keyed ~tick) are no turn, no wire sent, no event and no listed call, as on Cluster and Cloudflare; never unread; a ~later's wire is shown sent as the wire it carries, and the timer a tick fires is a turn of its own")
  // ---------------------------------------------------------------- HI17 a queued trigger read by the provider first
  {
    index = 0
    // (Golem's keyed trigger, ticket 141: its reply-to a sink that answers no one, read by the provider as the trigger it
    // is; unread so, it is no call keptCall lists, as calls.mjs's golem-calls-queued found)
    const sink = { kind: "client", id: JSON.stringify({ sink: true, outside: 900_000 }) }
    const keyed = { t: "invoke", handle: "wt-k", method: "add", argument: { by: 1 }, key: "given", replyTo: sink }
    const queued = (s: number, wire: unknown, idem: string) => doc({ type: "PendingAgentInvocation", timestamp: time(s),
      invocation: { type: "AgentMethodInvocation", idempotencyKey: idem, methodName: "deliver", functionInput: input(wire, 5), traceId: "t", traceStates: [], invocationContext: [] } })
    const agent = `ShemCounter("${k0}")`
    const docs = [doc({ type: "Create", timestamp: time(0) }), queued(1, keyed, "g-1")]
    assert.deepEqual(queuedCallsOfOplog(docs as never, "counter", agent, k0), [], "unread by the provider: a reply-to that is a client's is no trigger")
    const asKept = (w: unknown) => ({ ...(w as object), replyTo: { kind: "void" } })
    assert.deepEqual(queuedCallsOfOplog(docs as never, "counter", agent, k0, undefined, asKept), [
      { kind: "triggered", target: { actor: "counter", key: k0, method: "add" }, handle: "wt-k", status: "pending", idempotencyKey: "given", submitted: time(1) }
    ], "read by the provider first: listed as the trigger it is, with the key its caller gave")
  }
  ok("HI17 a queued wire is read by the provider's asKept before keptCall lists it: Golem's keyed trigger, whose reply-to is a sink, is listed as triggered with its caller's key")
  ok("HI8 an agent Golem does not have exits 2 (no actor with that key), golem failing or missing exits 3 with its stderr and a shem: line; documents are read whatever surrounds them; an oplog that starts after creation says where; an omitted input shows its size")
  // ---------------------------------------------------------------- HI9 help
  {
    const help = await shem(["history", "--help"])
    expect(help, { code: 0 }, "--help")
    assert.match(help.out.join("\n"), /show an actor's turns/)
    assert.match(help.out.join("\n"), /--golem/)
    assert.match(help.out.join("\n"), /--raw/)
  }
  ok("HI9 shem history --help prints its help on stdout and exits 0")
}
await runWithChildren(main)
