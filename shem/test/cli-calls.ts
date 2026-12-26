// `shem calls` (ticket 67): the command in process on SQLite (what is kept, in order; filters; scopes; paging; the
// refusals and exit codes; a listed receipt attached), on memory (its note) and through `shem serve`; `Http.handler`'s
// `GET /?calls` (a timed call listed until it has run; listing changes nothing; its gate); the command against routers
// that answer 501, a Shem 405, 403 and 401; and `shem restart`'s `kept` (ticket 72, criterion 5). Each check prints
// `ok - <name>`.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { Effect, Layer, Schema, Scope } from "effect"
import { Actor, Fn, Http, Method, ShemProvider } from "../src/shem/index.js"
import { actorTimedCalls, keeperTimedCalls } from "../src/shem/internal/inspection.js"
import { runWithChildren, type Spawn, spawnChild } from "./children.js"
import { capturedPromise as run, type Captured } from "./cli-capture.js"
import { anonRequest } from "./anon.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const callsApp = join(root, "dist", "test", "cli-app-calls.js")
const memoryApp = join(root, "dist", "test", "cli-app.js")
const dir = tempDir(join(root, ".cli-calls-test-"))
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const hourAhead = (minutes = 60) => new Date(Date.now() + minutes * 60_000).toISOString()

const expect = (got: Captured, want: { code: number; out?: ReadonlyArray<string>; err?: RegExp }, what: string) => {
  assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
  if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
  if (want.err !== undefined) assert.match(got.err.join("\n"), want.err, `${what}: stderr`)
}
/** bin/shem.mjs in a process of its own, to its end. */
const shem = (args: ReadonlyArray<string>, env: Record<string, string> = {}) => new Promise<Captured>((done) => {
  const child = spawnChild(process.execPath, [bin, ...args], { cwd: root, env: { PATH: process.env.PATH ?? "", ...env } })
  let out = "", err = ""
  child.stdout!.on("data", (b) => { out += b })
  child.stderr!.on("data", (b) => { err += b })
  child.stdin!.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
/** `shem serve` of the calls module, once its ports file is there. */
const serving = async (spawn: Spawn, name: string) => {
  const ports = join(dir, `${name}.ports.json`)
  const child = spawn(process.execPath, [bin, "serve", "--app", callsApp, "--port", "0", "--ports-file", ports], { cwd: root, env: { PATH: process.env.PATH ?? "", SHEM_CALLS_DB: join(dir, `${name}.db`) } })
  let err = ""
  child.stderr!.on("data", (b) => { err += b })
  let exited = false
  child.on("close", () => { exited = true })
  for (const until = Date.now() + 30_000; !existsSync(ports) || !/\(Ctrl-C stops\)\n/.test(err); await sleep(20))
    if (exited || Date.now() > until) throw new Error(`serve did not start: ${err}`)
  const info = JSON.parse(readFileSync(ports, "utf8")) as { url: string }
  return { url: info.url.replace("0.0.0.0", "127.0.0.1"), stop: () => child.kill("SIGTERM") }
}
interface Call { kind: string; target: Record<string, string>; handle: string; status: string; end?: string; at?: string; receipt?: unknown; idempotencyKey?: string; submitted?: string; ended?: string }
const docOf = (r: Captured) => JSON.parse(r.out.join("\n")) as { calls: Array<Call>; next: string | null; actorTimers?: string }
/** What a listing wider than one actor says on stderr of actors' timed calls (decision 391: on every provider). */
const perActor = /^shem: note: an actor's timed calls are listed one actor at a time: give actor and key$/

// ---------------------------------------------------------------- in process: Http.handler over memory
const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { add: { argument: { by: Schema.Number } }, hold: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: { add: ({ state, argument }) => ({ state: state + argument.by }), hold: Method.implement(Counter.methods.hold)({}) }
})
const Remind = Fn.define("remind", { argument: { note: Schema.String }, result: Schema.String })
const remind = Fn.implement(Remind)(({ note }) => Effect.succeed(note))
const onMemory = (options?: { inspection?: Http.Verifier }) => Effect.runPromise(Effect.gen(function* () {
  const ctx = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(counter), remind).pipe(Layer.provideMerge(ShemProvider.memory)), yield* Scope.make())
  const handle = yield* Effect.provide((options === undefined ? Http.handler(Counter, Remind) : Http.handler(Counter, Remind, options)) as Effect.Effect<Http.Handler, never, any>, ctx)
  const inCtx = <A>(e: Effect.Effect<A, unknown, any>) => Effect.runPromise(Effect.provide(e, ctx) as Effect.Effect<A>)
  return { handle, inCtx }
}).pipe(Effect.orDie) as never) as Promise<{ handle: Http.Handler; inCtx: <A>(e: Effect.Effect<A, unknown, any>) => Promise<A> }>

