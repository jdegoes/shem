// `shem timers cancel` and timed triggers' references (ticket 71): `trigger --at` prints the reference (the 202's
// body, its id in Shem-Timer); a pending timer cancelled through `shem serve` never runs, past its time and across a
// restart; one fired, one cancelled before and one never made answer false; the refusals, exit codes, confirmation,
// --dry-run and the memory note; `shem calls` lists each timer's reference (piped to cancel), `shem inspect` its id;
// the routes on `Http.handler` (statuses, a provider that cannot cancel) and `triggerAt`'s reference with
// `Invocation.cancelTimer` in process, through `Http.provider`, and for a composite's in-process timer. Each check prints
// `ok - <name>`.
//
// No step races the clock (ticket 143). A `shem` process is killed past `PROCESS_MS`, and Effect code run in process
// (`inCtx`) fails past `STEP_MS`, failing its check by name; so k steps in a row end within k times their bound or
// fail, and steps run together count once. A timer that must still be pending when it is cancelled, and is then waited
// past, is due two steps ahead: its triggers run together, then its cancels together. A timer cancelled but never
// waited for is due an hour ahead. A firing is waited for until one step's bound past its time: it is one call on the
// provider, no more work than one step.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Fn, Http, Invocation, ShemProvider } from "../src/shem/index.js"
import { runWithChildren, type Spawn, spawnChild } from "./children.js"
import { capturedPromise as run, checked, type Captured } from "./cli-capture.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const timersApp = join(root, "dist", "test", "cli-app-timers.js")
const memoryApp = join(root, "dist", "test", "cli-app.js")
const dir = tempDir(join(root, ".cli-timers-test-"))
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const PROCESS_MS = 30_000
const STEP_MS = 10_000
/** Waits until `ok()` holds, failing with `what` once `ms` past `at` (a time). */
const until = async (what: string, at: number, ms: number, ok: () => boolean | Promise<boolean>) => {
  while (!(await ok())) {
    if (Date.now() > at + ms) assert.fail(`${what}, ${ms} ms past its time`)
    await sleep(50)
  }
}
const NOT_PENDING = "shem: the timer was not pending (it fired, was cancelled before, or never existed); nothing was cancelled"
const TRUE = '{"cancelled":true}'
const FALSE = '{"cancelled":false}'
const keyA = encodeURIComponent('arg:{"start":0}')
const inSeconds = (s: number) => new Date(Date.now() + s * 1000).toISOString()

const expect = (got: Captured, want: { code: number; out?: ReadonlyArray<string>; err?: RegExp | ReadonlyArray<string> }, what: string) => {
  assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
  if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
  if (Array.isArray(want.err)) assert.deepEqual(got.err, want.err, `${what}: stderr`)
  else if (want.err !== undefined) assert.match(got.err.join("\n"), want.err as RegExp, `${what}: stderr`)
}
/** bin/shem.mjs in a process of its own, to its end (its lines checked against `shem output-schema`). */
const shem = (args: ReadonlyArray<string>, env: Record<string, string> = {}, stdin = "") => new Promise<Captured>((done) => {
  const child = spawnChild(process.execPath, [bin, ...args], { cwd: root, env: { PATH: process.env.PATH ?? "", ...env } })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  child.stdin!.end(stdin)
  const bound = setTimeout(() => { err += `\n(killed: still running after ${PROCESS_MS} ms)`; child.kill("SIGKILL") }, PROCESS_MS)
  child.on("close", (code) => { clearTimeout(bound); done(checked(args, { code: code ?? -1, out: lines(out), err: lines(err) })) })
})
const logFile = join(dir, "reminded.log")
const reminded = () => existsSync(logFile) ? lines(readFileSync(logFile, "utf8")) : []
/** `shem serve` of the timers module over a store, once its ports file is there. */
const serving = async (spawn: Spawn, name: string, db: string) => {
  const ports = join(dir, `${name}.ports.json`)
  const child = spawn(process.execPath, [bin, "serve", "--app", timersApp, "--port", "0", "--ports-file", ports], { cwd: root, env: { PATH: process.env.PATH ?? "", SHEM_TIMERS_DB: db, SHEM_TIMERS_LOG: logFile } })
  let err = ""
  child.stderr!.on("data", (b) => { err += b })
  let exited = false
  const closed = new Promise<void>((go) => child.on("close", () => { exited = true; go() }))
  for (const until = Date.now() + 30_000; !existsSync(ports) || !/\(Ctrl-C stops\)\n/.test(err); await sleep(20))
    if (exited || Date.now() > until) throw new Error(`serve did not start: ${err}`)
  const info = JSON.parse(readFileSync(ports, "utf8")) as { url: string }
  writeFileSync(ports, "")
  return { url: info.url.replace("0.0.0.0", "127.0.0.1"), stop: async () => { child.kill("SIGTERM"); await closed } }
}
const file = (name: string, text: string) => { const f = join(dir, name); writeFileSync(f, text); return f }

