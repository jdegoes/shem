// `shem cancel` (ticket 70): the command through `shem serve` (a waiting attachment ends interrupted; a stream's
// attachment keeps its elements), in process on SQLite and on memory, its refusals, exit codes, confirmation and
// --dry-run; and the route on `Http.handler` (its statuses, a receipt rebuilt with another method, a provider that
// cannot cancel) and `Invocation.cancel` in process and through `Http.provider`. Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Http, Invocation, Method, ShemProvider } from "../src/shem/index.js"
import { runWithChildren, type Spawn, spawnChild } from "./children.js"
import { capturedPromise as run, checked, type Captured } from "./cli-capture.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const cancelApp = join(root, "dist", "test", "cli-app-cancel.js")
const memoryApp = join(root, "dist", "test", "cli-app.js")
const dir = tempDir(join(root, ".cli-cancel-test-"))
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const ALREADY = "shem: the call had already ended; nothing was cancelled"
const INTERRUPTED = '{"cancelled":true,"end":{"interrupted":true}}'
const NOTHING = '{"cancelled":false,"end":{"interrupted":true}}'

const expect = (got: Captured, want: { code: number; out?: ReadonlyArray<string>; err?: RegExp | ReadonlyArray<string> }, what: string) => {
  assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
  if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
  if (Array.isArray(want.err)) assert.deepEqual(got.err, want.err, `${what}: stderr`)
  else if (want.err !== undefined) assert.match(got.err.join("\n"), want.err as RegExp, `${what}: stderr`)
}
/** bin/shem.mjs in a process of its own, to its end (its lines checked against `shem output-schema`). */
const shem = (args: ReadonlyArray<string>, env: Record<string, string> = {}) => new Promise<Captured>((done) => {
  const child = spawnChild(process.execPath, [bin, ...args], { cwd: root, env: { PATH: process.env.PATH ?? "", ...env } })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  child.stdin!.end()
  child.on("close", (code) => done(checked(args, { code: code ?? -1, out: lines(out), err: lines(err) })))
})
/** A long command (an attach) in a process of its own: what it has written so far, and its end. */
const background = (spawn: Spawn, args: ReadonlyArray<string>) => {
  const child = spawn(process.execPath, [bin, ...args], { cwd: root, env: { PATH: process.env.PATH ?? "" } })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  child.stdin!.end()
  const ended = new Promise<Captured>((done) => child.on("close", (code) => done(checked(args, { code: code ?? -1, out: lines(out), err: lines(err) }))))
  return { ended, out: () => lines(out) }
}
/** `shem serve` of the cancel module over its own store, once its ports file is there. */
const serving = async (spawn: Spawn, name: string) => {
  const ports = join(dir, `${name}.ports.json`)
  const child = spawn(process.execPath, [bin, "serve", "--app", cancelApp, "--port", "0", "--ports-file", ports], { cwd: root, env: { PATH: process.env.PATH ?? "", SHEM_CANCEL_DB: join(dir, `${name}.db`) } })
  let err = ""
  child.stderr!.on("data", (b) => { err += b })
  let exited = false
  child.on("close", () => { exited = true })
  for (const until = Date.now() + 30_000; !existsSync(ports) || !/\(Ctrl-C stops\)\n/.test(err); await sleep(20))
    if (exited || Date.now() > until) throw new Error(`serve did not start: ${err}`)
  const info = JSON.parse(readFileSync(ports, "utf8")) as { url: string }
  return { url: info.url.replace("0.0.0.0", "127.0.0.1"), stop: () => child.kill("SIGTERM") }
}
const file = (name: string, text: string) => { const f = join(dir, name); writeFileSync(f, text); return f }

