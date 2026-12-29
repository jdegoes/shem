// `shem try` (ticket 73, src/shem/cli/try.ts and shapes.ts): every shape class called (a coverage check), findings
// (defects, refusals, timeouts) with seeds and repeat lines that repeat them, the same seed giving the same
// arguments, fresh and keyed actors, streams stopped, the report as text and JSON, every refusal, and the exit codes.
// In process over test/cli-app-try.ts (`Cli.run` with test services, test/cli-capture.ts), and bin/shem.mjs where a
// process is needed (a repeat line run by a shell, a module from --app, a shem.json target).
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { Readable } from "node:stream"
import { Context, Effect, Exit, Layer, Schema, Scope } from "effect"
import { Http } from "../src/shem/index.js"
import { classesOf } from "../src/shem/cli/shapes.js"
import application, { Echo, EchoArgument, Forever, Parse, persistentApp, seen, serverEnv, Slow, StrictServer, TallyServer } from "./cli-app-try.js"
import cliApp from "./cli-app.js"
import { capturedPromise as run, type Captured, type CaptureOptions } from "./cli-capture.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("cli-try")

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const appPath = join(root, "dist", "test", "cli-app-try.js")
const tried = (args: ReadonlyArray<string>, options: CaptureOptions = {}) => run(["try", ...args], { app: application, ...options })
const NOT_BY_TRY = "interrupted, not by try (a crash or a provider stop; see the host's log)"
const report = (r: Captured) => JSON.parse(r.out.join("\n")) as {
  target: string; seed: number; count: number
  classes: Array<{ shape: string; calls: number; results: number; errors: Record<string, number>; interrupted: number; defects: number; refused: number; timedOut: number; stopped: number; unavailable: number }>
  findings: Array<{ case: number; shape: string; key?: unknown; argument?: unknown; end: Record<string, unknown>; repeat: string }>
  unavailable: Array<{ case: number; shape: string; argument?: unknown; kind: string; name: string; reason: { _tag: string }; ran: boolean; via?: string }>
}
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const proc = (file: string, args: ReadonlyArray<string>, cwd = root, env: Record<string, string> = {}) => new Promise<Captured>((done) => {
  const child = spawn(file, args, { cwd, env: { PATH: process.env.PATH ?? "", ...env } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end("")
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
const shem = (args: ReadonlyArray<string>, cwd = root, env: Record<string, string> = {}) => proc(process.execPath, [bin, ...args], cwd, env)
const expect = (got: Captured, code: number, what: string) =>
  assert.equal(got.code, code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
const usage = (got: Captured, err: RegExp, what: string) => {
  expect(got, 2, what)
  assert.deepEqual(got.out, [], `${what}: nothing on stdout`)
  assert.match(got.err.join("\n"), err, `${what}: stderr`)
}
/** A Node HTTP server around a fetch handler (`cut`: whether to close a request's connection unanswered). */
const serve = async (handle: Http.Handler, cut: () => boolean = () => false): Promise<{ readonly base: string; readonly server: Server }> => {
  const server = createServer((req, res) => {
    if (cut()) { res.destroy(); return }
    const request = new Request(`http://localhost${req.url}`, { method: req.method, headers: req.headers as Record<string, string>,
      ...(req.method === "POST" ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {}) } as RequestInit)
    void handle(request).then(async (response) => {
      res.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body) for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk)
      res.end()
    })
  })
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up))
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server }
}