// ---------------------------------------------------------------- in one process: Http.handler over memory
const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { add: { argument: { by: Schema.Number }, result: Schema.Number }, get: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: { add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }), get: ({ state, succeed }) => [succeed(state)] }
})
const Remind = Fn.define("remind", { argument: { to: Schema.String }, result: Schema.String })
const memoryRuns: Array<string> = []
const remind = Fn.implement(Remind)(({ to }) => Effect.sync(() => { memoryRuns.push(to); return to }))
/** An application on memory in this process: its handler, and Effect code run in its context. */
const onMemory = (withoutCancel = false) => Effect.runPromise(Effect.gen(function* () {
  const scope = yield* Scope.make()
  const provider = withoutCancel
    ? Layer.effect(ShemProvider.ShemProvider, Effect.map(Effect.service(ShemProvider.ShemProvider), (p) => ({ ...p, cancelTimer: undefined }))).pipe(Layer.provide(ShemProvider.memory))
    : ShemProvider.memory
  const ctx = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(counter), remind).pipe(Layer.provideMerge(provider)), scope)
  const handle = yield* Effect.provide(Http.handler(Counter, Remind) as Effect.Effect<Http.Handler, never, any>, ctx)
  const inCtx = <A>(e: Effect.Effect<A, unknown, any>) => Effect.runPromise(Effect.provide(Effect.timeout(e, `${STEP_MS} millis`), ctx) as Effect.Effect<A>)
  return { handle, inCtx, close: () => Effect.runPromise(Scope.close(scope, Exit.void)) }
}).pipe(Effect.orDie) as never) as Promise<{ handle: Http.Handler; inCtx: <A>(e: Effect.Effect<A, unknown, any>) => Promise<A>; close: () => Promise<void> }>
const post = (handle: Http.Handler, path: string, headers: Record<string, string> = {}, body?: unknown, method = "POST") =>
  handle(new Request(`http://shem${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))

const main = async (spawn: Spawn) => {
  const db = join(dir, "serve.db")
  let served = await serving(spawn, "serve", db)
  let url = ["--url", served.url]

  // ---------------------------------------------------------------- TIMERS1 trigger --at prints the reference
  const far = inSeconds(3600)
  const t1 = await shem(["trigger", "counter", '{"start":0}', "add", "by:=5", "--at", far, ...url])
  expect(t1, { code: 0, err: [] }, "trigger --at")
  const ref1 = JSON.parse(t1.out[0]!) as { actor: { actor: string; key: string }; method: string; timer: string }
  assert.deepEqual({ ...ref1, timer: "" }, { actor: { actor: "counter", key: 'arg:{"start":0}' }, method: "add", timer: "" }, "an actor method's reference")
  assert.match(ref1.timer, /^t-[0-9a-f-]{36}$/, "an opaque, unguessable id")
  const fn1 = await shem(["trigger", "fn/remind", "to=ops", "--at", far, ...url])
  expect(fn1, { code: 0, err: [] }, "trigger fn --at")
  const fnRef1 = JSON.parse(fn1.out[0]!) as { function: string; timer: string }
  assert.equal(fnRef1.function, "remind")
  assert.match(fnRef1.timer, /^t-/)
  const raw = await fetch(`${served.url}/counter/${keyA}/add`, { method: "POST", headers: { "content-type": "application/json", prefer: "respond-async", "trigger-at": far, "idempotency-key": "k-same" }, body: '{"by":1}' })
  assert.equal(raw.status, 202)
  const body = await raw.json() as { timer: string }
  assert.equal(raw.headers.get("shem-timer"), body.timer, "Shem-Timer carries the body's id")
  assert.equal(raw.headers.get("preference-applied"), "respond-async")
  assert.equal(raw.headers.get("trigger-at"), new Date(far).toISOString())
  const raw2 = await fetch(`${served.url}/counter/${keyA}/add`, { method: "POST", headers: { "content-type": "application/json", prefer: "respond-async", "trigger-at": far, "idempotency-key": "k-same" }, body: '{"by":1}' })
  assert.notEqual(raw2.headers.get("shem-timer"), body.timer, "the same idempotency key twice makes two timers, two ids")
  ok("TIMERS1 shem trigger <target> --at prints the timer reference ({\"actor\":...,\"method\":...,\"timer\":\"t-...\"}, {\"function\":...,\"timer\":...}); the 202 carries Shem-Timer with the same id, Preference-Applied and Trigger-At; the id is not the idempotency key")

  // ---------------------------------------------------------------- TIMERS2 trigger without --at
  expect(await shem(["trigger", "counter", '{"start":9}', "add", "by:=1", ...url]), { code: 0, out: ["null"], err: [] }, "trigger now")
  const now = await fetch(`${served.url}/counter/${keyA}/add`, { method: "POST", headers: { "content-type": "application/json", prefer: "respond-async" }, body: '{"by":0}' })
  assert.equal(now.status, 202)
  assert.equal(await now.text(), "null")
  assert.equal(now.headers.get("shem-timer"), null, "no Shem-Timer")
  ok("TIMERS2 shem trigger without --at still prints null, and its 202 carries no Shem-Timer")

  // ---------------------------------------------------------------- TIMERS11 listed by shem calls, shown by inspect
  {
    // (the function's timers in a listing of all; an actor's with its actor in scope, decision 391)
    type Timed = { calls: Array<{ timer?: { timer: string }; at?: string; idempotencyKey?: string }>; actorTimers?: string }
    const listed = await shem(["calls", "--kind", "timed", "--json", ...url])
    expect(listed, { code: 0 }, "calls --kind timed")
    const wide = JSON.parse(listed.out[0]!) as Timed
    assert.ok(!wide.calls.some((c) => c.timer?.timer === ref1.timer || c.timer?.timer === body.timer) && typeof wide.actorTimers === "string", "a listing of all leaves an actor's timers out, and says so")
    const one = await shem(["calls", "counter", '{"start":0}', "--kind", "timed", "--json", ...url])
    expect(one, { code: 0 }, "calls counter <key> --kind timed")
    const calls = [...wide.calls, ...(JSON.parse(one.out[0]!) as Timed).calls]
    for (const id of [ref1.timer, fnRef1.timer, body.timer]) assert.ok(calls.some((c) => c.timer?.timer === id && c.at !== undefined && c.idempotencyKey !== undefined), `${id} listed with its reference, due time and key`)
    const text = await shem(["calls", "fn/remind", ...url])
    assert.ok(text.out.some((l) => l.endsWith(`timer ${fnRef1.timer}`)), `the text line ends with the timer's id: ${text.out.join(" | ")}`)
    const inspected = await shem(["inspect", "counter", '{"start":0}', "--json", ...url])
    const timers = (JSON.parse(inspected.out[0]!) as { timers: Array<{ timer?: string }> }).timers
    assert.ok(timers.some((t) => t.timer === ref1.timer), "inspect shows the timer's id")
    // (a timer whose reference was lost: found by calls, piped to cancel)
    const found = calls.find((c) => c.timer?.timer === body.timer)!.timer!
    expect(await shem(["timers", "cancel", "@-", "--yes", ...url], {}, JSON.stringify(found)), { code: 0, out: [TRUE], err: [] }, "cancel @- from calls")
    const after = JSON.parse((await shem(["calls", "counter", '{"start":0}', "--kind", "timed", "--json", ...url])).out[0]!) as { calls: Array<{ timer?: { timer: string } }> }
    assert.ok(!after.calls.some((c) => c.timer?.timer === body.timer), "a cancelled timer leaves the listing")
  }
  ok("TIMERS11 shem calls lists each pending timer with its reference, due time and idempotency key (--json; the text line ends with timer <id>), inspect shows its id, and a reference read from calls --json cancels through @-; a cancelled one leaves the listing")

  // ---------------------------------------------------------------- TIMERS3 a pending timer cancelled never runs, across a restart
  {
    // (two processes ahead: the triggers run together, then the cancels together)
    const soon = inSeconds((2 * PROCESS_MS) / 1000)
    const [a, f, keep] = await Promise.all([
      shem(["trigger", "counter", '{"start":100}', "add", "by:=1", "--at", soon, ...url]),
      shem(["trigger", "fn/remind", "to=cancelled", "--at", soon, ...url]),
      shem(["trigger", "fn/remind", "to=kept", "--at", soon, ...url])
    ])
    expect(keep, { code: 0 }, "a timer left to fire")
    const [ca, cf] = await Promise.all([
      shem(["timers", "cancel", a.out[0]!, "--yes", ...url]),
      shem(["timers", "cancel", `@${file("f.json", f.out[0]!)}`, "--yes", ...url])
    ])
    expect(ca, { code: 0, out: [TRUE], err: [] }, "cancel the actor's")
    expect(cf, { code: 0, out: [TRUE], err: [] }, "cancel the function's")
    assert.ok(Date.now() < Date.parse(soon), "the cancels ended before the time")
    await served.stop()
    served = await serving(spawn, "serve2", db)
    url = ["--url", served.url]
    await until("the timer left alone did not run", Date.parse(soon), PROCESS_MS, () => reminded().includes("kept"))
    expect(await shem(["call", "counter", '{"start":100}', "get", ...url]), { code: 0, out: ["100"] }, "the actor's call never ran")
    assert.deepEqual(reminded(), ["kept"], "the function's cancelled call never ran; the other did")
    // (a second cancel of a cancelled timer, and a cancel after the restart)
    expect(await shem(["timers", "cancel", a.out[0]!, "--yes", ...url]), { code: 0, out: [FALSE], err: [NOT_PENDING] }, "a second cancel")
  }
  ok("TIMERS3 a pending timer, an actor method's and a function's, cancelled with --yes prints {\"cancelled\":true}, exit 0, and its call never runs, past its time and across a restart of shem serve over its SQLite store (a timer left alone runs); a second cancel answers {\"cancelled\":false}")

  // ---------------------------------------------------------------- TIMERS4 a timer that fired
  {
    const soon = inSeconds(1)
    const a = await shem(["trigger", "counter", '{"start":200}', "add", "by:=7", "--at", soon, ...url])
    const f = await shem(["trigger", "fn/remind", "to=fired", "--at", soon, ...url])
    await until("a timer did not fire", Date.parse(soon), PROCESS_MS, async () => reminded().includes("fired") && (await shem(["call", "counter", '{"start":200}', "get", ...url])).out[0] === "207")
    expect(await shem(["timers", "cancel", a.out[0]!, "--yes", ...url]), { code: 0, out: [FALSE], err: [NOT_PENDING] }, "cancel a fired actor timer")
    expect(await shem(["timers", "cancel", f.out[0]!, "--yes", ...url]), { code: 0, out: [FALSE], err: [NOT_PENDING] }, "cancel a fired function timer")
    expect(await shem(["call", "counter", '{"start":200}', "get", ...url]), { code: 0, out: ["207"] }, "its effect stands")
    assert.ok(reminded().includes("fired"), "the function ran")
  }
  ok("TIMERS4 a timer that has fired: cancel prints {\"cancelled\":false} and the stderr note, exit 0, and the call's effect stands")

  // ---------------------------------------------------------------- TIMERS6 an id never made
  {
    const never = JSON.stringify({ actor: { actor: "counter", key: 'arg:{"start":0}' }, method: "add", timer: "t-never-made" })
    expect(await shem(["timers", "cancel", never, "--yes", ...url]), { code: 0, out: [FALSE], err: [NOT_PENDING] }, "an id never made")
    expect(await shem(["timers", "cancel", JSON.stringify({ function: "remind", timer: "t-never" }), "--yes", ...url]), { code: 0, out: [FALSE] }, "a function's id never made")
    // (a reference to another method of the actor: not that timer)
    expect(await shem(["timers", "cancel", JSON.stringify({ ...ref1, method: "get" }), "--yes", ...url]), { code: 0, out: [FALSE] }, "another method's")
    expect(await shem(["timers", "cancel", t1.out[0]!, "--yes", ...url]), { code: 0, out: [TRUE] }, "the far one is still pending, untouched by the rest")
  }
  ok("TIMERS6 an id never made answers {\"cancelled\":false}, exit 0 (an actor's and a function's); a reference naming another method finds no timer and leaves it pending")

  // ---------------------------------------------------------------- TIMERS7 refusals
  const heldText = fn1.out[0]!
  for (const [args, err] of [
    [["timers", "cancel"], /^shem: Missing required argument: timer/],
    [["timers", "cancel", "nope", "--yes"], /^shem: a timer reference is JSON, @file or @-/],
    [["timers", "cancel", `@${file("bad.json", "{oops")}`, "--yes"], /^shem: the timer reference read from .* is not JSON/],
    [["timers", "cancel", '{"handle":"h"}', "--yes"], /^shem: not a timer reference/],
    [["timers", "cancel", heldText], /^shem: timers cancel drops a timed call: give --yes/],
    [["timers", "cancel", heldText, "--yes", "--dry-run"], /^shem: --dry-run sends nothing, and --yes confirms a cancel: give one of them$/],
    [["timers"], /^shem: timers needs a subcommand: shem timers cancel <timer>/]
  ] as const) {
    const got = await run([...args, ...url])
    expect(got, { code: 2, out: [], err }, args.join(" "))
  }
  const badKey = JSON.stringify({ actor: { actor: "counter", key: 'arg:{"start":"x"}' }, method: "add", timer: "t-x" })
  expect(await run(["timers", "cancel", badKey, "--yes", ...url]), { code: 2, out: [], err: /^\{"error":"the key does not match the actor's constructor"/ }, "a key that does not decode (400)")
  expect(await run(["timers", "cancel", JSON.stringify({ actor: { actor: "countr", key: "null" }, method: "add", timer: "t-x" }), "--yes", ...url]), { code: 2, out: [], err: ['{"error":"no actor \\"countr\\""}'] }, "no such actor (404)")
  expect(await run(["timers", "cancel", JSON.stringify({ actor: { actor: "counter", key: 'arg:{"start":0}' }, method: "ad", timer: "t-x" }), "--yes", ...url]), { code: 2, out: [], err: ['{"error":"counter has no method \\"ad\\""}'] }, "no such method (404)")
  expect(await run(["timers", "cancel", JSON.stringify({ function: "remnd", timer: "t-x" }), "--yes", ...url]), { code: 2, out: [], err: ['{"error":"no function \\"remnd\\""}'] }, "no such function (404)")
  const appEnv = { SHEM_TIMERS_DB: join(dir, "in-process.db"), SHEM_TIMERS_LOG: logFile }
  process.env.SHEM_TIMERS_DB = appEnv.SHEM_TIMERS_DB
  process.env.SHEM_TIMERS_LOG = logFile
  const app = ["--app", timersApp]
  expect(await run(["timers", "cancel", JSON.stringify({ function: "remnd", timer: "t-x" }), "--yes", ...app], { env: appEnv }), { code: 2, out: [], err: /^shem: no function "remnd" in the application: this application has: counter, fn\/remind; did you mean fn\/remind\?$/ }, "no such function, with the module")
  ok("TIMERS7 refusals exit 2: no reference, one that is not JSON or not a timer reference, no --yes off a terminal, --yes with --dry-run, timers without a subcommand, a key that does not decode (400), no such actor, method or function (404; with the module, refused before sending)")

  // ---------------------------------------------------------------- TIMERS8, TIMERS9 statuses, --dry-run
  let requests = 0
  const answers: Record<string, { status: number; body: string }> = {
    "/unsupported": { status: 501, body: JSON.stringify({ error: "this server's provider cannot cancel a timed trigger", unsupported: "timers cancel", instead: "check in the method" }) },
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
    expect(await run(["timers", "cancel", heldText, "--yes", "--url", "http://127.0.0.1:9"]), { code: 3, out: [] }, "unreachable")
    expect(await run(["timers", "cancel", heldText, "--yes", "--url", `${base}/off`]), { code: 4, out: [] }, "403")
    expect(await run(["timers", "cancel", heldText, "--yes", "--url", `${base}/refused`]), { code: 4, out: [] }, "401")
    expect(await run(["timers", "cancel", heldText, "--yes", "--url", `${base}/unsupported`]), { code: 5, out: [], err: /^\{"error":"this server's provider cannot cancel a timed trigger".*\nshem: .* cannot cancel a timed trigger here: check in the method$/ }, "501")
    ok("TIMERS8 --url unreachable exits 3; a verifier's 401 or 403 exits 4; a provider's 501 exits 5 with its error and instead")
    const before = requests
    const dry = await run(["timers", "cancel", heldText, "--dry-run", "--url", `${base}/anything`])
    expect(dry, { code: 0, err: [] }, "--dry-run")
    assert.deepEqual(dry.out, [JSON.stringify({ dryRun: true, route: `POST /fn/remind/timers/${fnRef1.timer}/cancel` })])
    const dryActor = await run(["timers", "cancel", t1.out[0]!, "--dry-run", "--url", `${base}/anything`])
    assert.deepEqual(dryActor.out, [JSON.stringify({ dryRun: true, route: `POST /counter/${keyA}/add/timers/${ref1.timer}/cancel` })])
    assert.equal(requests, before, "--dry-run sends no request")
    ok("TIMERS9 --dry-run prints the route it would send (POST /fn/<name>/timers/<id>/cancel, POST /<actor>/<key>/<method>/timers/<id>/cancel), sends no request, exit 0")
  } finally {
    fake.close()
  }

  // ---------------------------------------------------------------- TIMERS10 memory, in process; SQLite in process
  {
    const mem = await shem(["trigger", "counter", '{"start":0}', "add", "by:=1", "--at", inSeconds(3600), "--app", memoryApp])
    expect(mem, { code: 0 }, "trigger --at on memory")
    expect(await shem(["timers", "cancel", mem.out[0]!, "--yes", "--app", memoryApp]), { code: 0, out: [FALSE], err: /^shem: note: this application is on ShemProvider\.memory, which keeps nothing past this process, so a timer set by an earlier command ended with it; .*\nshem: the timer was not pending/ }, "memory")
    // (SQLite in process: one command sets the timer, the next cancels it, the next sees it gone)
    const sub = await shem(["trigger", "fn/remind", "to=sqlite", "--at", inSeconds(3600), ...app], appEnv)
    expect(await shem(["timers", "cancel", sub.out[0]!, "--yes", ...app], appEnv), { code: 0, out: [TRUE], err: [] }, "cancel in process on SQLite")
    expect(await shem(["timers", "cancel", sub.out[0]!, "--yes", ...app], appEnv), { code: 0, out: [FALSE] }, "gone from the store")
  }
  ok("TIMERS10 in process on memory, a reference from an earlier command answers {\"cancelled\":false} with the memory note on stderr; in process on SQLite one command's timer is cancelled by the next (true), and is gone from the store for the one after")

  // ---------------------------------------------------------------- TIMERS12 confirmation on a terminal
  {
    const sub = await shem(["trigger", "fn/remind", "to=asked", "--at", inSeconds(3600), ...app], appEnv)
    const r = JSON.parse(sub.out[0]!) as { timer: string }
    const declined = await run(["timers", "cancel", sub.out[0]!, ...app], { env: appEnv, stdinIsTTY: true, stderrIsTTY: true, stdin: "n\n" })
    expect(declined, { code: 2, out: [], err: [`cancel the timer ${r.timer} of fn/remind? [y/N]`, "shem: not confirmed: nothing cancelled"] }, "declined")
    expect(await run(["timers", "cancel", sub.out[0]!, ...app], { env: appEnv, stdinIsTTY: true, stderrIsTTY: true, stdin: "y\n" }), { code: 0, out: [TRUE], err: [`cancel the timer ${r.timer} of fn/remind? [y/N]`] }, "confirmed")
  }
  ok("TIMERS12 on a terminal timers cancel asks cancel the timer <id> of <target>? [y/N] on stderr: n refuses (exit 2), y cancels")

  // ---------------------------------------------------------------- TIMERS13 the routes on Http.handler, triggerAt's reference, Invocation.cancelTimer
  {
    const { handle, inCtx, close } = await onMemory()
    const c = Actor.client(Counter)({ start: 0 })
    // (a composite's triggerAt runs in this process: its reference cancels it here)
    const doubled = Fn.map(Fn.client(Remind), Schema.String, (s: string) => `${s}!`)
    // (two steps ahead: the four triggers run together, then the three cancels together; the fourth is left to fire)
    const due = new Date(Date.now() + 2 * STEP_MS)
    const [ref, fnRef, compositeRef, fired] = await Promise.all([
      inCtx(c.add.triggerAt(due, { by: 3 })),
      inCtx(Fn.client(Remind).triggerAt(due, { to: "memory" })),
      inCtx(doubled.triggerAt(due, { to: "composite" })),
      inCtx(c.add.triggerAt(due, { by: 10 }))
    ])
    assert.deepEqual({ ...ref, timer: "" }, { actor: { actor: "counter", key: 'arg:{"start":0}' }, method: "add", timer: "" })
    assert.deepEqual({ ...fnRef, timer: "" }, { function: "remind", timer: "" })
    assert.deepEqual(await Promise.all([ref, fnRef, compositeRef].map((r) => inCtx(Invocation.cancelTimer(r)))), [{ cancelled: true }, { cancelled: true }, { cancelled: true }])
    assert.ok(Date.now() < due.getTime(), "the cancels ended before the time")
    assert.deepEqual(await inCtx(Invocation.cancelTimer(ref)), { cancelled: false })
    // (statuses: 405, 400, 404 actor, 404 method with NoSuchMethod, 404 function, 200 a key never created)
    const pending = await inCtx(c.add.triggerAt(new Date(Date.now() + 3_600_000), { by: 1 }))
    assert.equal((await post(handle, `/counter/${keyA}/add/timers/${pending.timer}/cancel`, {}, undefined, "GET")).status, 405)
    assert.equal((await post(handle, `/counter/${encodeURIComponent('arg:{"start":"x"}')}/add/timers/x/cancel`)).status, 400)
    assert.equal((await post(handle, `/counter/%E0%A4%A/add/timers/x/cancel`)).status, 400)
    assert.equal((await post(handle, `/countr/${keyA}/add/timers/x/cancel`)).status, 404)
    const noMethod = await post(handle, `/counter/${keyA}/ad/timers/x/cancel`)
    assert.equal(noMethod.status, 404)
    assert.equal(((await noMethod.json()) as { unavailable?: { reason?: { _tag?: string } } }).unavailable?.reason?._tag, "NoSuchMethod")
    assert.equal((await post(handle, `/fn/remnd/timers/x/cancel`)).status, 404)
    const created = await post(handle, `/counter/${encodeURIComponent("create:none")}/add/timers/x/cancel`)
    assert.deepEqual([created.status, await created.json()], [200, { cancelled: false }], "a key never created: no timer of it")
    // (a key spelled another way names the same actor's timer)
    const spelled = await post(handle, `/counter/${encodeURIComponent('arg:{ "start" : 0 }')}/add/timers/${pending.timer}/cancel`)
    assert.deepEqual([spelled.status, await spelled.json()], [200, { cancelled: true }])
    // (the 202 of a Trigger-At through the handler: the reference and Shem-Timer; respond-async alone: null)
    const at = await post(handle, `/fn/remind`, { prefer: "respond-async", "trigger-at": new Date(Date.now() + 3_600_000).toISOString() }, { to: "x" })
    const atBody = await at.json() as { function: string; timer: string }
    assert.deepEqual([at.status, atBody.function, at.headers.get("shem-timer")], [202, "remind", atBody.timer])
    assert.equal(await (await post(handle, `/fn/remind/timers/${encodeURIComponent(atBody.timer)}/cancel`)).text(), TRUE)
    const plain = await post(handle, `/fn/remind`, { prefer: "respond-async" }, { to: "y" })
    assert.deepEqual([plain.status, await plain.text(), plain.headers.get("shem-timer")], [202, "null", null])
    // (through Http.provider: triggerAt answers the server's reference, and cancelTimer sends the route)
    const scope = await Effect.runPromise(Scope.make())
    const client = await Effect.runPromise(Layer.buildWithScope(ShemProvider.remote({ actors: [Counter], functions: [Remind] }).pipe(
      Layer.provideMerge(Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never }))) as never, scope))
    const inClient = <A>(e: Effect.Effect<A, unknown, any>) => Effect.runPromise(Effect.provide(e, client) as Effect.Effect<A>)
    const viaHttp = await inClient(Actor.client(Counter)({ start: 7 }).add.triggerAt(new Date(Date.now() + 3_600_000), { by: 1 }))
    assert.deepEqual({ ...viaHttp, timer: "" }, { actor: { actor: "counter", key: 'arg:{"start":7}' }, method: "add", timer: "" })
    assert.deepEqual(await inClient(Invocation.cancelTimer(viaHttp)), { cancelled: true })
    assert.deepEqual(await inClient(Invocation.cancelTimer(viaHttp)), { cancelled: false })
    const fnViaHttp = await inClient(Fn.client(Remind).triggerAt(new Date(Date.now() + 3_600_000), { to: "http" }))
    assert.equal("function" in fnViaHttp ? fnViaHttp.function : undefined, "remind")
    assert.deepEqual(await inClient(Invocation.cancelTimer(fnViaHttp)), { cancelled: true })
    await Effect.runPromise(Scope.close(scope, Exit.void))
    // (past the time: the one left alone ran, the cancelled three never did)
    await until("the timer left alone did not fire", due.getTime(), STEP_MS, async () => (await inCtx(c.get())) >= 10)
    assert.equal(await inCtx(c.get()), 10, "the cancelled actor call never ran; the one left alone ran once")
    assert.ok(!memoryRuns.includes("memory"), "the cancelled function call never ran")
    assert.ok(!(memoryRuns as Array<string>).includes("composite"), "a composite's cancelled call never ran")
    assert.deepEqual(await inCtx(Invocation.cancelTimer(fired)), { cancelled: false }, "a fired one")
    await close()
  }
  {
    const { handle, close } = await onMemory(true)
    const r = await post(handle, `/counter/${keyA}/add/timers/x/cancel`)
    assert.equal(r.status, 501)
    assert.equal(((await r.json()) as { unsupported?: string }).unsupported, "timers cancel")
    await close()
  }
  ok("TIMERS13 triggerAt answers the timer reference (an actor method's, Fn.client's) and Invocation.cancelTimer drops it (true, then false; a fired one false; the call never runs), in process on memory, through Http.provider (the routes), and for a composite's in-process timer; Http.handler's routes answer 405, 400, 404 (actor, method with NoSuchMethod, function), 200 false for a key never created, a key respelled, a Trigger-At 202 with the reference and Shem-Timer (null and none without), and 501 where the provider cannot cancel")

  // ---------------------------------------------------------------- TIMERS14 help
  const help = await run(["timers", "cancel", "--help"])
  expect(help, { code: 0, err: [] }, "timers cancel --help")
  const text = help.out.join("\n")
  for (const want of ["drop a timed trigger (trigger --at) before it fires; print whether it was dropped", "shem timers cancel [flags] <timer>",
    "the reference trigger --at printed: a JSON word, @file or @-",
    "--yes        cancel without asking (needed when not on a terminal)", "--dry-run    check the reference and print the request; send nothing",
    "--app module", "--url base", "--header, -H 'Name: value'", "shem timers cancel @t.json --yes"]) assert.ok(text.includes(want), `help says ${want}: ${text}`)
  assert.match((await run(["--help"])).out.join("\n"), /\n\s+timers\s/, "shem --help lists timers")
  ok("TIMERS14 shem timers cancel --help matches the sketch (description, usage, the timer, --yes, --dry-run, the inherited flags, the examples); shem --help lists timers")
  await served.stop()
}
await runWithChildren(main)