// ---------------------------------------------------------------- in one process: Http.handler over memory
const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: { next: { result: Schema.Number }, fail: { result: Schema.Number, error: Schema.String }, hold: { result: Schema.Number }, drip: { emits: Schema.Number, result: Schema.String }, open: { result: Schema.Number } }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    fail: ({ fail }) => [fail("no")],
    hold: Method.implement(Counter.methods.hold)({}),
    drip: Method.implement(Counter.methods.drip)({ on: { start: ({ emit }) => [emit(1), emit(2)] } }),
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.hold).length + Object.keys(serving.drip).length)]
  }
})
/** An application on memory in this process: its handler, and Effect code run in its context. */
const onMemory = () => Effect.runPromise(Effect.gen(function* () {
  const scope = yield* Scope.make()
  const ctx = yield* Layer.buildWithScope(ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory)), scope)
  const handle = yield* Effect.provide(Http.handler(Counter) as Effect.Effect<Http.Handler, never, any>, ctx)
  const inCtx = <A>(e: Effect.Effect<A, unknown, any>) => Effect.runPromise(Effect.provide(e, ctx) as Effect.Effect<A>)
  return { handle, inCtx, close: () => Effect.runPromise(Scope.close(scope, Exit.void)) }
}).pipe(Effect.orDie) as never) as Promise<{ handle: Http.Handler; inCtx: <A>(e: Effect.Effect<A, unknown, any>) => Promise<A>; close: () => Promise<void> }>
const post = (handle: Http.Handler, path: string, body?: unknown, method = "POST") =>
  handle(new Request(`http://shem${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
const keyA = encodeURIComponent('arg:{"start":0}')

const main = async (spawn: Spawn) => {
  // ---------------------------------------------------------------- CANCEL1 a running call, an attachment waiting
  const served = await serving(spawn, "serve")
  const url = ["--url", served.url]
  const held = await shem(["submit", "counter", '{"start":0}', "hold", ...url])
  expect(held, { code: 0 }, "submit hold")
  const heldFile = file("held.json", held.out[0]!)
  const waiting = background(spawn, ["attach", `@${heldFile}`, ...url])
  await sleep(500)
  expect(await shem(["cancel", `@${heldFile}`, "--yes", ...url]), { code: 0, out: [INTERRUPTED], err: [] }, "cancel a running call")
  expect(await waiting.ended, { code: 1, out: [], err: ['{"interrupted":true}'] }, "the attachment that was waiting")
  ok("CANCEL1 a submitted call still running, cancelled with --yes: stdout {\"cancelled\":true,\"end\":{\"interrupted\":true}}, exit 0; an attachment that was waiting ends {\"interrupted\":true}, exit 1")

  // ---------------------------------------------------------------- CANCEL4 a second cancel
  expect(await shem(["cancel", `@${heldFile}`, "--yes", ...url]), { code: 0, out: [NOTHING], err: [ALREADY] }, "a second cancel")
  ok("CANCEL4 a second cancel of the same receipt answers cancelled: false with the end the first left, the stderr line, exit 0")

  // ---------------------------------------------------------------- CANCEL2 attach after a cancel, at once
  {
    const t0 = Date.now()
    expect(await shem(["attach", `@${heldFile}`, ...url]), { code: 1, out: [], err: ['{"interrupted":true}'] }, "attach after the cancel")
    assert.ok(Date.now() - t0 < 5000, "at once")
  }
  // (SQLite in process: one command submits, the next cancels, the next attaches)
  const env = { SHEM_CANCEL_DB: join(dir, "in-process.db") }
  // (the module reads its store's file from the process's environment: in process too)
  process.env.SHEM_CANCEL_DB = env.SHEM_CANCEL_DB
  const app = ["--app", cancelApp]
  const sub = await shem(["submit", "counter", '{"start":1}', "hold", ...app], env)
  expect(sub, { code: 0 }, "submit hold in process")
  expect(await shem(["cancel", sub.out[0]!, "--yes", ...app], env), { code: 0, out: [INTERRUPTED], err: [] }, "cancel in process on SQLite")
  expect(await shem(["attach", sub.out[0]!, ...app], env), { code: 1, out: [], err: ['{"interrupted":true}'] }, "attach in process on SQLite")
  ok("CANCEL2 after a cancel, shem attach of the receipt answers {\"interrupted\":true} at once, exit 1: through serve, and in process on SQLite (each command a process of its own over the store)")

  // ---------------------------------------------------------------- CANCEL3 a call that had ended
  const next = await shem(["submit", "counter", '{"start":5}', "next", ...url])
  const nextFile = file("next.json", next.out[0]!)
  expect(await shem(["attach", `@${nextFile}`, ...url]), { code: 0, out: ["6"] }, "next ended")
  const receipt = JSON.parse(next.out[0]!) as { handle: string }
  const route = await fetch(`${served.url}/counter/${encodeURIComponent('arg:{"start":5}')}/next/receipts/${receipt.handle}/cancel`, { method: "POST" })
  assert.equal(route.status, 200)
  assert.deepEqual(await route.json(), { cancelled: false, end: { result: 6 } })
  expect(await shem(["cancel", `@${nextFile}`, "--yes", ...url]), { code: 0, out: ['{"cancelled":false,"end":{"result":6}}'], err: [ALREADY] }, "cancel an ended call")
  expect(await shem(["attach", `@${nextFile}`, ...url]), { code: 0, out: ["6"] }, "attach still answers the result")
  const failed = await shem(["submit", "counter", '{"start":5}', "fail", ...url])
  expect(await shem(["attach", failed.out[0]!, ...url]), { code: 1 }, "fail ended")
  expect(await shem(["cancel", failed.out[0]!, "--yes", ...url]), { code: 0, out: ['{"cancelled":false,"end":{"error":"no"}}'], err: [ALREADY] }, "cancel a failed call")
  ok("CANCEL3 a call that ended with a result: the route answers 200 {cancelled: false, end: {result}}, cancel prints it with the stderr line, exit 0, and a later attach still answers the result; one that ended with an error prints its {error} end, exit 0")

  // ---------------------------------------------------------------- CANCEL5 a handle never submitted
  const never = JSON.stringify({ actor: { actor: "counter", key: 'arg:{"start":0}' }, method: "hold", handle: "c-never-submitted" })
  const routeNever = await fetch(`${served.url}/counter/${keyA}/hold/receipts/c-never-submitted/cancel`, { method: "POST" })
  assert.equal(routeNever.status, 200)
  assert.deepEqual(await routeNever.json(), { cancelled: false, end: { interrupted: true } })
  expect(await shem(["cancel", never, "--yes", ...url]), { code: 0, out: [NOTHING], err: [ALREADY] }, "a handle never submitted")
  const jq = spawnSync("sh", ["-c", `${JSON.stringify(process.execPath)} ${JSON.stringify(bin)} cancel '${never}' --yes --url ${served.url} 2>/dev/null | jq -e .cancelled`], { encoding: "utf8" })
  if (jq.error === undefined && spawnSync("sh", ["-c", "command -v jq"]).status === 0) assert.notEqual(jq.status, 0, "| jq -e .cancelled fails for it")
  ok("CANCEL5 a receipt whose handle was never submitted answers 200 {\"cancelled\":false,\"end\":{\"interrupted\":true}}, the stderr line, exit 0; | jq -e .cancelled exits non-zero for it")

  // ---------------------------------------------------------------- CANCEL6 a stream, after two elements
  const drip = await shem(["submit", "counter", '{"start":0}', "drip", ...url])
  const dripFile = file("drip.json", drip.out[0]!)
  const streaming = background(spawn, ["attach", `@${dripFile}`, ...url])
  for (const until = Date.now() + 10_000; streaming.out().length < 2; await sleep(20)) if (Date.now() > until) assert.fail(`the two elements never came: ${streaming.out().join("|")}`)
  expect(await shem(["cancel", `@${dripFile}`, "--yes", ...url]), { code: 0, out: [INTERRUPTED] }, "cancel the stream")
  expect(await streaming.ended, { code: 1, out: ['{"element":1}', '{"element":2}'], err: ['{"interrupted":true}'] }, "the stream's attachment")
  ok("CANCEL6 a streaming call cancelled after two elements: its attachment prints the two elements on stdout, then {\"interrupted\":true} on stderr, exit 1")

  // ---------------------------------------------------------------- CANCEL7 refusals
  const heldText = held.out[0]!
  for (const [args, err] of [
    [["cancel"], /^shem: Missing required argument: receipt/],
    [["cancel", "nope", "--yes"], /^shem: a receipt is JSON, @file or @-/],
    [["cancel", `@${file("bad.json", "{oops")}`, "--yes"], /^shem: the receipt read from .* is not JSON/],
    [["cancel", '{"handle":"h"}', "--yes"], /^shem: not a receipt/],
    [["cancel", "fn/greet", "--yes"], /^shem: fn\/greet: functions have no receipts/],
    [["cancel", heldText], /^shem: cancel interrupts a call: give --yes/],
    [["cancel", heldText, "--yes", "--dry-run"], /^shem: --dry-run sends nothing, and --yes confirms a cancel: give one of them$/]
  ] as const) {
    const got = await run([...args, ...url])
    expect(got, { code: 2, out: [], err }, args.join(" "))
    assert.ok(got.err.length === 1 || (args.length === 1 && got.err[1] === "shem: see 'shem cancel --help'"), `${args.join(" ")}: one line: ${got.err.join(" | ")}`)
  }
  const badKey = JSON.stringify({ actor: { actor: "counter", key: 'arg:{"start":"x"}' }, method: "hold", handle: "h" })
  expect(await run(["cancel", badKey, "--yes", ...url]), { code: 2, out: [], err: /^\{"error":"the key does not match the actor's constructor"/ }, "a key that does not decode (400)")
  expect(await run(["cancel", JSON.stringify({ actor: { actor: "countr", key: "null" }, method: "hold", handle: "h" }), "--yes", ...url]), { code: 2, out: [], err: ['{"error":"no actor \\"countr\\""}'] }, "no such actor (404)")
  expect(await run(["cancel", JSON.stringify({ actor: { actor: "counter", key: 'arg:{"start":0}' }, method: "hld", handle: "h" }), "--yes", ...url]), { code: 2, out: [], err: ['{"error":"counter has no method \\"hld\\""}'] }, "no such method (404)")
  expect(await run(["cancel", JSON.stringify({ actor: { actor: "countr", key: "null" }, method: "hold", handle: "h" }), "--yes", ...app], { env }), { code: 2, out: [], err: /^shem: no actor "countr" in the application: this application has: counter, fn\/greet; did you mean counter\?$/ }, "no such actor, with the module")
  ok("CANCEL7 refusals exit 2 with one line on stderr: no receipt (and effect/cli's pointer to --help), one that is not JSON or not a receipt, fn/<name>, no --yes off a terminal, --yes with --dry-run, a key that does not decode (400), no such actor or method (404; with the module, refused before sending)")

  // ---------------------------------------------------------------- CANCEL8, CANCEL9 statuses, --dry-run
  let requests = 0
  const answers: Record<string, { status: number; body: string }> = {
    "/unsupported": { status: 501, body: JSON.stringify({ error: "this server's provider cannot cancel a submitted call", unsupported: "cancel", instead: "attach and go away" }) },
    "/off": { status: 403, body: JSON.stringify({ error: "forbidden" }) },
    "/refused": { status: 401, body: JSON.stringify({ error: "the request is not verified" }) }
  }
  const fake = createServer((req, res) => {
    requests++
    const a = answers[`/${(req.url ?? "").split("/")[1]}`] ?? { status: 404, body: "{}" }
    res.writeHead(a.status, { "content-type": "application/json" }).end(a.body)
  })
  await new Promise<void>((go) => fake.listen(0, "127.0.0.1", go))
  const base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`
  try {
    expect(await run(["cancel", heldText, "--yes", "--url", "http://127.0.0.1:9"]), { code: 3, out: [] }, "unreachable")
    expect(await run(["cancel", heldText, "--yes", "--url", `${base}/off`]), { code: 4, out: [] }, "403")
    expect(await run(["cancel", heldText, "--yes", "--url", `${base}/refused`]), { code: 4, out: [] }, "401")
    expect(await run(["cancel", heldText, "--yes", "--url", `${base}/unsupported`]), { code: 5, out: [], err: /^\{"error":"this server's provider cannot cancel a submitted call".*\nshem: .* cannot cancel a submitted call here: attach and go away$/ }, "501")
    ok("CANCEL8 --url unreachable exits 3; a verifier's 401 or 403 exits 4; a provider's 501 exits 5 with its error and instead")
    const before = requests
    const dry = await run(["cancel", heldText, "--dry-run", "--url", `${base}/anything`])
    expect(dry, { code: 0, err: [] }, "--dry-run")
    const h = (JSON.parse(heldText) as { handle: string }).handle
    assert.deepEqual(dry.out, [JSON.stringify({ dryRun: true, route: `POST /counter/${keyA}/hold/receipts/${h}/cancel` })])
    assert.equal(requests, before, "--dry-run sends no request")
    ok("CANCEL9 --dry-run prints the route it would send ({\"dryRun\":true,\"route\":\"POST /counter/.../cancel\"}), sends no request (the test server saw none), exit 0")
  } finally {
    fake.close()
  }

  // ---------------------------------------------------------------- CANCEL10 memory, in process
  const mem = await shem(["submit", "counter", '{"start":0}', "next", "--app", memoryApp])
  expect(mem, { code: 0 }, "submit on memory")
  expect(await shem(["cancel", mem.out[0]!, "--yes", "--app", memoryApp]), { code: 0, out: [NOTHING], err: /^shem: note: this application is on ShemProvider\.memory, which keeps nothing past this process, so a call submitted by an earlier command ended with it; .*\nshem: the call had already ended; nothing was cancelled$/ }, "memory")
  ok("CANCEL10 in process on memory, a receipt from an earlier command answers cancelled: false, interrupted, exit 0, with the memory note on stderr")

  // ---------------------------------------------------------------- CANCEL11 confirmation on a terminal
  {
    const sub2 = await shem(["submit", "counter", '{"start":2}', "hold", ...app], env)
    const declined = await run(["cancel", sub2.out[0]!, ...app], { env, stdinIsTTY: true, stderrIsTTY: true, stdin: "n\n" })
    const h = (JSON.parse(sub2.out[0]!) as { handle: string }).handle
    expect(declined, { code: 2, out: [], err: [`cancel counter arg:{"start":2} hold ${h}? [y/N]`, "shem: not confirmed: nothing cancelled"] }, "declined")
    expect(await run(["cancel", sub2.out[0]!, ...app], { env, stdinIsTTY: true, stderrIsTTY: false, stdin: "y\n" }), { code: 2, err: /give --yes/ }, "stderr not a terminal")
    expect(await run(["cancel", sub2.out[0]!, ...app], { env, stdinIsTTY: true, stderrIsTTY: true, stdin: "y\n" }), { code: 0, out: [INTERRUPTED], err: [`cancel counter arg:{"start":2} hold ${h}? [y/N]`] }, "confirmed")
  }
  ok("CANCEL11 on a terminal (stdin and stderr) cancel asks cancel <actor> <key> <method> <handle>? [y/N] on stderr: n refuses (exit 2), y cancels; with stderr not a terminal it needs --yes")

  // ---------------------------------------------------------------- CANCEL12 the route on Http.handler, Invocation.cancel
  {
    const { handle, inCtx, close } = await onMemory()
    const c = Actor.client(Counter)({ start: 0 })
    const r = await inCtx(c.hold.submit())
    const waiting = inCtx(Effect.exit(Effect.flatMap(Invocation.attach(Counter)(r), (call) => call as Effect.Effect<number>)))
    await sleep(20)
    assert.equal(await inCtx(c.open()), 1, "the hold is open")
    // (a receipt rebuilt with another method: none of its invocations; the hold goes on)
    const other = await post(handle, `/counter/${keyA}/next/receipts/${encodeURIComponent(r.handle)}/cancel`)
    assert.equal(other.status, 200)
    assert.deepEqual(await other.json(), { cancelled: false, end: { interrupted: true } })
    assert.equal(await inCtx(c.open()), 1, "a receipt rebuilt with another method interrupts nothing")
    assert.deepEqual(await inCtx(Invocation.cancel(Counter)(r)), { cancelled: true, end: { interrupted: true } })
    assert.equal(await inCtx(c.open()), 0, "once cancel answers, the invocation has ended in the actor")
    const w = await waiting
    assert.ok(Exit.isFailure(w) && Exit.hasInterrupts(w), "the attachment waiting ends interrupted")
    const again = await inCtx(Effect.exit(Effect.flatMap(Invocation.attach(Counter)(r), (call) => call as Effect.Effect<number>)))
    assert.ok(Exit.isFailure(again) && Exit.hasInterrupts(again), "a later attach answers interrupted")
    assert.deepEqual(await inCtx(Invocation.cancel(Counter)(r)), { cancelled: false, end: { interrupted: true } })
    // (statuses: 405, 400, 404, 200 for an ended call's)
    assert.equal((await post(handle, `/counter/${keyA}/hold/receipts/x/cancel`, undefined, "GET")).status, 405)
    assert.equal((await post(handle, `/counter/${encodeURIComponent('arg:{"start":"x"}')}/hold/receipts/x/cancel`)).status, 400)
    assert.equal((await post(handle, `/counter/%E0%A4%A/hold/receipts/x/cancel`)).status, 400)
    assert.equal((await post(handle, `/countr/${keyA}/hold/receipts/x/cancel`)).status, 404)
    const noMethod = await post(handle, `/counter/${keyA}/hld/receipts/x/cancel`)
    assert.equal(noMethod.status, 404)
    assert.equal(((await noMethod.json()) as { unavailable?: { reason?: { _tag?: string } } }).unavailable?.reason?._tag, "NoSuchMethod")
    assert.equal((await post(handle, `/counter/${encodeURIComponent("create:none")}/hold/receipts/x/cancel`)).status, 404)
    const n = await inCtx(c.next.submit())
    assert.equal(await inCtx(Effect.flatMap(Invocation.attach(Counter)(n), (call) => call as Effect.Effect<number>)), 1)
    assert.deepEqual(await inCtx(Invocation.cancel(Counter)(n)), { cancelled: false, end: { result: 1 } })
    // (through Http.provider: the same answers, from the route)
    const scope = await Effect.runPromise(Scope.make())
    const client = await Effect.runPromise(Layer.buildWithScope(ShemProvider.remote({ actors: [Counter] }).pipe(
      Layer.provideMerge(Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never }))) as never, scope))
    const inClient = <A>(e: Effect.Effect<A, unknown, any>) => Effect.runPromise(Effect.provide(e, client) as Effect.Effect<A>)
    const viaHttp = await inClient(Actor.client(Counter)({ start: 7 }).hold.submit())
    await sleep(20)
    assert.deepEqual(await inClient(Invocation.cancel(Counter)(viaHttp)), { cancelled: true, end: { interrupted: true } })
    assert.deepEqual(await inClient(Invocation.cancel(Counter)(viaHttp)), { cancelled: false, end: { interrupted: true } })
    assert.deepEqual(await inClient(Invocation.cancel(Counter)(n)), { cancelled: false, end: { result: 1 } })
    await Effect.runPromise(Scope.close(scope, Exit.void))
    await close()
  }
  {
    // (a provider without cancel: 501)
    const scope = await Effect.runPromise(Scope.make())
    const ctx = await Effect.runPromise(Layer.buildWithScope(ShemProvider.host(counter).pipe(Layer.provideMerge(Layer.effect(ShemProvider.ShemProvider,
      Effect.map(Effect.service(ShemProvider.ShemProvider), (p) => ({ ...p, cancel: undefined }))).pipe(Layer.provide(ShemProvider.memory)))) as never, scope))
    const handle = await Effect.runPromise(Effect.provide(Http.handler(Counter) as Effect.Effect<Http.Handler, never, any>, ctx) as Effect.Effect<Http.Handler>)
    const r = await post(handle, `/counter/${keyA}/hold/receipts/x/cancel`)
    assert.equal(r.status, 501)
    assert.equal(((await r.json()) as { unsupported?: string }).unsupported, "cancel")
    await Effect.runPromise(Scope.close(scope, Exit.void))
  }
  ok("CANCEL12 Http.handler's cancel route and Invocation.cancel, in process on memory and through Http.provider: a running call cancelled (an attachment waiting ends interrupted, the actor serves it no more, a later attach answers interrupted), again cancelled: false; a receipt rebuilt with another method interrupts nothing; an ended call's result; 405, 400, 404 (with NoSuchMethod), and 501 where the provider cannot cancel")

  // ---------------------------------------------------------------- CANCEL13 help
  const help = await run(["cancel", "--help"])
  expect(help, { code: 0, err: [] }, "cancel --help")
  const text = help.out.join("\n")
  for (const want of ["interrupt a submitted call; print how it ended", "shem cancel [flags] <receipt>", "receipt string    the receipt submit printed: a JSON word, @file or @-",
    "--yes        cancel without asking (needed when not on a terminal)", "--dry-run    check the receipt and print the request; send nothing",
    "--app module", "--url base", "--header, -H 'Name: value'", "shem cancel @r.json --yes | jq -e .cancelled"]) assert.ok(text.includes(want), `help says ${want}`)
  assert.match((await run(["--help"])).out.join("\n"), /\n\s+cancel\s/, "shem --help lists cancel")
  ok("CANCEL13 shem cancel --help matches the sketch (description, usage, the receipt, --yes, --dry-run, the inherited flags, the examples with | jq -e .cancelled); shem --help lists cancel")
  served.stop()
}
await runWithChildren(main)