/** An Unavailable's end body: ran: true, passed on (a 500's), or ran: false, Exhausted (a 503's). */
const gone = (ran: boolean) => ({ defect: "unavailable", unavailable: ran ? { kind: "function", name: "deep", reason: { _tag: "NotHosted" }, ran: true, via: "callee" } : { kind: "function", name: "slow", reason: { _tag: "Exhausted", resource: "worker", limit: 4 }, ran: false } })
const answering = (answer: (argument: unknown) => Response) => serve(async (request) => answer(JSON.parse(await request.text() || "null")))
/** TRY15, which runs alone under SHEM_TRY_ONLY (its mutants' runs, test/end-status-mutants.mjs: they break TRY14 too). */
const try15 = async () => {
  // ---------------------------------------------------------------- TRY15 Unavailables over the wire, by their body
  // (a 503, ran: false, a 500 carrying unavailable, ran: true, and a stream's end line carrying it, each read by its
  // body, not its status; a run whose every call was unavailable exercised nothing: exit 6)
  const wire = await answering((a) => a === true
    ? new Response(JSON.stringify(gone(false)), { status: 503, headers: { "content-type": "application/json", "retry-after": "1" } })
    : new Response(JSON.stringify(gone(true)), { status: 500, headers: { "content-type": "application/json" } }))
  const allGone = await tried(["fn/slow", "--url", wire.base, "--yes", "--count", "6", "--seed", "1", "--json"])
  assert.equal(allGone.code, 6, `a 503 carrying unavailable: listed, the run going on; every call unavailable: exit ${allGone.code}, not 6 (stderr ${JSON.stringify(allGone.err)})`)
  const allGoneReport = report(allGone)
  assert.deepEqual(allGoneReport.findings, [], "no finding")
  assert.equal(allGoneReport.unavailable.length, allGoneReport.count, "every call listed")
  for (const u of allGoneReport.unavailable)
    assert.deepEqual([u.reason._tag, u.ran, u.via], u.argument === true ? ["Exhausted", false, undefined] : ["NotHosted", true, "callee"], `each unavailable call keeps its reason, ran and via: ${JSON.stringify(u)}`)
  assert.ok(allGoneReport.unavailable.some((u) => u.ran === false) && allGoneReport.unavailable.some((u) => u.ran === true), "ran: false and ran: true both listed")
  const streamGone = await answering(() => new Response(`${JSON.stringify({ element: 1 })}\n${JSON.stringify(gone(true))}\n`, { status: 200, headers: { "content-type": "application/x-ndjson" } }))
  const streamReport = await tried(["fn/forever", "--url", streamGone.base, "--yes", "--count", "3", "--seed", "1", "--json"])
  assert.equal(streamReport.code, 6, `a stream's end line carrying unavailable: listed; exit ${streamReport.code}, not 6`)
  assert.ok(report(streamReport).unavailable.length === 3 && report(streamReport).unavailable.every((u) => u.ran === true && u.reason._tag === "NotHosted"), `a stream's end line carrying unavailable: each listed with its reason and ran: ${JSON.stringify(report(streamReport))}`)
  wire.server.close(); streamGone.server.close()
  ok("TRY15 over the wire an Unavailable is read by its body: a 503 (ran: false), a 500 (ran: true, via callee) and a stream's end line each listed with its reason, ran and via, no finding, the run going on; every call unavailable: exit 6, nothing exercised")
}
/** `SHEM_TRY_ONLY=<check>[,<check>]`: only those checks, each of which runs alone with no other check's assertions; a
 *  check that cannot is refused by name. */
const only = process.env.SHEM_TRY_ONLY?.split(",")
const alone: Record<string, () => Promise<void>> = { TRY15: try15 }