const main = async (spawn: Spawn) => {
  process.env.SHEM_CALLS_DB = join(dir, "in-process.db")
  const app = ["--app", callsApp]

  // ---------------------------------------------------------------- CALLS1 a receipt, a call at a time, a function at a time
  const held = await run(["submit", "counter", '{"start":0}', "hold", "--idempotency-key", "k-hold", ...app])
  expect(held, { code: 0 }, "submit hold")
  const heldReceipt = JSON.parse(held.out[0]!) as { handle: string }
  const later = hourAhead(), latest = hourAhead(90)
  expect(await run(["trigger", "fn/remind", "note=tea", "--at", latest, "--idempotency-key", "k-tea", ...app]), { code: 0 }, "trigger fn/remind --at")
  // (with the key its caller gave: one call with that key's calls, ticket 141, and listed as the timed call it is, as on
  // Golem, whose keyed trigger's reply-to is a sink, cli-history's HI17)
  expect(await run(["trigger", "counter", '{"start":0}', "add", "by:=2", "--at", later, "--idempotency-key", "k-add", ...app]), { code: 0 }, "trigger add --at")
  // (the actor's timed call is listed with its actor in scope; a wider listing leaves it out and says so)
  const listed = await run(["calls", ...app])
  expect(listed, { code: 0, err: perActor }, "calls")
  assert.equal(listed.out.length, 2, listed.out.join("\n"))
  assert.match(listed.out[0]!, new RegExp(`^timed\\s+${latest.replace(/\./g, "\\.")}\\s+fn/remind  ft-`))
  assert.equal(listed.out[1], `submitted  running   counter arg:{"start":0} hold  ${heldReceipt.handle}`)
  const mine = await run(["calls", "counter", '{"start":0}', ...app])
  expect(mine, { code: 0, err: /^$/ }, "calls counter <key>")
  const actorTimed = mine.out[0]!
  assert.match(actorTimed, new RegExp(`^timed\\s+${later.replace(/\./g, "\\.")}\\s+counter arg:\\{"start":0\\} add  t-`))
  const doc = docOf(await run(["calls", "--json", ...app]))
  assert.deepEqual(doc.calls.map((c) => c.kind), ["timed", "submitted"])
  assert.equal(doc.next, null)
  assert.equal(doc.actorTimers, "an actor's timed calls are listed one actor at a time: give actor and key")
  assert.deepEqual(doc.calls[1]!.receipt, JSON.parse(held.out[0]!), "the receipt as submit printed it")
  const mineDoc = docOf(await run(["calls", "counter", '{"start":0}', "--json", ...app]))
  assert.equal(mineDoc.actorTimers, undefined, "one actor's listing says nothing of actors' timers")
  const timedCall = mineDoc.calls.find((c) => c.kind === "timed")!
  assert.deepEqual([timedCall.target, doc.calls[0]!.target], [{ actor: "counter", key: 'arg:{"start":0}', method: "add" }, { fn: "remind" }])
  assert.deepEqual([timedCall.idempotencyKey, doc.calls[0]!.idempotencyKey, doc.calls[1]!.idempotencyKey], ["k-add", "k-tea", "k-hold"], "the idempotency keys")
  for (const c of [timedCall, ...doc.calls]) assert.ok(typeof c.submitted === "string" && typeof c.idempotencyKey === "string" && c.status !== "ended", `${c.handle}: submitted time, key, not ended`)
  assert.deepEqual([timedCall.at, doc.calls[0]!.at], [later, latest])
  ok("CALLS1 a persistent application with a call submitted, a method triggered an hour ahead and a function triggered --at lists them (timed, timed by due time, then submitted running), each with its idempotency key and submission time; the receipt as submit printed it; exit 0")

  // ---------------------------------------------------------------- CALLS2 ended receipts
  const next = await run(["submit", "counter", '{"start":0}', "next", ...app])
  const failed = await run(["submit", "counter", '{"start":0}', "fail", ...app])
  expect(next, { code: 0 }, "submit next"); expect(failed, { code: 0 }, "submit fail")
  expect(await run(["attach", next.out[0]!, ...app]), { code: 0, out: ["1"] }, "next has ended")
  expect(await run(["attach", failed.out[0]!, ...app]), { code: 1 }, "fail has ended")
  expect(await run(["calls", ...app]), { code: 0, out: listed.out }, "pending: the ended receipts are not listed")
  const ended = await run(["calls", "--state", "ended", ...app])
  const handleOf = (r: Captured) => (JSON.parse(r.out[0]!) as { handle: string }).handle
  assert.deepEqual(ended.out, [
    ...[[handleOf(next), "result", "next"], [handleOf(failed), "error", "fail"]].sort((a, b) => a[0]! < b[0]! ? -1 : 1).map(([h, e, m]) => `submitted  ${e!.padEnd(9)} counter arg:{"start":0} ${m}  ${h}`)
  ])
  const endedDoc = docOf(await run(["calls", "--state", "ended", "--json", ...app]))
  for (const c of endedDoc.calls) assert.ok(c.status === "ended" && typeof c.ended === "string" && c.ended >= c.submitted!, `${c.handle}: ended, after it was submitted`)
  assert.equal(docOf(await run(["calls", "--state", "all", "--json", ...app])).calls.length, 4)
  ok("CALLS2 once a submitted call ends it leaves the pending listing and is listed under --state ended with its end's tag (result, error) and end time; --state all lists all four (the actor's timed call with its actor only)")

  // ---------------------------------------------------------------- CALLS5 a listed receipt, attached
  const found = docOf(await run(["calls", "counter", '{"start":0}', "--state", "ended", "--kind", "submitted", "--json", ...app])).calls.find((c) => c.end === "result")!
  expect(await run(["attach", JSON.stringify(found.receipt), ...app]), { code: 0, out: ["1"] }, "attach a listed receipt")
  ok("CALLS5 a listed submitted call's receipt, given to shem attach, attaches to that call")

  // ---------------------------------------------------------------- CALLS4 scopes, kinds
  expect(await run(["calls", "counter", ...app]), { code: 0, out: [listed.out[1]!], err: perActor }, "counter: calls to counters, their timers not")
  expect(await run(["calls", "fn/remind", ...app]), { code: 0, out: [listed.out[0]!], err: /^$/ }, "fn/remind")
  expect(await run(["calls", "counter", '{"start":5}', ...app]), { code: 0, out: [] }, "another counter")
  const one = await run(["calls", "counter", '{"start":0}', ...app])
  expect(one, { code: 0 }, "one counter")
  assert.deepEqual(one.out.filter((l) => !l.startsWith("open")), [actorTimed, listed.out[1]!])
  assert.deepEqual(one.out.filter((l) => l.startsWith("open")), [`open       running   counter arg:{"start":0} hold  ${heldReceipt.handle}`], "the invocation it serves, open")
  expect(await run(["calls", "counter", '{"start":0}', "--kind", "open", ...app]), { code: 0, out: one.out.filter((l) => l.startsWith("open")) }, "--kind open")
  expect(await run(["calls", "--kind", "timed", ...app]), { code: 0, out: listed.out.slice(0, 1), err: perActor }, "--kind timed")
  expect(await run(["calls", "--kind", "submitted", ...app]), { code: 0, out: listed.out.slice(1), err: /^$/ }, "--kind submitted: no timed call asked for, no note")
  expect(await run(["calls", "--kind", "submitted", "--kind", "timed", ...app]), { code: 0, out: listed.out }, "--kind twice")
  expect(await run(["calls", "--idempotency-key", "k-tea", ...app]), { code: 0, out: [listed.out[0]!] }, "--idempotency-key")
  ok("CALLS4 <actor>, <actor> <key> and fn/<name> narrow the listing to that type, actor or function; <actor> <key> adds the invocations it serves (open) and its timed calls, which a wider listing leaves out with a note; --kind (repeatable) and --idempotency-key filter")

  // ---------------------------------------------------------------- CALLS6 refusals
  for (const [args, err] of [
    [["--kind", "later"], /--kind "later" is not one of submitted, triggered, timed, open/],
    [["--state", "done"], /--state "done" is not one of pending, ended, all/],
    [["--state", "ended", "--kind", "timed"], /leaves the listing once it has run/],
    [["--state", "ended", "--kind", "triggered"], /leaves the listing once it has run/],
    [["fn/remind", '"x"'], /a function has no key/],
    [["--kind", "open"], /open invocations are listed for one actor/],
    [["--limit", "0"], /--limit 0 is out of range/],
    [["--limit", "1001"], /--limit 1001 is out of range/],
    [["--after", "nope"], /not a cursor a page of calls printed/],
    [["counter", "{oops"], /the key "\{oops" is none of/]
  ] as const) expect(await run(["calls", ...args, ...app]), { code: 2, out: [], err: new RegExp(`^shem: .*${err.source}`, "m") }, `calls ${args.join(" ")}`)
  expect(await run(["calls", "countr", ...app]), { code: 2, out: [], err: /^\{"error":"no actor \\"countr\\""\}\nshem: the application has: counter; did you mean counter\?$/ }, "an unknown actor")
  expect(await run(["calls", "fn/remnd", ...app]), { code: 2, out: [], err: /^\{"error":"no function \\"remnd\\""\}\nshem: the application has: fn\/remind; did you mean fn\/remind\?$/ }, "an unknown function")
  expect(await run(["calls", "counter", '{"start":"x"}', ...app]), { code: 2, out: [], err: /the key does not match the actor's constructor/ }, "a key its constructor refuses")
  ok("CALLS6 an unknown --kind or --state, --state ended with --kind timed or triggered, fn/<name> with a key, --kind open without a key, a bad --limit or cursor, an unknown actor or function, and a key that does not decode each exit 2 with a shem: line or the router's error")

  // ---------------------------------------------------------------- CALLS7 pages
  const all = docOf(await run(["calls", "--state", "all", "--json", ...app])).calls
  const seen: Array<string> = []
  let after: string | null = null
  for (let i = 0; i < 10; i++) {
    const page = await run(["calls", "--state", "all", "--json", "--limit", "2", ...(after === null ? [] : ["--after", after]), ...app])
    expect(page, { code: 0 }, `page ${i + 1}`)
    const body = docOf(page)
    assert.ok(body.calls.length <= 2)
    seen.push(...body.calls.map((c) => c.handle))
    after = body.next
    if (after === null) break
  }
  assert.deepEqual(seen, all.map((c) => c.handle), "following next lists each call once, in order")
  const firstPage = await run(["calls", "--limit", "1", ...app])
  assert.deepEqual(firstPage.out, [listed.out[0]!])
  assert.match(firstPage.err.join("\n"), /^shem: more: --after '0:/)
  ok("CALLS7 with more calls than --limit, the text form ends with shem: more: --after <cursor>; following next until null lists each kept call exactly once, in order")

  // ---------------------------------------------------------------- CALLS3, CALLS8 Http.handler: listed until run, listing changes nothing
  {
    const { handle, inCtx } = await onMemory({ inspection: () => Effect.succeed(true) })
    const list = async (query = "") => { const r = await handle(new Request(`http://x/?calls${query}`)); assert.equal(r.status, 200); assert.equal(r.headers.get("cache-control"), "no-store"); return (await r.json()) as { calls: Array<Call>; next: string | null } }
    await inCtx(Actor.client(Counter)({ start: 0 }).add.triggerAt(new Date(Date.now() + 400), { by: 1 }))
    await inCtx(Fn.client(Remind).triggerAt(new Date(Date.now() + 400), { note: "x" }))
    const one = `&actor=counter&key=${encodeURIComponent('arg:{"start":0}')}`
    const before = await list(), beforeOne = await list(one)
    assert.deepEqual([before.calls.map((c) => c.kind), before.calls.map((c) => "fn" in c.target), (before as { actorTimers?: string }).actorTimers],
      [["timed"], [true], "an actor's timed calls are listed one actor at a time: give actor and key"], "wider than one actor: the function's, and the note")
    assert.deepEqual(beforeOne.calls.filter((c) => c.kind === "timed").map((c) => c.target), [{ actor: "counter", key: 'arg:{"start":0}', method: "add" }], "one actor's: its timed call")
    for (let i = 0; i < 3; i++) assert.deepEqual([await list(), await list(one)], [before, beforeOne], "listing again lists the same: it ran, applied and removed nothing")
    for (const until = Date.now() + 5000; (await list()).calls.length > 0 || (await list(one)).calls.some((c) => c.kind === "timed"); await sleep(50)) if (Date.now() > until) assert.fail("the timed calls are still listed after their time")
    assert.equal(await inCtx(Effect.flatMap(Effect.service(ShemProvider.ShemProvider), (p) => p.inspect!("counter", 'arg:{"start":0}'))).then((d) => (d as { state: number }).state), 1, "the timed call ran once")
    // (a key that does not decode, and the query's own mistakes, 400; an unknown actor or function, 404)
    for (const q of ["&state=x", "&kind=x", "&state=ended&kind=timed", "&fn=remind&actor=counter", "&key=arg:", "&limit=0", "&after=x", "&kind=open", "&actor=counter&key=nope"])
      assert.equal((await handle(new Request(`http://x/?calls${q}`))).status, 400, q)
    assert.equal((await handle(new Request(`http://x/?calls&actor=counter&key=${encodeURIComponent('arg:{"start":"x"}')}`))).status, 400)
    assert.equal((await handle(new Request("http://x/?calls&actor=nosuch"))).status, 404)
    assert.equal((await handle(new Request("http://x/?calls&fn=nosuch"))).status, 404)
    assert.equal((await handle(new Request("http://x/"))).status, 405, "GET / without ?calls")
  }
  ok("CALLS3 a timed call (an actor's method, a function) is listed until it has run, then no more; it ran once; listing again lists the same (listing changes nothing); the route's query mistakes are 400, an unknown actor or function 404")

  // ---------------------------------------------------------------- CALLS9 the gate, the routers that cannot list
  {
    const off = (await onMemory()).handle
    const r = await off(anonRequest("http://x/?calls"))
    assert.equal(r.status, 403)
    assert.deepEqual(await r.json(), { error: "inspection is not enabled on this server" })
    assert.equal((await (await onMemory({ inspection: () => Effect.succeed(false) })).handle(anonRequest("http://x/?calls"))).status, 401)
    assert.equal((await (await onMemory({ inspection: Http.bearer({ token: "t" }) })).handle(new Request("http://x/?calls", { headers: { authorization: "Bearer t" } }))).status, 200)
  }
  const answers: Record<string, { status: number; body: string; type?: string }> = {
    "/unsupported": { status: 501, body: JSON.stringify({ error: "listing the calls kept is held here", unsupported: "calls", instead: "shem inspect" }) },
    "/older": { status: 405, body: JSON.stringify({ error: "use POST /<actor>/<key>/<method>" }) },
    "/plain": { status: 405, body: "", type: "text/plain" },
    "/off": { status: 403, body: JSON.stringify({ error: "inspection is not enabled on this server" }) },
    "/refused": { status: 401, body: JSON.stringify({ error: "the request is not verified" }) }
  }
  const server = createServer((req, res) => {
    const a = answers[`/${(req.url ?? "").split("/")[1]!.split("?")[0]}`]!
    res.writeHead(a.status, { "content-type": a.type ?? "application/json" }).end(a.body)
  })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    expect(await run(["calls", "--url", `${base}/unsupported`]), { code: 5, out: [], err: /^\{"error":"listing the calls kept is held here".*\nshem: .*cannot list the calls it keeps here: use shem inspect$/ }, "501")
    expect(await run(["calls", "--url", `${base}/older`]), { code: 5, out: [], err: /older Shem/ }, "a Shem 405")
    expect(await run(["calls", "--url", `${base}/plain`], { notShem: true }), { code: 1 }, "a 405 without a Shem body")
    expect(await run(["calls", "--url", `${base}/off`]), { code: 4, err: /inspection is not enabled on this server/ }, "403")
    expect(await run(["calls", "--url", `${base}/refused`]), { code: 4 }, "401")
  } finally {
    server.close()
  }
  ok("CALLS9 GET /?calls is 403 (inspection is not enabled) without an inspection verifier, 401 when it refuses, 200 when it accepts; the command exits 4 on 403 and 401, 5 on a 501 (its error and instead) or a Shem 405, 1 on another 405")

  // ---------------------------------------------------------------- CALLS10 memory, in process
  expect(await run(["calls", "--app", memoryApp]), { code: 0, out: [], err: /^shem: note: an actor's timed calls are listed one actor at a time: give actor and key\nshem: note: this application is on ShemProvider\.memory, .*shem serve/ }, "memory")
  ok("CALLS10 in process on ShemProvider.memory, shem calls lists nothing, exits 0 and notes on stderr that memory keeps nothing, pointing at shem serve")

  // ---------------------------------------------------------------- CALLS11 through shem serve
  const served = await serving(spawn, "serve")
  const at = hourAhead()
  expect(await shem(["trigger", "fn/remind", "note=x", "--at", at, "--url", served.url]), { code: 0 }, "trigger --url")
  const viaUrl = await shem(["calls", "--url", served.url])
  expect(viaUrl, { code: 0, err: perActor }, "calls --url")
  assert.equal(viaUrl.out.length, 1)
  assert.match(viaUrl.out[0]!, new RegExp(`^timed\\s+${at.replace(/\./g, "\\.")}\\s+fn/remind  ft-`))
  served.stop()
  ok("CALLS11 shem calls --url lists what a shem serve keeps (a function triggered --at through it)")

  // ---------------------------------------------------------------- CALLS12 nothing answered
  const brokenApp = join(dir, "broken.mjs")
  const dist = (p: string) => JSON.stringify(new URL(`file://${join(root, "dist", "src", "shem", p)}`).href)
  writeFileSync(brokenApp, [
    `import { Effect, Layer, Schema } from "effect"`,
    `import { Actor, ShemProvider } from ${dist("index.js")}`,
    `import * as Cli from ${dist("Cli.js")}`,
    `const Counter = Actor.define("counter", { methods: { next: { result: Schema.Number } } })`,
    `const counter = Actor.implement(Counter)({ state: Schema.Number, methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }, on: { start: () => ({ state: 0 }) } })`,
    `export default Cli.app([Counter], ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provideMerge(Layer.effectDiscard(Effect.fail(new Error("the database is not there"))))))`
  ].join("\n"))
  expect(await run(["calls", "--app", brokenApp]), { code: 3 }, "a module whose Layer fails")
  expect(await run(["calls", "--url", "http://127.0.0.1:9"]), { code: 3 }, "an unreachable --url")
  ok("CALLS12 a module whose Layer fails exits 3; an unreachable --url exits 3")

  // ---------------------------------------------------------------- CALLS13 help
  const help = await run(["calls", "--help"])
  expect(help, { code: 0, err: /^$/ }, "calls --help")
  const text = help.out.join("\n")
  for (const want of ["list the calls a provider keeps", "shem calls [flags] [<actor>] [<key>]", "--state", "--kind", "--limit", "--after", "--idempotency-key", "shem attach @-"]) assert.ok(text.includes(want), `help says ${want}`)
  assert.match((await run(["--help"])).out.join("\n"), /\n\s+calls\s/, "shem --help lists calls")
  ok("CALLS13 shem calls --help prints its help on stdout, exit 0; shem --help lists calls")

  // ---------------------------------------------------------------- CALLS14 restart's kept (ticket 72, criterion 5)
  {
    const restartDb = join(dir, "restart.db")
    const env = { SHEM_CALLS_DB: restartDb }
    // (kept in the store: a submitted call held open (its invoke delivered: nothing to re-send), a method and a function
    // triggered an hour ahead; then, through serve, another timer and an actor's request to a function)
    const sub = await shem(["submit", "counter", '{"start":0}', "hold", "--app", callsApp], env)
    expect(sub, { code: 0 }, "submit, for restart")
    expect(await shem(["trigger", "counter", '{"start":0}', "add", "by:=1", "--at", hourAhead(), "--app", callsApp], env), { code: 0 }, "trigger --at, for restart")
    expect(await shem(["trigger", "fn/remind", "note=x", "--at", hourAhead(), "--app", callsApp], env), { code: 0 }, "trigger fn --at, for restart")
    const ports = join(dir, "restart.ports.json")
    const child = spawn(process.execPath, [bin, "serve", "--app", callsApp, "--port", "0", "--ports-file", ports], { cwd: root, env: { PATH: process.env.PATH ?? "", ...env } })
    let err = ""
    child.stderr!.on("data", (b) => { err += b })
    for (const until = Date.now() + 30_000; !existsSync(ports) || !/\(Ctrl-C stops\)\n/.test(err); await sleep(20)) if (Date.now() > until) throw new Error(`serve did not start: ${err}`)
    const url = (JSON.parse(readFileSync(ports, "utf8")) as { url: string }).url.replace("0.0.0.0", "127.0.0.1")
    expect(await shem(["trigger", "counter", '{"start":1}', "add", "by:=1", "--at", hourAhead(), "--url", url]), { code: 0 }, "another timer, through serve")
    // (an actor's request to a function that never ends: re-sent by the new application)
    expect(await shem(["trigger", "counter", '{"start":2}', "ask", "--url", url]), { code: 0 }, "an actor waiting on a function")
    for (const until = Date.now() + 5000; ; await sleep(50)) {
      const r = await fetch(`${url}/counter/${encodeURIComponent('arg:{"start":2}')}`)
      if (r.status === 200 && ((await r.json()) as { calls: Array<unknown> }).calls.length === 1) break
      if (Date.now() > until) assert.fail("the counter never asked")
    }
    const restarted = await shem(["restart", "--url", url])
    expect(restarted, { code: 0 }, "restart")
    const answer = JSON.parse(restarted.out.join("\n")) as { restarted: boolean; kept?: { requests: number; triggers: number; timers: number; functionCalls: number } }
    assert.equal(answer.restarted, true)
    assert.deepEqual(answer.kept, { requests: 1, triggers: 0, timers: 2, functionCalls: 1 }, JSON.stringify(answer))
    child.kill("SIGTERM")
  }
  ok("CALLS14 shem restart's answer counts the work the new application found kept (kept: requests, triggers, timers, functionCalls): an actor's request re-sent, two timers and a function call at a time")
  // ---------------------------------------------------------------- CALLS15 timed calls kept in agents (ticket 67)
  {
    // (as Golem's router reads them: an actor's own timers, from its agent's `timed`, and a timer agent's pending
    // function calls, from its `timedLook`, decision 599; a triggerAt made inside an agent is kept the same way)
    const at = Date.parse("2026-12-20T11:00:00.000Z"), kept = Date.parse("2026-12-20T10:00:00.000Z")
    const k = 'arg:{"run":"x"}'
    const own = [
      { at, wire: { t: "invoke", handle: "wt-1", method: "mark", argument: { run: "x", n: 1 }, key: "k1", replyTo: { kind: "void" } }, id: "t-1" },
      { at: at + 1000, wire: { t: "end", handle: "sleep-1", exit: { _tag: "Success", value: null } }, id: "t-2" }
    ]
    const pending = {
      "ft-t-3": { at, wire: { t: "call", handle: "ft-t-3", name: "stamp", argument: { run: "x", n: 2 }, key: "k3", replyTo: { kind: "void" }, implementation: 0 }, kept },
      "other": { at, wire: { t: "call", handle: "other", name: "stamp", argument: null, key: "k4", replyTo: { kind: "void" } }, kept }
    }
    const check = (a: typeof actorTimedCalls, f: typeof keeperTimedCalls) => {
      assert.deepEqual(a("marker", k, own), [{ kind: "timed", target: { actor: "marker", key: k, method: "mark" }, handle: "wt-1", status: "pending", at: new Date(at).toISOString(), idempotencyKey: "k1",
        timer: { actor: { actor: "marker", key: k }, method: "mark", timer: "t-1" } }], "an actor's timed trigger with its timer reference; a sleep's end is no call")
      assert.deepEqual(f(pending), [{ kind: "timed", target: { fn: "stamp" }, handle: "ft-t-3", status: "pending", at: new Date(at).toISOString(), idempotencyKey: "k3", submitted: new Date(kept).toISOString(),
        timer: { function: "stamp", timer: "t-3" } }], "a function's timed call with its timer reference and when it was kept; an entry not a timer's is none")
    }
    check(actorTimedCalls, keeperTimedCalls)
    // (the mutants, from the compiled module, its imports made absolute: one dropping an actor's timer id (its call
    // listed with no reference, so no cancel reaches it), one listing a keeper's entries whatever their handle)
    const compiled = join(root, "dist", "src", "shem", "internal", "inspection.js")
    const text = readFileSync(compiled, "utf8")
    const absolute = text.replace(/(from |import\()"(\.{1,2}\/[^"]+)"/g, (_m, lead: string, rel: string) => `${lead}"${pathToFileURL(resolve(dirname(compiled), rel)).href}"`)
    const mutants: Array<[string, string, string]> = [
      ["actor-timer-id-dropped", "t.wire, t.at, undefined, t.id)", "t.wire, t.at, undefined, undefined)"],
      ["keeper-any-handle", '|| !handle.startsWith("ft-")', ""]
    ]
    for (const [name, from, to] of mutants) {
      assert.equal(absolute.split(from).length, 2, `${compiled} has the mutant ${name}'s site once`)
      const file = join(dir, `inspection.mutant-${name}.js`)
      writeFileSync(file, absolute.replace(from, to))
      const m = (await import(pathToFileURL(file).href)) as { actorTimedCalls: typeof actorTimedCalls; keeperTimedCalls: typeof keeperTimedCalls }
      assert.throws(() => check(m.actorTimedCalls, m.keeperTimedCalls), `the mutant ${name} passed`)
    }
  }
  ok("CALLS15 timed calls kept in agents, as Golem's router lists them: an actor's own timed triggers with their timer references (a sleep's end is none), and a timer agent's pending function calls with theirs and when they were kept; the mutants dropping an actor's timer id and listing any keeper entry fail")
}
await runWithChildren(main)