const main = async () => {
  if (only !== undefined) {
    for (const id of only) {
      const run = alone[id]
      if (run === undefined) throw new Error(`SHEM_TRY_ONLY: ${id} does not run alone (only ${Object.keys(alone).join(", ")} do)`)
      await run()
    }
    return
  }
  // (the deployment --url calls, its paths recorded)
  const scope = Effect.runSync(Scope.make())
  const context = await Effect.runPromise(Layer.buildWithScope(serverEnv, scope)) as Context.Context<never>
  const handle = await Effect.runPromise(Effect.provideContext(Http.handler(Parse, Echo, Slow, Forever, StrictServer, TallyServer) as Effect.Effect<Http.Handler, never, never>, context))
  const paths: Array<string> = []
  const server = await serve((request) => { paths.push(new URL(request.url).pathname); return handle(request) })

  // ---------------------------------------------------------------- TRY1 every shape class, all answered (criteria 1, 4)
  const names = classesOf(EchoArgument).map((c) => c.name)
  for (const kind of ["union member \"Circle\"", "union member \"Dot\"", ".note absent", ".note present", ".note: empty string", ".level: minimum 1", ".level: maximum 5",
    ".tags: empty array", ".tags: one element", ".tags[]: union member \"red\"", ".scores: empty record", ".scores: one entry", ".on: true", ".on: false", ".pair: [1] absent", ".pair: [1] present"])
    assert.ok(names.some((n) => n.endsWith(kind)), `echo's classes include ${kind}: ${JSON.stringify(names)}`)
  seen.echo.length = 0
  const all = await tried(["fn/echo", "--count", "60", "--seed", "3", "--json"])
  expect(all, 0, "try fn/echo")
  assert.deepEqual(all.err, [], "nothing on stderr")
  const allReport = report(all)
  assert.equal(allReport.count, 60, "--count calls")
  assert.equal(seen.echo.length, 60, "60 calls made")
  assert.ok(seen.echo.every(Schema.is(EchoArgument)), "every argument is a value of the Schema")
  assert.deepEqual(allReport.classes.map((c) => c.shape), names, "a line per shape class, in order")
  for (const c of allReport.classes) {
    assert.ok(c.calls >= 1, `coverage: ${c.shape} was called`)
    assert.equal(c.results, c.calls, `${c.shape}: all results`)
  }
  assert.deepEqual(allReport.findings, [])
  const allText = await tried(["fn/echo", "--count", "60", "--seed", "3"])
  expect(allText, 0, "text")
  assert.equal(allText.out[0], "fn/echo, seed 3, 60 calls", "the header: target, seed, calls")
  assert.equal(allText.out.length, 1 + names.length, "a line per class, no finding")
  assert.match(allText.out.find((l) => l.startsWith(".on: true"))!, /^\.on: true\s+\d+\s+result \d+\s+error 0\s+defect 0$/, "a class's line: its calls, then its counts by outcome")
  ok("TRY1 shem try fn/<name> calls --count times, every shape class at least once (union members, literals, true and false, empty and one-element arrays and records, optional fields absent and present, empty strings, a filter's bounds), each with its counts; exit 0")

  // ---------------------------------------------------------------- TRY2 a defect on one union member (criteria 2, 6)
  const parsed = await tried(["fn/parse", "--count", "20", "--seed", "5", "--json"])
  expect(parsed, 1, "a crash is a finding")
  const parsedReport = report(parsed)
  assert.ok(parsedReport.findings.length > 0, "findings")
  for (const f of parsedReport.findings) {
    // (a crash ends its call interrupted on every provider, decision 636: an interruption try did not ask for is the
    // finding, the same on every provider; the crash itself is the host's log, on memory a shem: line on stderr)
    assert.deepEqual(f.end, { interrupted: NOT_BY_TRY })
    assert.match(f.shape, /union member \{ list: number\[\] \}/, "its shape class")
    assert.ok(typeof f.argument === "object" && f.argument !== null && "list" in f.argument, "its argument")
    assert.equal(f.repeat, `shem call fn/parse '${JSON.stringify(f.argument)}'`, "its repeat line")
    assert.ok(Number.isInteger(f.case) && f.case >= 1 && f.case <= 20, "its case")
  }
  const empty = parsedReport.classes.find((c) => c.shape === "empty string")!
  assert.ok(empty.calls > 0 && empty.errors["\"empty\""] === empty.calls && empty.interrupted === 0, "a typed error, grouped by its value, is no finding")
  const list = parsedReport.classes.find((c) => c.shape.startsWith("union member { list"))!
  assert.equal(list.interrupted, list.calls, "the list member crashes every time")
  assert.equal(parsedReport.classes.find((c) => c.shape.startsWith("union member { num"))!.interrupted, 0, "the other members do not")
  const crashLines = parsed.err.filter((l) => l.includes("parse: a defect; its call ends interrupted: Error: lists are not parsed"))
  assert.equal(crashLines.length, parsedReport.findings.length, `each crash logged by the host on stderr: ${JSON.stringify(parsed.err)}`)
  const parsedText = await tried(["fn/parse", "--count", "20", "--seed", "5"])
  assert.ok(parsedText.err.some((l) => /^shem: error: parse: a defect; its call ends interrupted: Error: lists are not parsed$/.test(l)), `the crash a shem: line: ${JSON.stringify(parsedText.err)}`)
  const finding = parsedText.out.findIndex((l) => l.startsWith("finding: "))
  assert.match(parsedText.out[finding]!, /^finding: case \d+ \(seed 5\), union member \{ list: number\[\] \}.*: interrupted, not by try \(a crash or a provider stop; see the host's log\)$/, "a finding's line: case, seed, shape, end")
  assert.match(parsedText.out[finding + 1]!, /^ {2}shem call fn\/parse '\{"list":.*\}'$/, "then its repeat line")
  // (the repeat line, run by a shell, repeats the defect: --app as try was given it)
  const spawned = await shem(["try", "fn/parse", "--count", "20", "--seed", "5", "--json", "--app", appPath])
  expect(spawned, 1, "in a process of its own")
  const repeat = report(spawned).findings[0]!.repeat
  assert.ok(repeat.endsWith(` --app ${appPath}`), `the repeat line names the module: ${repeat}`)
  const repeated = await proc("sh", ["-c", repeat.replace(/^shem /, `node ${JSON.stringify(bin)} `)])
  expect(repeated, 1, "the repeat line")
  assert.ok(repeated.err.some((l) => l.includes("lists are not parsed")), `it repeats the crash: ${JSON.stringify(repeated.err)}`)
  ok("TRY2 a function that crashes on one union member (its call interrupted, decision 636: the finding the same on every provider, the crash a shem: line on stderr, the host's log): each finding with its case, seed, shape, argument and repeat line (exit 1), and the repeat line repeats it; a typed error is grouped under its value and is no finding")

  // ---------------------------------------------------------------- TRY3 the same seed, the same arguments (criterion 3)
  seen.echo.length = 0
  const first = await tried(["fn/echo", "--count", "25", "--seed", "11", "--json"])
  const firstArgs = [...seen.echo]
  seen.echo.length = 0
  const second = await tried(["fn/echo", "--count", "25", "--seed", "11", "--json"])
  assert.deepEqual(second.out, first.out, "the same report")
  assert.deepEqual(seen.echo, firstArgs, "the same arguments in the same order")
  seen.echo.length = 0
  await tried(["fn/echo", "--count", "25", "--seed", "12", "--json"])
  assert.notDeepEqual(seen.echo, firstArgs, "another seed, other arguments")
  const unseeded = await tried(["fn/echo", "--count", "3"])
  assert.match(unseeded.out[0]!, /^fn\/echo, seed \d+, 3 calls$/, "no --seed: a fresh one, printed")
  const fresh = report(await tried(["fn/echo", "--count", "3", "--json"]))
  assert.ok(Number.isInteger(fresh.seed), "and in --json")
  seen.echo.length = 0
  await tried(["fn/echo", "--count", "3", "--seed", String(fresh.seed)])
  const again = [...seen.echo]
  seen.echo.length = 0
  await tried(["fn/echo", "--count", "3", "--seed", String(fresh.seed)])
  assert.deepEqual(seen.echo, again, "the printed seed repeats the run")
  ok("TRY3 the same --seed gives the same arguments in the same order (and the same report); without --seed a fresh seed is printed, in text and --json")

  // ---------------------------------------------------------------- TRY4 fewer calls than shape classes (criterion 4)
  const few = await tried(["fn/echo", "--count", "2", "--seed", "3", "--json"])
  expect(few, 0, "--count 2")
  const fewReport = report(few)
  const missed = fewReport.classes.filter((c) => c.calls === 0).map((c) => c.shape)
  assert.ok(missed.length > 0, "some classes not reached")
  assert.equal(few.err.length, 1)
  assert.equal(few.err[0], JSON.stringify({ shem: `--count 2 is fewer than the ${names.length} shape classes; not reached: ${missed.join(", ")}`, kind: "note" }), "named on stderr (with --json, a JSON line)")
  ok("TRY4 with --count below the number of shape classes, the classes not reached are named on stderr (and reported with 0 calls)")

  // ---------------------------------------------------------------- TRY5 actors: fresh and keyed (criterion 5)
  // (a handler runs more than once per turn, Shem's determinism check: what it saw is read without repeats)
  const once = <A>(xs: ReadonlyArray<A>) => xs.filter((x, i) => i === 0 || x !== xs[i - 1])
  const freshly = await tried(["tally", "tick", "--count", "6", "--seed", "2", "--json"])
  expect(freshly, 0, "try tally tick")
  assert.deepEqual(freshly.err, [], "memory: nothing is left behind, so nothing said")
  assert.deepEqual(report(freshly).classes.map((c) => c.shape), ["argument: true", "argument: false"], "the argument's classes, named as the argument's (a fresh actor's key is generated too)")
  paths.length = 0
  expect(await tried(["tally", "tick", "--count", "6", "--seed", "2", "--url", server.base, "--yes"]), 0, "over --url")
  const creates = paths.filter((p) => p === "/tally"), calls = paths.filter((p) => p !== "/tally")
  assert.equal(creates.length, 6, "one actor created per case")
  assert.equal(new Set(calls).size, 6, `each case's call on its own actor: ${JSON.stringify(paths)}`)
  assert.ok(paths.every((p, i) => i % 2 === 0 ? p === "/tally" : /^\/tally\/[^/]+\/tick$/.test(p)), "created, then called")
  seen.starts.length = 0; seen.ticks.length = 0
  const keyed = await tried(["tally", '{"start":10}', "tick", "--count", "5", "--seed", "2", "--json"])
  expect(keyed, 0, "try tally <key> tick")
  assert.deepEqual(once(seen.starts), [10], "one actor")
  assert.deepEqual(once(seen.ticks).map((t) => t.split(":")[0]), ["10", "11", "12", "13", "14"], "its cases in order, its state carried")
  assert.deepEqual(report(keyed).classes.map((c) => c.shape), ["true", "false"])
  paths.length = 0
  expect(await tried(["tally", '{"start":10}', "tick", "--count", "3", "--url", server.base, "--yes"]), 0, "keyed over --url")
  assert.equal(new Set(paths).size, 1, "one actor, no creation")
  usage(await tried(["tally", "null", "tick"]), /^shem: the key null does not match tally's constructor \(\{ start: integer \}\)$/, "a key that does not match")
  ok("TRY5 try <actor> <method> creates one actor per case with a generated constructor argument; try <actor> <key> <method> calls one actor, in order")

  // ---------------------------------------------------------------- TRY6 timeouts and refusals (criterion 6)
  const slow = await tried(["fn/slow", "--count", "4", "--timeout", "200ms", "--json"])
  expect(slow, 1, "a timeout is a finding")
  const slowReport = report(slow)
  const [hangs, answers] = slowReport.classes
  assert.deepEqual([hangs!.shape, answers!.shape], ["true", "false"])
  assert.ok(hangs!.calls > 0 && hangs!.timedOut === hangs!.calls && answers!.calls > 0 && answers!.results === answers!.calls, "true hangs, false answers")
  assert.equal(slowReport.findings.length, hangs!.calls)
  for (const f of slowReport.findings) assert.deepEqual([f.shape, f.argument, f.end, f.repeat], ["true", true, { timedOut: "200ms" }, "shem call fn/slow true"])
  const refused = await tried(["fn/strict", "--url", server.base, "--yes", "--count", "10", "--seed", "2", "--json"])
  expect(refused, 1, "a refusal is a finding")
  const refusedReport = report(refused)
  assert.ok(refusedReport.findings.length > 0 && refusedReport.findings.every((f) => typeof f.end.refused === "string" && !Number.isSafeInteger(f.argument)), `refused: the non-integers: ${JSON.stringify(refusedReport.findings)}`)
  assert.equal(refusedReport.findings[0]!.repeat, `shem call fn/strict ${JSON.stringify(refusedReport.findings[0]!.argument)} --url ${server.base}`, "the repeat line names --url")
  assert.equal(refusedReport.classes[0]!.refused, refusedReport.findings.length)
  // (an interruption try did not ask for: counted, and a finding (decision 636's ruling on try); the actor's crash is
  // Shem's log on stderr)
  const crashed = await tried(["tally", "crash", "--count", "4", "--seed", "1", "--json"])
  expect(crashed, 1, "an interruption is a finding")
  const crashedReport = report(crashed)
  assert.deepEqual(crashedReport.classes.map((c) => [c.shape, c.calls === c.interrupted]), [["argument: true", false], ["argument: false", true]])
  const interruptedCalls = crashedReport.classes.find((c) => c.shape === "argument: false")!.interrupted
  assert.equal(crashedReport.findings.length, interruptedCalls, "each interruption a finding")
  for (const f of crashedReport.findings) assert.deepEqual([f.argument, f.end], [false, { interrupted: NOT_BY_TRY }])
  assert.equal(crashed.err.filter((l) => /error: tally\/.* crash: a defect; its call ends interrupted: Error: false/.test(l)).length, interruptedCalls, `the actor's crashes, the host's log on stderr: ${JSON.stringify(crashed.err)}`)
  assert.match((await tried(["tally", "crash", "--count", "2", "--seed", "1"])).out[0 + 1]!, /interrupted 0/, "the interrupted column, in text")
  ok("TRY6 a call past --timeout is stopped and is a finding; a 400 to a generated argument is refused and is a finding; an interruption try did not ask for (an actor's crash) is counted and is a finding, the crash on stderr")

  // ---------------------------------------------------------------- TRY7 streams (criterion 7)
  const streamed = await tried(["fn/forever", "--count", "4", "--max-elements", "5", "--timeout", "5s", "--json"])
  expect(streamed, 0, "a stream stopped is no finding")
  assert.deepEqual(report(streamed).classes, [{ shape: "any value", calls: 4, results: 0, errors: {}, interrupted: 0, defects: 0, refused: 0, timedOut: 0, stopped: 4, unavailable: 0 }])
  const ended = await run(["try", "fn/countdown", "--count", "4", "--max-elements", "1000", "--seed", "1", "--json"], { app: cliApp })
  expect(ended, 0, "a stream read to its end")
  const endedRow = report(ended).classes[0]!
  assert.ok(endedRow.results > 0 && endedRow.results + endedRow.stopped === 4 && endedRow.defects === 0, "its end counted as a result (a countdown from a large number stopped)")
  assert.match((await tried(["fn/forever", "--count", "1", "--max-elements", "2"])).out[1]!, /stopped 1$/, "stopped, in text")
  ok("TRY7 a streaming target is read to its end or to --max-elements, then stopped, and that is no finding")

  // ---------------------------------------------------------------- TRY8 --json (criterion 8)
  assert.deepEqual(Object.keys(parsedReport), ["target", "seed", "count", "classes", "findings", "unavailable"])
  assert.deepEqual(Object.keys(parsedReport.classes[0]!), ["shape", "calls", "results", "errors", "interrupted", "defects", "refused", "timedOut", "stopped", "unavailable"])
  assert.deepEqual(Object.keys(parsedReport.findings[0]!), ["case", "shape", "argument", "end", "repeat"])
  assert.deepEqual([parsedReport.target, parsedReport.seed, parsedReport.count], ["fn/parse", 5, 20])
  assert.equal(parsed.out.length, 1, "one line in a pipe")
  assert.ok((await tried(["fn/parse", "--count", "2", "--json"], { isTTY: true })).out.length > 1, "indented on a terminal")
  const freshFinding = report(await tried(["tally", "flag", "--count", "4", "--seed", "1", "--url", server.base, "--yes", "--json"])).findings[0]
  assert.deepEqual(Object.keys(freshFinding ?? {}), ["case", "shape", "key", "argument", "end", "repeat"], "a fresh actor's finding has its key")
  assert.match(freshFinding!.repeat, /^shem call tally '\{"start":-?\d+\}' flag false --url http:\/\/127\.0\.0\.1:\d+$/, "and its repeat line calls an actor made with it")
  ok("TRY8 --json prints one object: target, seed, count, classes (each class's counts by outcome, errors by value) and findings (case, shape, key, argument, end, repeat)")

  // ---------------------------------------------------------------- TRY9 refusals (criterion 9)
  usage(await tried([]), /target/, "no target")
  for (const [args, error] of [[["nosuch", "tick"], '{"error":"no actor \\"nosuch\\""}'], [["tally", "nosuch"], '{"error":"tally has no method \\"nosuch\\""}'],
    [["fn/nosuch"], '{"error":"no function \\"nosuch\\""}']] as const) {
    const r = await tried(args)
    usage(r, /this application has|tally has: tick, crash, flag/, `try ${args.join(" ")}`)
    assert.equal(r.err[0], error)
  }
  usage(await run(["try", "counter", "feed"], { app: cliApp }), /^shem: counter feed receives elements while it runs: try cannot call it/, "a receiving method")
  usage(await tried(["fn/stamp"]), /^shem: fn\/stamp: its argument has nothing to generate from \(no generator for an unsupported Declaration\): give the Schema an arbitrary annotation/, "a Schema with nothing to generate from")
  usage(await tried(["fn/picky"]), /^shem: fn\/picky: its Schema's filters rejected every value tried$/, "a filter that rejects every value")
  usage(await shem(["try", "fn/echo"], tempDir(join(root, ".cli-try-"))), /^shem: try reads the application's definitions, so it needs its module/, "no module")
  usage(await tried(["fn/echo", "--url", server.base]), /^shem: try makes real calls on http:\/\/127\.0\.0\.1:\d+: give --yes/, "--url off a terminal without --yes")
  for (const n of ["0", "-1"]) usage(await tried(["fn/echo", "--count", n]), /is not a positive integer/, `--count ${n}`)
  usage(await tried(["fn/echo", "--count", "x"]), /count/, "--count x")
  usage(await tried(["fn/echo", "--timeout", "soon"]), /is not a duration/, "--timeout soon")
  usage(await tried(["fn/echo", "--max-elements", "0"]), /is not a positive integer/, "--max-elements 0")
  usage(await tried(["fn/parse", "x"]), /^shem: try fn\/parse takes no more words/, "words after fn/<name>")
  usage(await tried(["tally", "a", "b", "c"]), /an actor's target is <actor> <method>/, "too many words")
  // (a persistent store: asked on a terminal, refused off one)
  const db = join(tempDir(join(root, ".cli-try-")), "store.db")
  const persistent = persistentApp(db)
  usage(await run(["try", "fn/echo", "--count", "2"], { app: persistent }), /^shem: try makes real calls on this application's store: give --yes/, "a persistent store, off a terminal")
  const asked = await run(["try", "fn/echo", "--count", "2"], { app: persistent, stdinIsTTY: true, stdin: "n\n" })
  usage(asked, /^try 2 calls of fn\/echo on this application's store\? \[y\/N\]\nshem: not confirmed: no calls made$/, "a refused confirmation")
  const yes = await run(["try", "fn/echo", "--count", "2"], { app: persistent, stdinIsTTY: true, stdin: "y\n" })
  expect(yes, 0, "confirmed")
  assert.equal(yes.out[0], `fn/echo, seed ${yes.out[0]!.split(" ")[2]!.replace(",", "")}, 2 calls`)
  expect(await run(["try", "fn/echo", "--count", "2", "--yes"], { app: persistent }), 0, "--yes")
  // (a named target, from shem.json: asked too)
  const proj = tempDir(join(root, ".cli-try-"))
  writeFileSync(join(proj, "shem.json"), JSON.stringify({ targets: { stage: { url: server.base, app: appPath } } }))
  usage(await shem(["try", "fn/echo", "--target", "stage", "--count", "1"], proj), /give --yes/, "--target without --yes")
  const staged = await shem(["try", "fn/echo", "--target", "stage", "--count", "1", "--yes", "--json"], proj)
  expect(staged, 0, "--target --yes")
  ok("TRY9 refusals exit 2: no target; no such actor, method or function; a receiving target; a Schema with nothing to generate from; no module; --count 0; no --yes off a terminal with --url, --target or a persistent store (a prompt on one)")

  // ---------------------------------------------------------------- TRY10 no application, cut off, not authorized (criterion 10)
  const broken = await run(["try", "fn/ping", "--count", "2", "--app", join(root, "dist", "test", "cli-app-broken.js")])
  expect(broken, 3, "an application that does not start")
  assert.match(broken.err.join("\n"), /the application did not start: the database is not there/)
  // (a server that answers three requests, then closes each connection unanswered)
  let served = 0
  const halfway = await serve(handle, () => ++served > 3)
  const cut = await tried(["fn/echo", "--url", halfway.base, "--yes", "--count", "10", "--seed", "1"])
  expect(cut, 3, "a server that stops answering part way")
  assert.equal(cut.out[0], "fn/echo, seed 1, 3 calls", "the partial report on stdout")
  assert.match(cut.err.join("\n"), /^shem: the connection to http:\/\/127\.0\.0\.1:\d+ was lost/)
  const tokened = await serve(Http.verified((request) => Effect.succeed(request.headers.get("authorization") === "Bearer t0k"))(handle))
  const denied = await tried(["fn/echo", "--url", tokened.base, "--yes", "--count", "3", "--seed", "1"])
  expect(denied, 4, "401")
  assert.equal(denied.out[0], "fn/echo, seed 1, 0 calls")
  expect(await tried(["fn/echo", "--url", tokened.base, "--yes", "--count", "3", "-H", "Authorization: Bearer t0k"]), 0, "with the token")
  ok("TRY10 an application that does not start, or a --url that stops answering part way, exits 3 (the partial report on stdout); 401 exits 4")

  // ---------------------------------------------------------------- TRY11 fresh actors left behind (criterion 11)
  const left = await tried(["tally", "tick", "--url", server.base, "--yes", "--count", "4"])
  expect(left, 0, "fresh actors on a deployment")
  assert.deepEqual(left.err, [`shem: note: 4 fresh tally actors were left on ${server.base}`], "counted on stderr")
  const leftMemory = await run(["try", "tally", "tick", "--count", "2", "--yes"], { app: application })
  assert.deepEqual(leftMemory.err, [], "none said on memory")
  ok("TRY11 fresh actors left on a persistent store or deployment are counted on stderr")

  // ---------------------------------------------------------------- TRY12 help (criterion 12)
  const help = await run(["try", "--help"])
  expect(help, 0, "try --help")
  for (const l of ["--count n", "--seed s", "--timeout duration", "--max-elements n", "--json", "--yes", "(a fresh actor per case)", "covering each shape"])
    assert.ok(help.out.some((x) => x.includes(l)), `try --help says ${l}`)
  assert.ok((await run(["--help"])).out.some((l) => l.trim().startsWith("try ")), "shem --help lists try")
  ok("TRY12 shem try --help matches the sketch: its forms, flags and description; shem --help lists it")

  // ---------------------------------------------------------------- TRY13 a result its Schema refuses (decision 636)
  // (a crash of the call, decision 636: the implementation returned, and its result does not encode, so its host reports
  // it in `defectReport`'s wording and the call ends interrupted, on every path alike, decision 391: `executeCall`'s,
  // which a call made with a key runs through its provider's table, and `Http.handler`'s own encoding; try's finding is
  // a crash's. Before ticket 118's F1 it was the server's own 500, a `defect` finding: an expectation that held only
  // because a call with a key ran in the handler's process, not through the table)
  const loose = await tried(["fn/loose", "--count", "6", "--seed", "1", "--json"])
  expect(loose, 1, "a result its Schema refuses is a finding")
  const looseReport = report(loose)
  const refusedRow = looseReport.classes.find((c) => c.shape === "false")
  assert.ok(refusedRow !== undefined && refusedRow.calls > 0 && refusedRow.interrupted === refusedRow.calls && refusedRow.defects === 0,
    `a result its Schema refuses is not a crash's finding: ${JSON.stringify(looseReport.classes)}`)
  assert.equal(looseReport.classes.find((c) => c.shape === "true")?.interrupted, 0, "a result that encodes is no finding")
  assert.equal(looseReport.findings.length, refusedRow.calls, "one finding per refused result")
  for (const f of looseReport.findings) {
    assert.deepEqual(f.end, { interrupted: NOT_BY_TRY }, "a refused result's finding: a crash's")
    assert.equal(f.repeat, "shem call fn/loose false", "its repeat line")
  }
  const refusedLines = loose.err.filter((l) => l.includes("loose: a defect; its call ends interrupted: its result does not encode"))
  assert.equal(refusedLines.length, refusedRow.calls, `each refused result reported by the host on stderr, as a crash is: ${JSON.stringify(loose.err)}`)
  const looseText = await tried(["fn/loose", "--count", "6", "--seed", "1"])
  assert.ok(looseText.out.some((l) => /^finding: case \d+ \(seed 1\), false: interrupted, not by try \(a crash or a provider stop; see the host's log\)$/.test(l)), `the finding's line: ${JSON.stringify(looseText.out)}`)
  ok("TRY13 a function whose result its Schema refuses is a crash's finding (its call interrupted, the crash reported on stderr, decision 636), each with its repeat line; a result that encodes is none")

  // ---------------------------------------------------------------- TRY14 an Unavailable on memory: listed, no finding
  // (an Unavailable is the provider's state, not the user's code: never a finding, ran or not; listed apart with what
  // was unavailable, its reason, ran and via. Here `passon` passes one on, a 500 carrying `unavailable`, on memory)
  const passed = await tried(["fn/passon", "--count", "6", "--seed", "1", "--json"])
  const passedReport = report(passed)
  assert.equal(passed.code, 0, `an Unavailable is no finding: exit ${passed.code}, not 0 (${JSON.stringify(passedReport.findings)})`)
  assert.deepEqual(passedReport.findings, [], "an Unavailable is no finding: no findings")
  const passedTrue = passedReport.classes.find((c) => c.shape === "true")!
  assert.ok(passedTrue.calls > 0 && passedTrue.unavailable === passedTrue.calls && passedTrue.defects === 0, `counted unavailable, not defect: ${JSON.stringify(passedTrue)}`)
  assert.equal(passedReport.unavailable.length, passedTrue.calls, "each listed")
  for (const u of passedReport.unavailable)
    assert.deepEqual([u.argument, u.kind, u.name, u.reason._tag, u.ran, u.via], [true, "function", "passon-inner", "NotHosted", true, "callee"], `listed with what was unavailable, its reason, ran and via: ${JSON.stringify(u)}`)
  const passedText = await tried(["fn/passon", "--count", "6", "--seed", "1"])
  assert.ok(passedText.out.includes(`${passedTrue.calls} call${passedTrue.calls === 1 ? "" : "s"} unavailable (not exercised)`), `the summary line: ${JSON.stringify(passedText.out)}`)
  assert.ok(passedText.out.some((l) => /^unavailable: case \d+ \(seed 1\), true: fn\/passon-inner NotHosted \(ran: true, via callee\)$/.test(l)), `each listed in text: ${JSON.stringify(passedText.out)}`)
  ok("TRY14 an Unavailable a function passes on (on memory, a 500 carrying unavailable, ran: true) is listed apart with its reason, ran and via, counted, and no finding: exit 0")

  await try15()

  // ---------------------------------------------------------------- TRY16 crashes and Unavailables together
  const mixed = await answering((a) => a === true
    ? new Response(JSON.stringify({ interrupted: true }), { status: 409, headers: { "content-type": "application/json" } })
    : new Response(JSON.stringify(gone(false)), { status: 503, headers: { "content-type": "application/json", "retry-after": "1" } }))
  const mixedRun = await tried(["fn/slow", "--url", mixed.base, "--yes", "--count", "6", "--seed", "1"])
  assert.equal(mixedRun.code, 1, `crashes beside Unavailables: exit ${mixedRun.code}, not 1`)
  const mixedJson = report(await tried(["fn/slow", "--url", mixed.base, "--yes", "--count", "6", "--seed", "1", "--json"]))
  assert.ok(mixedJson.findings.length > 0 && mixedJson.findings.every((f) => "interrupted" in f.end), "the crashes the findings")
  assert.ok(mixedRun.out.includes(`${mixedJson.unavailable.length} call${mixedJson.unavailable.length === 1 ? "" : "s"} unavailable (not exercised)`) && mixedJson.unavailable.length > 0, `the Unavailables counted on the summary line: ${JSON.stringify(mixedRun.out)}`)
  ok("TRY16 crashes beside Unavailables: the crashes are the findings (exit 1), the Unavailables counted on their summary line")

  mixed.server.close()
  server.server.close(); halfway.server.close(); tokened.server.close()
  await Effect.runPromise(Scope.close(scope, Exit.void))
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
