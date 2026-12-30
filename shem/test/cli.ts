// The `shem` command (src/shem/Cli.ts, the rulings in research/shem-cli-design.md): every command, key form, argument
// form and its refusals, every exit code, and stdout and stderr apart. Most runs are in this process (`Cli.run` over
// test Console and Stdio services, test/cli-capture.ts); the rest spawn bin/shem.mjs, for what only a process has:
// its working folder (package.json), a pipe between two commands, a signal, a `.ts` module loaded by Node.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { Readable } from "node:stream"
import { DatabaseSync } from "node:sqlite"
import { Context, Effect, Layer, Scope, Exit } from "effect"
import { Http } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"
import * as Targets from "../src/shem/cli/targets.js"
import application, { Counter, Ticker, Greet, Boom, Countdown, Double, Whose, env } from "./cli-app.js"
import { methodOf } from "../src/shem/internal/host.js"
import { fromJson } from "../src/shem/internal/json.js"
import { capturedPromise as run, checked, type Captured, type CaptureOptions } from "./cli-capture.js"
import { tempDir } from "./temp.js"
import { Validator } from "@seriousme/openapi-schema-validator"
import { guardUnfinished } from "./unfinished.js"
import { ledgerRows, ledgerSettled } from "./ledger.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("cli")

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const appPath = join(root, "dist", "test", "cli-app.js")
/** In process, over test/cli-app.ts. */
const call = (args: ReadonlyArray<string>, options: CaptureOptions = {}) => run(args, { app: application, ...options })
/** bin/shem.mjs in a process of its own. */
const shem = (args: ReadonlyArray<string>, options: { readonly cwd?: string; readonly env?: Record<string, string>; readonly input?: string; readonly notShem?: boolean } = {}) =>
  new Promise<Captured>((done, failed) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd: options.cwd ?? root, env: { PATH: process.env.PATH ?? "", ...options.env } })
    let out = "", err = ""
    child.stdout.on("data", (b) => { out += b })
    child.stderr.on("data", (b) => { err += b })
    child.stdin.end(options.input ?? "")
    child.on("close", (code) => { try { done(checked(args, { code: code ?? -1, out: lines(out), err: lines(err) }, { notShem: options.notShem ?? false })) } catch (e) { failed(e) } })
  })
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sh = (command: string) => new Promise<Captured>((done) => {
  const child = spawn("sh", ["-c", command], { cwd: root, env: { PATH: process.env.PATH ?? "" } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
const expect = (got: Captured, want: { code: number; out?: ReadonlyArray<string>; err?: ReadonlyArray<string> | RegExp }, what: string) => {
  assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
  if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
  if (want.err instanceof RegExp) assert.match(got.err.join("\n"), want.err, `${what}: stderr`)
  else if (want.err !== undefined) assert.deepEqual(got.err, want.err, `${what}: stderr`)
}
const usage = (got: Captured, err: RegExp, what: string) => expect(got, { code: 2, out: [], err }, what)

/** A Node HTTP server around a fetch handler. */
const serve = async (handle: Http.Handler): Promise<{ readonly base: string; readonly server: Server }> => {
  const server = createServer((req, res) => {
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

let version = ""
const main = async () => {
  // ---------------------------------------------------------------- CLI1 help, version, mistakes
  version = (JSON.parse((await import("node:fs")).readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version
  for (const args of [["-h"], ["--help"], ["call", "--help"], ["list", "-h"], ["attach", "--help"]]) {
    const r = await run(args)
    assert.equal(r.code, 0, `${args.join(" ")}: exit ${r.code}`)
    assert.ok(r.out.some((l) => l.includes("USAGE")) && r.err.length === 0, `${args.join(" ")} prints the usage on stdout only`)
  }
  assert.ok((await run(["--help"])).out.some((l) => l.includes("4 not authorized")), "--help states the exit codes")
  assert.ok((await run(["--help"])).out.some((l) => l.includes("{\"element\":...}, then {\"result\":...}")), "--help states the streaming convention")
  expect(await run(["--version"]), { code: 0, out: [`shem v${version}`], err: [] }, "--version")
  for (const [args, what] of [[[], "shem alone"], [["go"], "an unknown command"], [["call", "counter", "null", "next", "--nope"], "an unknown flag"], [["call"], "a missing target"]] as const) {
    const r = await run(args)
    assert.equal(r.code, 2, `${what}: exit ${r.code}`)
    assert.deepEqual(r.out, [], `${what}: stdout is empty`)
    if (args.length === 0) assert.ok(r.err.some((l) => l.includes("USAGE")), `${what}: the usage on stderr`)
    else assert.match(r.err.join("\n"), /^shem: [^\n]+\nshem: see 'shem( \w+)? --help'$/, `${what}: one line saying what is wrong, and where the usage is`)
  }
  ok("CLI1 -h, --help and <command> --help print the usage on stdout (exit 0); --version prints Shem's version; shem alone prints it on stderr, a mistake one line (exit 2)")

  // ---------------------------------------------------------------- CLI2 calls, stdout and stderr apart
  expect(await call(["call", "counter", '{"start":41}', "next"]), { code: 0, out: ["42"], err: [] }, "a result")
  expect(await call(["call", "counter", '{"start":0}', "add", '{"by":2}']), { code: 0, out: ["2"], err: [] }, "a JSON argument")
  expect(await call(["call", "counter", '{"start":0}', "fail"]), { code: 1, out: [], err: ['{"error":"nope"}'] }, "a typed error on stderr")
  expect(await call(["call", "counter", '{"start":7}', "reset"]), { code: 0, out: ["null"], err: [] }, "a void result prints null")
  expect(await call(["call", "ticker", "null", "count", "to:=2"]), { code: 0, out: ['{"element":1}', '{"element":2}', '{"result":"done"}'], err: [] }, "a stream, line by line")
  expect(await call(["call", "ticker", "null", "stopAt", "to:=2"]), { code: 1, out: ['{"element":1}', '{"element":2}'], err: ['{"error":"stopped"}'] }, "a stream ending in an error: its elements on stdout, its end on stderr")
  ok("CLI2 call: a result, an error, a void result (null) and streams, results on stdout and errors on stderr, exit 0 and 1")

  // ---------------------------------------------------------------- CLI3 key forms
  expect(await call(["call", "counter", '{ "start" : 1 }', "next"]), { code: 0, out: ["2"] }, "a key as JSON")
  expect(await call(["call", "counter", 'arg:{"start":1}', "next"]), { code: 0, out: ["2"] }, "a key as Shem prints it, arg:")
  expect(await call(["call", "ticker", "null", "count", "to:=1"]), { code: 0, out: ['{"element":1}', '{"result":"done"}'] }, "null, a singleton")
  expect(await call(["call", "ticker", "arg:", "count", "to:=1"]), { code: 0, out: ['{"element":1}', '{"result":"done"}'] }, "arg:, a singleton as Shem prints it")
  usage(await call(["call", "counter", "alice", "next"]), /the key "alice" is none of: .*null for a singleton.*'"alice"'/, "a bare word is refused, its quoted spelling shown")
  usage(await call(["call", "counter", "{start:0}", "next"]), /the key "\{start:0\}" is none of: the constructor's argument as JSON/, "a word that is no JSON is refused")
  expect(await call(["call", "counter", '{"start":"x"}', "next"]), { code: 2, out: [],
    err: ['{"error":"the key does not match the actor\'s constructor","issues":[{"message":"Expected number, got \\"x\\"","path":["start"]}]}'] }, "a key that does not decode: issues")
  expect(await call(["call", "counter", "create:never-made", "next"]), { code: 2, out: [], err: ['{"error":"no actor \\"counter\\" with key \\"create:never-made\\""}'] }, "a created key never created")
  usage(await call(["call", "counter", "null"]), /an actor's method is <actor> <key> <method>, a function fn\/<name>/, "a key without a method")
  ok("CLI3 keys: JSON (the constructor's argument), null (a singleton), arg: and create: as Shem prints them; a bare word refused with its quoted spelling; a key that does not decode, with issues")

  // ---------------------------------------------------------------- CLI4 argument forms
  const dir = tempDir(join(root, ".cli-test-"))
  writeFileSync(join(dir, "by.json"), '{"by":5}')
  writeFileSync(join(dir, "bad.json"), "{by:5}")
  expect(await call(["call", "counter", '{"start":0}', "add", "by:=3"]), { code: 0, out: ["3"] }, "name:=json")
  expect(await call(["call", "fn/greet", "name=Ada"]), { code: 0, out: ['"Hello, Ada!"'] }, "name=text")
  expect(await call(["call", "fn/greet", "name=1.0"]), { code: 0, out: ['"Hello, 1.0!"'] }, "name=text stays a string (no guessing)")
  expect(await call(["call", "fn/greet", "name:=\"Bo\""]), { code: 0, out: ['"Hello, Bo!"'] }, "name:=json, a JSON string")
  expect(await call(["call", "counter", '{"start":0}', "add", `@${join(dir, "by.json")}`]), { code: 0, out: ["5"] }, "@file")
  expect(await call(["call", "counter", '{"start":0}', "add", "@-"], { stdin: '{"by":9}\n' }), { code: 0, out: ["9"] }, "@-, stdin")
  expect(await call(["call", "fn/double", "-1"]), { code: 0, out: ["-2"], err: [] }, "a negative number is an argument, not a flag")
  expect(await call(["call", "fn/double", "-2.5e3"]), { code: 0, out: ["-5000"] }, "a negative number with an exponent")
  expect(await call(["call", "counter", '{"start":0}', "add", "by:=-1"]), { code: 0, out: ["-1"] }, "a negative number in a pair")
  expect(await call(["call", "counter", '{"start":0}', "add", "--", '{"by":4}']), { code: 0, out: ["4"] }, "-- ends the flags")
  usage(await call(["call", "counter", '{"start":0}', "add", '{"by":2}', "by:=2"]), /not several of them/, "a JSON word and pairs: two sources")
  usage(await call(["call", "counter", '{"start":0}', "add", `@${join(dir, "by.json")}`, "by:=2"]), /not several of them/, "@file and pairs: two sources")
  usage(await call(["call", "counter", '{"start":0}', "add", '{"by":2}', '{"by":3}']), /not several of them/, "two JSON words")
  usage(await call(["call", "counter", '{"start":0}', "add", "by:=1", "by:=2"]), /"by" is given twice/, "a repeated name")
  usage(await call(["call", "counter", '{"start":0}', "add", "=2"]), /has no name before its =/, "an empty name")
  usage(await call(["call", "counter", '{"start":0}', "add", "by:=two"]), /after := is not JSON/, "a := value that is not JSON")
  usage(await call(["call", "counter", '{"start":0}', "add", "by"]), /is not an argument: JSON/, "a word of no form")
  usage(await call(["call", "counter", '{"start":0}', "add", `@${join(dir, "missing.json")}`]), /^shem: cannot read \S*missing\.json: no such file$/, "@file that is not there")
  usage(await call(["call", "counter", '{"start":0}', "add", `@${join(dir, "bad.json")}`]), /read from .*bad\.json is not JSON/, "@file that is not JSON")
  usage(await call(["call", "counter", '{"start":0}', "add", "@-"], { stdin: "by=2" }), /read from stdin is not JSON/, "@- that is not JSON")
  ok("CLI4 arguments: one JSON word, @file, @- (stdin), name=text and name:=json pairs, negative numbers, --; two sources, a repeated or empty name, a bad := value, a word of no form and unreadable files refused (exit 2)")

  // ---------------------------------------------------------------- CLI5 errors that name the wrong part, and hints
  expect(await call(["call", "nosuch", "null", "next"]), { code: 2, out: [],
    err: ['{"error":"no actor \\"nosuch\\""}', "shem: this application has: counter, ticker, fn/greet, fn/boom, fn/countdown, fn/double, fn/whose"] }, "no such actor")
  expect(await call(["call", "counter", '{"start":0}', "nosuch"]), { code: 2, out: [],
    err: ['{"error":"counter has no method \\"nosuch\\""}',
      "shem: counter has: next, add, fail, reset, feed"] }, "no such method")
  expect(await call(["call", "fn/nosuch"]), { code: 2, out: [], err: ['{"error":"no function \\"nosuch\\""}', "shem: this application has: counter, ticker, fn/greet, fn/boom, fn/countdown, fn/double, fn/whose"] }, "no such function")
  expect(await call(["call", "counter", '{"start":0}', "add", "by=x"]), { code: 2, out: [],
    err: ['{"error":"the argument does not match the method\'s Schema","issues":[{"message":"Expected number, got \\"x\\"","path":["by"]}]}'] }, "an argument that does not decode: issues")
  usage(await call(["call", "counter", '{"start":0}', "feed", "@-"], { stdin: "1" }), /counter feed receives elements while it runs: receiving methods cannot be called from the command line yet/, "a receiving method is refused")
  usage(await call(["trigger", "counter", '{"start":0}', "feed"]), /receiving methods cannot be called from the command line yet/, "a receiving method is refused by trigger too")
  ok("CLI5 errors name the wrong part (no actor, no method, no function, issues for a bad argument), with a hint line from the module; a receiving method is refused (exit 2)")

  // ---------------------------------------------------------------- CLI6 functions (ticket 39)
  expect(await call(["call", "fn/greet", '{"name":"Cy"}']), { code: 0, out: ['"Hello, Cy!"'], err: [] }, "a function")
  expect(await call(["call", "fn/boom"]), { code: 1, out: [], err: ['{"error":"boom"}'] }, "a failing function")
  expect(await call(["call", "fn/countdown", "from:=2"]), { code: 0, out: ['{"element":2}', '{"element":1}', '{"result":"liftoff"}'] }, "a streaming function")
  usage(await call(["call", "fn/"]), /the function's name is missing/, "fn/ without a name")
  const fnsOnly = await import("./cli-app.js").then((m) => m.functionsOnly)
  expect(await run(["call", "fn/greet", "name=Fn"], { app: fnsOnly }), { code: 0, out: ['"Hello, Fn!"'] }, "an application of functions only")
  ok("CLI6 fn/<name>: a plain, a failing and a streaming function; an unknown one and a missing name are mistakes")

  // ---------------------------------------------------------------- CLI7 terminal and pipe
  expect(await call(["call", "counter", '{"start":0}', "add", "by:=1"], { isTTY: true }), { code: 0, out: ["1"] }, "a number on a terminal")
  const pretty = await call(["call", "fn/greet", "name=Tty"], { isTTY: true })
  assert.deepEqual(pretty.out, ['"Hello, Tty!"'])
  const created = await call(["create", "counter", "start:=1"], { isTTY: true })
  assert.equal(created.code, 0)
  assert.equal(created.out[0], "{")
  assert.match(created.out[1]!, /^ {2}"key": "create:[0-9a-f-]+"$/, "indented on a terminal")
  assert.equal(created.out[2], "}")
  const piped = await call(["create", "counter", "start:=1"])
  assert.match(piped.out.join("\n"), /^\{"key":"create:[0-9a-f-]+"\}$/, "compact in a pipe")
  expect(await call(["call", "ticker", "null", "count", "to:=1"], { isTTY: true }), { code: 0, out: ['{"element":1}', '{"result":"done"}'] }, "a stream stays one line per element on a terminal")
  expect(await call(["call", "counter", '{"start":0}', "add", "by=x"], { isTTY: true }), { code: 2, out: [],
    err: ['{"error":"the argument does not match the method\'s Schema","issues":[{"message":"Expected number, got \\"x\\"","path":["by"]}]}'] }, "stderr's JSON is one line on a terminal")
  const listedTty = await call(["list", "ticker", "--json"], { isTTY: true })
  assert.ok(listedTty.out.length > 1 && listedTty.out[0] === "{", "list --json is indented on a terminal")
  ok("CLI7 output: indented JSON on a terminal, compact in a pipe; streams and stderr always one line")

  // ---------------------------------------------------------------- CLI8 create, trigger, submit, attach (in process)
  const MEMORY = (what: string) => `shem: note: this application is on ShemProvider.memory, which keeps nothing past this process: ${what} ends with it; to keep it, run the application with shem serve and add its --url`
  expect(await call(["trigger", "counter", '{"start":0}', "next"]), { code: 0, out: ["null"], err: [MEMORY("a call triggered")] }, "trigger: 202, null")
  const timed = await call(["trigger", "fn/greet", "name=Later", "--at", "2999-12-24T09:00:00Z"])
  expect(timed, { code: 0 }, "trigger fn/<name> --at")
  assert.match(timed.out.join("\n"), /^\{"function":"greet","timer":"t-[^"]+"\}$/, "trigger --at prints its timer's reference")
  const badAt = await call(["trigger", "counter", '{"start":0}', "next", "--at", "tomorrow"])
  assert.equal(badAt.code, 2)
  assert.deepEqual(badAt.err, ['shem: --at "tomorrow" is not an RFC 3339 date-time (2026-12-24T09:00:00Z)', "shem: see 'shem trigger --help'"], "--at takes RFC 3339 only, said in one line")
  usage(await call(["trigger", "ticker", "null", "count", "to:=1", "--at", "2999-12-24T09:00:00Z"]), /^shem: ticker count streams, so it cannot be triggered \(its elements need a caller\): call it instead$/, "a streaming method cannot be triggered at a time")
  const receipt = await call(["submit", "counter", '{"start":10}', "add", "by:=5"])
  assert.equal(receipt.code, 0)
  const r = JSON.parse(receipt.out[0]!) as { actor: { actor: string; key: string }; method: string; handle: string }
  assert.deepEqual([r.actor.actor, r.actor.key, r.method], ["counter", 'arg:{"start":10}', "add"], "submit prints the receipt")
  usage(await call(["attach", "{nope"]), /a receipt is JSON, @file or @-/, "attach of no JSON")
  usage(await call(["attach", '{"actor":1}']), /not a receipt/, "attach of JSON that is no receipt")
  usage(await call(["create", "counter", "start=x", "start=y"]), /"start" is given twice/, "create's argument is checked as call's")
  expect(await call(["create", "nosuch"]), { code: 2, out: [], err: ['{"error":"no actor \\"nosuch\\""}', "shem: this application has: counter, ticker, fn/greet, fn/boom, fn/countdown, fn/double, fn/whose"] }, "create of no actor")
  ok("CLI8 trigger prints null (with --at its timer's reference) and exits 0; submit prints a receipt; create prints the key; a bad --at, receipt or argument is a mistake")

  // ---------------------------------------------------------------- CLI9 the module: --app, $SHEM_APP, package.json
  const appDir = join(dir, "project")
  mkdirSync(join(appDir, "sub", "deeper"), { recursive: true })
  writeFileSync(join(appDir, "app.mjs"), `export { default } from ${JSON.stringify(appPath)}\n`)
  writeFileSync(join(appDir, "package.json"), JSON.stringify({ name: "p", shem: { app: "./app.mjs" } }))
  writeFileSync(join(dir, "other.mjs"), `export { default } from ${JSON.stringify(join(root, "dist", "test", "cli-app-broken.js"))}\n`)
  expect(await run(["call", "fn/greet", "name=Env"], { env: { SHEM_APP: appPath } }), { code: 0, out: ['"Hello, Env!"'] }, "$SHEM_APP")
  expect(await run(["call", "fn/greet", "name=Flag", "--app", appPath], { env: { SHEM_APP: join(dir, "other.mjs") } }), { code: 0, out: ['"Hello, Flag!"'] }, "--app over $SHEM_APP")
  expect(await run(["--app", appPath, "call", "fn/greet", "name=Before"]), { code: 0, out: ['"Hello, Before!"'] }, "--app before the command")
  expect(await shem(["call", "fn/greet", "name=Pkg"], { cwd: join(appDir, "sub", "deeper") }), { code: 0, out: ['"Hello, Pkg!"'], err: [] }, "the nearest package.json's shem.app, walking up")
  expect(await shem(["call", "fn/ping"], { cwd: appDir, env: { SHEM_APP: join(dir, "other.mjs") } }), { code: 3, out: [], err: /did not start/ }, "$SHEM_APP over package.json")
  usage(await shem(["call", "fn/greet"], { cwd: dir }), /no application module: give --app <module>, set \$SHEM_APP, or add "shem": \{"app": .*\} to package.json/, "no module anywhere names all three sources")
  writeFileSync(join(dir, "package.json"), JSON.stringify({ shem: "./app.mjs" }))
  usage(await shem(["call", "fn/greet"], { cwd: dir }), /"shem" is not \{"app": "<module>"\}/, "a shem field that is not an object")
  usage(await run(["call", "fn/greet", "--app", join(dir, "nope.js")]), /cannot load .*nope\.js/, "a module that does not load")
  usage(await run(["call", "fn/greet", "--app", join(root, "dist", "test", "cli-bad.js")]), /does not default-export Cli\.app\(definitions, layer\)/, "a module without Cli.app")
  expect(await run(["call", "fn/ping", "--app", join(root, "dist", "test", "cli-app-broken.js")]), { code: 3, out: [], err: ["shem: the application did not start: the database is not there"] }, "an application that does not start: exit 3")
  ok("CLI9 the module: --app over $SHEM_APP over the nearest package.json's \"shem\": {\"app\"}; none, a bad field, a module that does not load or export Cli.app are mistakes; one that does not start exits 3")

  // ---------------------------------------------------------------- CLI10 list
  expect(await call(["list"]), { code: 0, out: ["counter { start: number }", "ticker null", "fn/greet { name: string } -> string", 'fn/boom -> string, error "boom"',
    "fn/countdown { from: number } -> string, emits number", "fn/double number -> number", "fn/whose -> string"], err: [] }, "list")
  expect(await call(["list", "counter"]), { code: 0, out: ["next -> number", "add { by: number } -> number", 'fail -> void, error "nope"', "reset -> void", "feed -> number, receives number"] }, "list <actor>")
  expect(await call(["list", "ticker"]), { code: 0, out: ["count { to: number } -> string, emits number", 'stopAt { to: number } -> void, emits number, error "stopped"'] }, "list <actor> with streams")
  const listed = JSON.parse((await call(["list", "--json"])).out.join("\n")) as { actors: Array<{ name: string; key: unknown; methods: Array<{ name: string; argument?: unknown; result: unknown; error?: unknown; receives?: unknown }> }>; functions: Array<{ name: string }> }
  assert.deepEqual(listed.actors.map((a) => a.name), ["counter", "ticker"])
  assert.deepEqual(listed.functions.map((f) => f.name), ["greet", "boom", "countdown", "double", "whose"])
  assert.deepEqual(listed.actors[1]!.key, { type: "null" }, "a singleton's key is null")
  const add = listed.actors[0]!.methods.find((m) => m.name === "add")!
  assert.equal((add.argument as { type: string }).type, "object", "a method's argument as its JSON Schema")
  assert.ok(listed.actors[0]!.methods.find((m) => m.name === "feed")!.receives !== undefined)
  const one = JSON.parse((await call(["list", "counter", "--json"])).out.join("\n")) as { name: string; methods: ReadonlyArray<unknown> }
  assert.deepEqual([one.name, one.methods.length], ["counter", 5], "list <actor> --json")
  expect(await call(["list", "nosuch"]), { code: 2, out: [], err: ['{"error":"no actor \\"nosuch\\""}', "shem: this application has: counter, ticker, fn/greet, fn/boom, fn/countdown, fn/double, fn/whose"] }, "list of no actor")
  usage(await run(["list", "--url", "http://127.0.0.1:9"]), /list reads the application's definitions, so it needs its module/, "list without a module")
  ok("CLI10 list: actors with their keys' types and functions with signatures, an actor's methods, --json with JSON Schemas; no actor or no module is a mistake")

  // ---------------------------------------------------------------- CLI11 --url: a served Http.handler, headers, signatures
  const scope = Effect.runSync(Scope.make())
  const context = await Effect.runPromise(Layer.buildWithScope(env, scope)) as Context.Context<never>
  const handle = await Effect.runPromise(Effect.provideContext(Http.handler(Counter, Ticker, Greet, Boom, Countdown, Double, Whose) as Effect.Effect<Http.Handler, never, never>, context))
  const plain = await serve(handle)
  const signed = await serve(Http.verified(Http.hmacSha256({ header: "x-signature", secret: "s3cret", prefix: "sha256=" }))(handle))
  const tokened = await serve(Http.verified((request) => Effect.succeed(request.headers.get("authorization") === "Bearer t0k"))(handle))
  const html = await serve(async () => new Response("<html>502 Bad Gateway</html>", { status: 502, headers: { "content-type": "text/html" } }))
  // the same calls in process and over --url: the same output and exit codes
  const same: ReadonlyArray<ReadonlyArray<string>> = [
    ["call", "counter", '{"start":100}', "next"], ["call", "counter", '{"start":0}', "fail"], ["call", "counter", '{"start":0}', "nosuch"],
    ["call", "nosuch", "null", "x"], ["call", "ticker", "null", "count", "to:=3"], ["call", "ticker", "null", "stopAt", "to:=1"],
    ["call", "fn/greet", "name=Url"], ["call", "fn/boom"], ["call", "fn/countdown", "from:=2"], ["call", "fn/nosuch"],
    ["call", "counter", '{"start":0}', "add", "by=x"], ["call", "counter", '{"start":"x"}', "next"], ["trigger", "counter", '{"start":200}', "next"],
    ["call", "counter", "alice", "next"], ["call", "fn/double", "-4"]
  ]
  for (const args of same) {
    // (but the note that a memory application keeps nothing past the process: said only in process)
    const local = await call(args), remote = await call([...args, "--url", plain.base])
    assert.deepEqual(remote, { ...local, err: local.err.filter((l) => !l.startsWith("shem: note:")) }, `${args.join(" ")}: the same in process and over --url`)
  }
  // without the module: the same output, without the hint lines
  const bare = await run(["call", "counter", '{"start":0}', "nosuch", "--url", plain.base])
  expect(bare, { code: 2, out: [], err: [(await call(["call", "counter", '{"start":0}', "nosuch"])).err[0]!] }, "over --url without the module: no hint")
  expect(await run(["call", "fn/greet", "name=Env"], { env: { SHEM_URL: plain.base } }), { code: 0, out: ['"Hello, Env!"'] }, "$SHEM_URL")
  // create, then call the key it printed; trigger, then see it applied
  const made = JSON.parse((await run(["create", "counter", "start:=5", "--url", plain.base])).out[0]!) as { key: string }
  expect(await run(["call", "counter", made.key, "next", "--url", plain.base]), { code: 0, out: ["6"] }, "a created key, as create printed it")
  expect(await run(["trigger", "counter", made.key, "add", "by:=10", "--url", plain.base]), { code: 0, out: ["null"] }, "trigger over --url")
  let after = ""
  for (let i = 0; i < 50 && after !== "17"; i++) { after = (await run(["call", "counter", made.key, "next", "--url", plain.base])).out[0]!; if (after !== "17") await new Promise((w) => setTimeout(w, 20)) }
  assert.ok(["17", "18"].includes(after) || Number(after) >= 17, `the triggered call was applied (${after})`)
  // submit | attach @-, two processes over one deployment; and attach @file
  expect(await sh(`node ${JSON.stringify(bin)} submit counter '{"start":40}' add by:=2 --url ${plain.base} | node ${JSON.stringify(bin)} attach @- --url ${plain.base}`),
    { code: 0, out: ["42"], err: [] }, "submit | attach @-")
  const kept = (await run(["submit", "ticker", "null", "count", "to:=2", "--url", plain.base])).out[0]!
  writeFileSync(join(dir, "receipt.json"), kept)
  expect(await run(["attach", `@${join(dir, "receipt.json")}`, "--url", plain.base]), { code: 0, out: ['{"element":1}', '{"element":2}', '{"result":"done"}'] }, "attach @file of a stream")
  expect(await run(["attach", kept, "--url", plain.base]), { code: 0, out: ['{"element":1}', '{"element":2}', '{"result":"done"}'] }, "attach of a JSON word, again")
  // headers: -H for a token, the module's signing client for a signature; 401 is exit 4
  expect(await run(["call", "fn/greet", "name=T", "--url", tokened.base, "-H", "Authorization: Bearer t0k"]), { code: 0, out: ['"Hello, T!"'] }, "-H")
  expect(await run(["call", "fn/greet", "name=T", "--url", tokened.base, "--header=Authorization: Bearer t0k"]), { code: 0, out: ['"Hello, T!"'] }, "--header=")
  expect(await run(["call", "fn/greet", "name=T", "--url", tokened.base, "-H", "Authorization: Bearer nope"]), { code: 4, out: [], err: ['{"error":"the request is not verified"}'] }, "a wrong token: 401, exit 4")
  expect(await shem(["call", "fn/greet", "name=S", "--app", appPath, "--url", signed.base], { env: { SHEM_CLI_SECRET: "s3cret" } }), { code: 0, out: ['"Hello, S!"'], err: [] }, "signed by the module's headers")
  expect(await shem(["call", "fn/greet", "name=S", "--app", appPath, "--url", signed.base], { env: { SHEM_CLI_SECRET: "wrong" } }), { code: 4, out: [] }, "a wrong signature: exit 4")
  expect(await shem(["call", "fn/greet", "name=S", "--url", signed.base], { cwd: tempDir(join(root, ".cli-bare-")) }), { code: 4, out: [] }, "no module, so no signature: exit 4")
  usage(await call(["call", "fn/greet", "-H", "Authorization: x"]), /--header is sent only with --url/, "-H without --url")
  usage(await run(["call", "fn/greet", "--url", plain.base, "-H", "no colon"]), /is not 'Name: value'/, "a header that is not Name: value")
  // what answered is not Shem, or nothing answered: exit 3
  expect(await run(["call", "fn/greet", "name=H", "--url", html.base]), { code: 3, out: [], err: /answered 502 with a body that is not JSON \(is it a Shem application\?\): <html>502 Bad Gateway<\/html>/ }, "an HTML 502: not Shem")
  const closed = await serve(handle)
  await new Promise<void>((done) => closed.server.close(() => done()))
  expect(await run(["call", "fn/greet", "name=X", "--url", closed.base]), { code: 3, out: [], err: /^shem: cannot reach http:\/\/127\.0\.0\.1:\d+: .*ECONNREFUSED/ }, "nothing listening: exit 3")
  // a connection lost mid-stream: exit 3, and the call's key on stderr, to retry it as the same call
  const dropper = createServer((_req, res) => { res.writeHead(200, { "content-type": "application/x-ndjson" }); res.write('{"element":1}\n'); setTimeout(() => res.destroy(), 50) })
  await new Promise<void>((up) => dropper.listen(0, "127.0.0.1", up))
  const lost = await run(["call", "ticker", "null", "count", "to:=9", "--url", `http://127.0.0.1:${(dropper.address() as AddressInfo).port}`, "--idempotency-key", "lost-1"])
  dropper.close()
  expect(lost, { code: 3, out: ['{"element":1}'], err: /^shem: the connection to http:\/\/127\.0\.0\.1:\d+ was lost: .*\nshem: to retry it as the same call: --idempotency-key lost-1$/ }, "a connection lost mid-stream")
  // a receiving method over --url without the module: sent (no definitions to refuse it), and the deployment refuses the plain body
  const blind = await run(["call", "counter", '{"start":0}', "feed", "1", "--url", plain.base])
  expect(blind, { code: 1, out: [], err: ['{"defect":"line 1 sent is not an element ({\\"element\\": ...})"}'] }, "a receiving method over --url without the module: the documented limit")
  usage(await call(["call", "counter", '{"start":0}', "feed", "1", "--url", plain.base]), /receiving methods cannot be called/, "with the module, refused over --url too")
  ok("CLI11 --url: the same output and exit codes as in process; $SHEM_URL; create, trigger, submit | attach @-, attach @file; -H and the module's signing headers (401 exits 4); not Shem, not reachable or cut off exits 3 (a cut-off call prints its key)")

  // ---------------------------------------------------------------- CLI12 idempotency keys
  expect(await call(["call", "fn/whose", "--idempotency-key", "k-7"]), { code: 0, out: ['"k-7"'] }, "--idempotency-key reaches the call")
  expect(await call(["call", "fn/whose", "--idempotency-key", "k-8", "--url", plain.base]), { code: 0, out: ['"k-8"'] }, "and over --url")
  const fresh1 = (await call(["call", "fn/whose"])).out[0], fresh2 = (await call(["call", "fn/whose"])).out[0]
  assert.ok(fresh1 !== fresh2 && fresh1 !== '"none"', "without one, each call has a fresh key")
  // a call cut off (SIGINT, as Ctrl-C) on a persistent SQLite application prints its key; the retry with it gets one charge
  const db = join(dir, "app.db")
  const sqliteApp = join(root, "dist", "test", "cli-app-sqlite.js")
  // (read only once the application has made it, never across its load, and a read refused while it commits looked at
  // again: a read at the instant of its CREATE failed its load, ticket 323)
  const ledger = () => ledgerRows<{ key: string; n: number }>(`${db}.ledger`, "SELECT key, n FROM charges ORDER BY n")
  const cut = await new Promise<Captured>((done) => {
    const child = spawn(process.execPath, [bin, "call", "fn/charge", "cents:=100", "--app", sqliteApp], { cwd: root, env: { PATH: process.env.PATH ?? "", SHEM_CLI_DB: db } })
    let out = "", err = ""
    child.stdout.on("data", (b) => { out += b })
    child.stderr.on("data", (b) => { err += b })
    child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
    // (cut off once the charge is kept: the card network is slow)
    const poll = setInterval(() => { if ((ledger()?.length ?? 0) > 0) { clearInterval(poll); child.kill("SIGINT") } }, 25)
  })
  assert.equal(cut.code, 130, `a call cut off by SIGINT exits 130 (stderr ${JSON.stringify(cut.err)})`)
  assert.deepEqual(cut.out, [])
  const key = /^shem: cut off; to retry it as the same call: --idempotency-key (\S+)$/.exec(cut.err.at(-1) ?? "")?.[1]
  assert.ok(key !== undefined, `the cut-off call printed its key: ${JSON.stringify(cut.err)}`)
  expect(await shem(["call", "fn/charge", "cents:=100", "--app", sqliteApp, "--idempotency-key", key], { env: { SHEM_CLI_DB: db } }), { code: 0, out: ['"charge-1"'], err: [] }, "the retry with the printed key")
  assert.deepEqual((await ledgerSettled("CLI12's charges", ledger)).map((c) => [c.key, c.n]), [[key, 1]], "one charge")
  ok("CLI12 --idempotency-key sends the call's key (a fresh one each call without it); a call cut off prints its key, and the retry with it on a persistent SQLite application charges once")

  // ---------------------------------------------------------------- CLI20 a read held across the application's load
  // (ticket 323: a read of the ledger at the instant the application made its table failed its load, "database is
  // locked", exit 2, in s314n. Held here on purpose, from before the application starts until its first write has
  // waited for it, then let go: the call answers, its application having waited in a pause, not failed)
  {
    const held = join(dir, "held.db"), file = `${held}.ledger`
    const reader = new DatabaseSync(file)
    reader.exec("BEGIN")
    reader.prepare("SELECT count(*) AS n FROM sqlite_master").get()
    const child = spawn(process.execPath, [bin, "call", "fn/charge", "cents:=1", "--app", sqliteApp], { cwd: root, env: { PATH: process.env.PATH ?? "", SHEM_CLI_DB: held } })
    let out = "", err = ""
    child.stdout.on("data", (b) => { out += b })
    child.stderr.on("data", (b) => { err += b })
    let exited = false
    const ended = new Promise<Captured>((done) => child.on("close", (code) => { exited = true; done({ code: code ?? -1, out: lines(out), err: lines(err) }) }))
    for (const until = Date.now() + 30_000; !existsSync(`${file}.busy`) && !exited; await new Promise((go) => setTimeout(go, 10)))
      if (Date.now() > until) throw new Error("CLI20: the application neither waited for the held read nor ended within 30 s")
    reader.exec("COMMIT")
    reader.close()
    expect(await ended, { code: 0, out: ['"charge-1"'], err: [] }, "a call whose application loads while a read holds its ledger")
    assert.ok(existsSync(`${file}.busy`), "the application's first write waited for the held read")
    ok("CLI20 an application whose ledger is held by a read as it loads waits for the read in a pause (no busy timeout), then answers: a read during its load does not fail it (ticket 323)")
  }

  // ---------------------------------------------------------------- CLI13 a TypeScript module (ticket 53)
  const ts = tempDir(join(root, ".cli-ts-"))
  writeFileSync(join(ts, "greeter.ts"), [
    'import { Effect, Schema } from "effect"', 'import { Fn } from "shem"',
    'export const Hello = Fn.define("hello", { argument: { name: Schema.String }, result: Schema.String })',
    "export const hello = Fn.implement(Hello)(({ name }: { name: string }) => Effect.succeed(`hello, ${name}`))", ""].join("\n"))
  writeFileSync(join(ts, "app.ts"), [
    'import { Layer } from "effect"', 'import { ShemProvider } from "shem"', 'import * as Cli from "shem/cli"', 'import { Hello, hello } from "./greeter.ts"',
    "export default Cli.app([Hello], hello.pipe(Layer.provideMerge(ShemProvider.memory)))", ""].join("\n"))
  writeFileSync(join(ts, "app-js.ts"), (await import("node:fs")).readFileSync(join(ts, "app.ts"), "utf8").replace("./greeter.ts", "./greeter.js"))
  expect(await shem(["call", "fn/hello", "name=ts", "--app", join(ts, "app.ts")]), { code: 0, out: ['"hello, ts"'], err: [] }, "a .ts module, its imports naming .ts files")
  usage(await shem(["call", "fn/hello", "--app", join(ts, "app-js.ts")]), /cannot load .*app-js\.ts: Cannot find module .*greeter\.js/, "a .ts module importing ./greeter.js: Node does not rewrite the specifier")
  ok("CLI13 a .ts application module runs under Node's type stripping (its relative imports name .ts files; a .js specifier for a .ts file does not load)")

  // ---------------------------------------------------------------- CLI14 a reader that stops early; Cli.app's options
  const head = await sh(`node ${JSON.stringify(bin)} call ticker null count to:=500 --app ${JSON.stringify(appPath)} | head -1`)
  assert.deepEqual([head.out, head.err], [['{"element":1}'], []], "| head is not an error")
  assert.throws(() => Cli.app([Greet], env as never, { header: {} } as never), /"header" \(did you mean "headers"\?\) is not an option/)
  assert.throws(() => Cli.app([Greet], env as never, { headers: 1 } as never), /headers 1 is not a record of strings, or a function/)
  ok("CLI14 a reader that stops early (| head) is not an error; Cli.app refuses an unknown option or headers of another type")

  // ---------------------------------------------------------------- CLI15 a manual QA's findings (each a regression test)
  const listen = async (handler: Parameters<typeof createServer>[1]) => {
    const server = createServer(handler)
    await new Promise<void>((up) => server.listen(0, "127.0.0.1", up))
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server }
  }
  // (1) a deployment that drops the connection in the middle of a JSON body: a shem: line, the key, exit 3; stdout empty
  const halfway = await listen((req, res) => { req.resume(); res.writeHead(200, { "content-type": "application/json" }); res.write('{"resu'); setTimeout(() => res.destroy(), 50) })
  expect(await run(["call", "fn/greet", "name=x", "--url", halfway.base, "--idempotency-key", "half-1"]), { code: 3, out: [],
    err: /^shem: the connection to http:\/\/127\.0\.0\.1:\d+ was lost: [^\n]+\nshem: to retry it as the same call: --idempotency-key half-1$/ }, "a body cut off midway")
  halfway.server.close()
  // (5) a deployment that goes away before it answers: the call was sent, so it may run; its key is printed
  const gone = await listen((req) => { req.resume(); setTimeout(() => req.socket.destroy(), 50) })
  expect(await run(["call", "fn/greet", "name=x", "--url", gone.base, "--idempotency-key", "gone-1"]), { code: 3, out: [],
    err: /^shem: the connection to http:\/\/127\.0\.0\.1:\d+ was lost: [^\n]+\nshem: to retry it as the same call: --idempotency-key gone-1$/ }, "a deployment gone before its answer")
  gone.server.close()
  // (2) a Layer without an implementation it lists (JavaScript, unchecked): did not start, exit 3, for every target
  const unimplemented = join(root, "dist", "test", "cli-app-unimplemented.js")
  expect(await run(["call", "fn/greet", "name=x", "--app", unimplemented]), { code: 3, out: [], err: ["shem: the application did not start: its Layer does not implement fn/greet"] }, "a function not implemented")
  expect(await run(["call", "counter", '{"start":0}', "next", "--app", unimplemented]), { code: 3, out: [], err: ["shem: the application did not start: its Layer does not implement fn/greet"] }, "and an actor's call, in the same application")
  // (2) a defect anywhere (here a module whose export throws when read) is said on stderr, never stdout
  writeFileSync(join(dir, "throws.mjs"), 'export default { get [Symbol.for("shem/cli-app")]() { throw new Error("the module broke") } }\n')
  expect(await shem(["call", "fn/greet", "--app", join(dir, "throws.mjs")]), { code: 1, out: [], err: ["shem: failed unexpectedly: the module broke"] }, "a defect: stderr, exit 1")
  // (3) the same key is one call (decision 714): an actor's method called again with it hears the first call's end and
  // runs nothing; another key is another call
  expect(await call(["call", "counter", '{"start":1000}', "next", "--idempotency-key", "same", "--url", plain.base]), { code: 0, out: ["1001"] }, "a key, once")
  expect(await call(["call", "counter", '{"start":1000}', "next", "--idempotency-key", "same", "--url", plain.base]), { code: 0, out: ["1001"] }, "the same key again: the same call, its kept end")
  expect(await call(["call", "counter", '{"start":1000}', "next", "--idempotency-key", "other", "--url", plain.base]), { code: 0, out: ["1002"] }, "another key: another call, run once more")
  assert.ok((await run(["call", "--help"])).out.join(" ").replace(/\s+/g, " ").includes("called again with it within the callee's window is the same call"), "--idempotency-key's help says so")
  // (4) trigger of a streaming target: refused with the module; without it, the deployment's stream is stopped, exit 2
  usage(await call(["trigger", "fn/countdown", "from:=2"]), /^shem: fn\/countdown streams, so it cannot be triggered/, "trigger of a streaming function")
  usage(await run(["trigger", "ticker", "null", "count", "to:=2", "--url", plain.base]), /^shem: ticker count streams, so it cannot be triggered \(its elements need a caller\): call it instead; the call sent was stopped$/, "over --url without the module")
  usage(await run(["trigger", "fn/countdown", "from:=2", "--url", plain.base]), /^shem: fn\/countdown streams, so it cannot be triggered/, "a function over --url without the module")
  // (6) on ShemProvider.memory, what create, submit and trigger leave ends with the process: said on stderr, once done
  const madeHere = await call(["create", "counter", "start:=1"])
  assert.deepEqual(madeHere.err, [MEMORY("the actor created")], "create on memory notes it")
  assert.deepEqual((await call(["submit", "counter", '{"start":0}', "next"])).err, [MEMORY("the call submitted")], "submit on memory notes it")
  assert.deepEqual((await run(["create", "counter", "start:=1", "--url", plain.base])).err, [], "no note over --url (the deployment's provider is its own)")
  // (8) attach of a handle never submitted fails with ReceiptNotFound, as over HTTP (404, ticket 32): no record is kept
  // for it, so it is a mistake (exit 2), not a call cut off
  usage(await run(["attach", '{"actor":{"actor":"counter","key":"arg:{\\"start\\":0}"},"method":"next","handle":"c-never"}', "--url", plain.base]),
    /^\{"error":\{"_tag":"ReceiptNotFound","actor":\{"actor":"counter","key":"arg:\{\\"start\\":0\}"\},"method":"next","handle":"c-never"\}\}$/, "attach of a handle never submitted")
  usage(await call(["attach", '{"actor":{"actor":"counter","key":"arg:{\\"start\\":0}"},"method":"next","handle":"c-never"}']),
    /^\{"error":\{"_tag":"ReceiptNotFound","actor":\{"actor":"counter","key":"arg:\{\\"start\\":0\}"\},"method":"next","handle":"c-never"\}\}$/, "attach of a handle never submitted, in process")
  // (9) a function has no receipts
  usage(await call(["submit", "fn/greet", "name=Ada"]), /^shem: fn\/greet: functions cannot be submitted \(receipts are for actors' methods\): call it, or trigger it$/, "submit fn/<name>")
  // (10) list fn/<name>: its signature
  expect(await call(["list", "fn/greet"]), { code: 0, out: ["fn/greet { name: string } -> string"], err: [] }, "list fn/<name>")
  assert.deepEqual(Object.keys(JSON.parse((await call(["list", "fn/countdown", "--json"])).out[0]!)), ["name", "argument", "result", "emits"], "list fn/<name> --json")
  expect(await call(["list", "fn/nosuch"]), { code: 2, out: [], err: ['{"error":"no function \\"nosuch\\""}', "shem: this application has: counter, ticker, fn/greet, fn/boom, fn/countdown, fn/double, fn/whose"] }, "list of no function")
  // (11) a URL without its scheme: a mistake, its fix shown, no scheme guessed
  usage(await run(["call", "fn/greet", "--url", "localhost:8787"]), /^shem: --url "localhost:8787" is not an http:\/\/ or https:\/\/ URL \(for example http:\/\/localhost:8787\)$/, "--url without http://")
  // (12, 15) effect/cli's own mistakes: one line, then where the usage is
  expect(await call(["call", "fn/double", "-Infinity"]), { code: 2, out: [], err: ["shem: Unrecognized flag: -Infinity in command shem call", "shem: see 'shem call --help'"] }, "a word that reads as flags: one error")
  // (13, 20) -H twice sends both, as curl does; -H Idempotency-Key is the call's key, refused beside --idempotency-key; a User-Agent
  let seen: Record<string, string | string[] | undefined> = {}
  const echo = await listen((req, res) => { seen = req.headers; req.resume(); res.writeHead(200, { "content-type": "application/json" }); res.end('"ok"') })
  expect(await run(["call", "fn/greet", "--url", echo.base, "-H", "X-Trace: a", "-H", "x-trace: b", "-H", "Idempotency-Key: from-h"]), { code: 0, out: ['"ok"'] }, "headers")
  assert.deepEqual([seen["x-trace"], seen["idempotency-key"], seen["user-agent"]], ["a, b", "from-h", `shem/${version}`], "both values, the -H key, shem's User-Agent")
  echo.server.close()
  expect(await call(["call", "fn/whose", "--url", plain.base, "-H", "Idempotency-Key: k-h"]), { code: 0, out: ['"k-h"'] }, "-H Idempotency-Key reaches the call")
  usage(await call(["call", "fn/whose", "--url", plain.base, "-H", "Idempotency-Key: k-h", "--idempotency-key", "k-f"]), /^shem: the idempotency key is given twice/, "both: a mistake")
  // (14) an unknown method: the plain error, and the closest name
  expect(await call(["call", "counter", '{"start":0}', "nxt"]), { code: 2, out: [], err: ['{"error":"counter has no method \\"nxt\\""}', "shem: counter has: next, add, fail, reset, feed; did you mean next?"] }, "did you mean")
  expect(await call(["call", "countr", "null", "x"]), { code: 2, out: [], err: ['{"error":"no actor \\"countr\\""}', "shem: this application has: counter, ticker, fn/greet, fn/boom, fn/countdown, fn/double, fn/whose; did you mean counter?"] }, "did you mean an actor")
  // (16, 17) shem help [command]; a blank line before EXAMPLES
  assert.deepEqual(await run(["help", "call"]), await run(["call", "--help"]), "shem help call is shem call --help")
  assert.deepEqual(await run(["help"]), await run(["--help"]), "shem help is shem --help")
  const helpText = (await run(["--help"])).out
  assert.equal(helpText[helpText.indexOf("EXAMPLES") - 1], "", "a blank line before EXAMPLES")
  // (18) files and modules not there: plain messages
  usage(await call(["call", "fn/greet", "@nosuch.json"]), /^shem: cannot read nosuch\.json: no such file$/, "@file not there")
  usage(await run(["call", "fn/greet", "--app", "nosuch.mjs"]), /^shem: cannot load nosuch\.mjs: no such file$/, "--app not there")
  ok("CLI15 a manual QA's findings: a body or connection cut off (exit 3, the key), an unimplemented Layer (exit 3), defects on stderr, keys not deduplicated, streaming triggers refused, memory's note, an unknown receipt, submit fn/, list fn/, --url's scheme, one-line mistakes, -H twice and as the key, User-Agent, did you mean, shem help, plain file messages")

  // ---------------------------------------------------------------- CLI16 describe (ticket 60)
  /** A text's rows of one label (`  call      ...`), their values. */
  const rows = (out: ReadonlyArray<string>, label: string) => out.filter((l) => l.startsWith(`  ${label.padEnd(10)}`)).map((l) => l.slice(12))
  /** A printed `shem` line run as a process over test/cli-app.ts. */
  const runLine = (line: string) => sh(`${line.replace(/^shem /, `node ${JSON.stringify(bin)} `)} --app ${JSON.stringify(appPath)}`)
  const described = (args: ReadonlyArray<string>, options: CaptureOptions = {}) => call(["describe", ...args], options)
  const describedJson = async (args: ReadonlyArray<string>, app: Cli.App = application) => JSON.parse((await run(["describe", ...args, "--json"], { app })).out.join("\n")) as Record<string, any>
  // (1) a method: its signature, example key and argument, and call, trigger and curl lines; the call line runs
  const addText = await described(["counter", "add"])
  expect(addText, { code: 0, err: [] }, "describe counter add")
  assert.equal(addText.out[0], "counter add { by: number } -> number", "the signature, as list writes it")
  assert.ok(addText.out.includes("  can be triggered"))
  assert.match(rows(addText.out, "key")[0]!, /^\{ start: number \} +example \{"start":0\}$/, "the example key")
  assert.match(rows(addText.out, "argument")[0]!, /^\{ by: number \} +example \{"by":0\}$/, "the example argument")
  assert.deepEqual([rows(addText.out, "call"), rows(addText.out, "trigger"), rows(addText.out, "curl")], [
    [`shem call counter '{"start":0}' add '{"by":0}'`], [`shem trigger counter '{"start":0}' add '{"by":0}'`],
    [`curl -X POST "$SHEM_URL/counter/arg%3A%7B%22start%22%3A0%7D/add" -H 'content-type: application/json' -d '{"by":0}'`]], "the lines that call it")
  expect(await runLine(rows(addText.out, "call")[0]!), { code: 0, out: ["0"] }, "the printed shem call line runs")
  expect(await runLine(rows(addText.out, "trigger")[0]!), { code: 0, out: ["null"] }, "and the trigger line")
  // (2, 6) a streaming method of a singleton: it streams, no trigger line, its call line prints elements then a result; key null
  const countText = await described(["ticker", "count"])
  assert.ok(countText.out.some((l) => l.startsWith("  streams")) && rows(countText.out, "trigger").length === 0, "streams, no trigger line")
  assert.match(rows(countText.out, "key")[0]!, /^null +example null$/, "a singleton's example key is null")
  expect(await runLine(rows(countText.out, "call")[0]!), { code: 0, out: ['{"element":1}', '{"element":2}', '{"result":"done"}'] }, "the streaming call line")
  assert.equal((await describedJson(["ticker", "count"])).example.key, null, "null in --json too")
  // (3) a receiving method: no call line; its curl line, sent to the app's Http.handler, answers a result
  const feedText = await described(["counter", "feed"])
  assert.ok(feedText.out.some((l) => l.startsWith("  receives elements")) && rows(feedText.out, "call").length === 0, "receives, no call line")
  const feedCurl = rows(feedText.out, "curl")[0]!
  assert.match(feedCurl, /^printf '%s\\n' '\{"element":0\}' \| curl -X POST "\$SHEM_URL\/counter\/[^"]+\/feed" -H 'content-type: application\/x-ndjson' --data-binary @-$/)
  expect(await sh(`SHEM_URL=${plain.base}; ${feedCurl.replace("curl ", "curl -s ")}`), { code: 0, out: ['{"result":0}'] }, "the curl line answers a result")
  // (4) an actor: its constructor with a create line, then every method in definition order
  const counterText = await described(["counter"])
  assert.deepEqual(counterText.out.slice(0, 3), ["counter { start: number }", `  key       { start: number }   example {"start":0}`, `  create    shem create counter '{"start":0}'`], "the constructor")
  assert.deepEqual(counterText.out.filter((l) => l.startsWith("counter ")).slice(1), ["counter next -> number", "counter add { by: number } -> number", 'counter fail -> void, error "nope"', "counter reset -> void", "counter feed -> number, receives number"], "every method in definition order")
  assert.match((await runLine(rows(counterText.out, "create")[0]!)).out[0]!, /^\{"key":"create:/, "the create line runs")
  // (5) functions: greet's and double's parts; double's example is a number
  const greetText = await described(["fn/greet"])
  assert.deepEqual([greetText.out[0], rows(greetText.out, "argument")[0], rows(greetText.out, "result")[0]], ["fn/greet { name: string } -> string", '{ name: string }   example {"name":""}', "string"])
  assert.deepEqual([rows(greetText.out, "call"), rows(greetText.out, "curl")], [[`shem call fn/greet '{"name":""}'`], [`curl -X POST "$SHEM_URL/fn/greet" -H 'content-type: application/json' -d '{"name":""}'`]])
  expect(await runLine(rows(greetText.out, "call")[0]!), { code: 0, out: ['"Hello, !"'] }, "a function's call line")
  assert.equal(typeof (await describedJson(["fn/double"])).example.argument, "number", "double's example is a number")
  expect(await runLine((await describedJson(["fn/double"])).commands.call), { code: 0, out: ["0"] }, "double's call line")
  // (7) an examples annotation is shown, not a generated one; two runs print the same bytes
  assert.deepEqual((await describedJson(["ticker", "count"])).example.argument, { to: 2 }, "the annotation's example")
  const describeApp = (await import("./cli-app-describe.js")).default
  const priceText = await run(["describe", "fn/price"], { app: describeApp })
  assert.deepEqual(priceText.out.slice(0, 9), ["fn/price { sku: string, qty: integer } -> number", "  Prices an order, in cents.", '  meta      {"retries":3}', "  can be triggered",
    '  argument  { sku: string, qty: integer }   example {"sku":"A-1","qty":2}', "              title: Order", "              description: what to price", '              examples: {"sku":"A-1","qty":2}', "  result    number"],
    "its description, JSON meta (a function in it left out), the argument's annotations and example")
  for (const args of [["counter"], ["ticker"], ["fn/greet"], ["fn/countdown", "--json"]]) assert.deepEqual(await described(args), await described(args), `describe ${args.join(" ")}: two runs, the same output`)
  assert.deepEqual((await shem(["describe", "counter", "--app", appPath])).out, counterText.out, "and in another process")
  // (8) every example argument (and key) decodes with its Schema
  for (const d of [Counter, Ticker]) {
    const doc = await describedJson([d.name])
    for (const m of doc.methods as ReadonlyArray<Record<string, any>>) {
      const sig = methodOf(d as never, m.name)
      if ("argument" in m.example) fromJson(sig.schemas.argument, m.example.argument)
      if ("element" in m.example) fromJson(sig.schemas.receives, m.example.element)
      if (m.example.key !== null) fromJson(d.constructorSchema, m.example.key)
    }
  }
  for (const f of [Greet, Boom, Countdown, Double, Whose]) {
    const doc = await describedJson([`fn/${f.name}`])
    if ("argument" in doc.example) fromJson(f.schemas.argument, doc.example.argument)
  }
  // (9) a Schema with no generator, or whose filters reject every value: <argument>, and why; exit 0
  const stampText = await run(["describe", "fn/stamp"], { app: describeApp })
  assert.equal(stampText.code, 0)
  assert.match(rows(stampText.out, "argument")[0]!, /^unknown +no example: its Schema has no generator \(an unsupported Declaration\); give it an examples annotation$/)
  assert.deepEqual(rows(stampText.out, "call"), ["shem call fn/stamp <argument>"])
  assert.deepEqual(Object.keys((await describedJson(["fn/stamp"], describeApp)).example), [], "no example argument in --json")
  assert.match(rows((await run(["describe", "fn/picky"], { app: describeApp })).out, "argument")[0]!, /no example: its Schema's filters rejected every value tried/)
  // (10) --json: the Schemas list --json prints, and the text's lines
  const counterDoc = await describedJson(["counter"]), counterList = JSON.parse((await call(["list", "counter", "--json"])).out.join("\n")) as Record<string, any>
  assert.deepEqual(counterDoc.key, counterList.key, "the key's JSON Schema")
  const parts = (m: Record<string, unknown>) => Object.fromEntries(["argument", "result", "emits", "receives", "error"].filter((p) => p in m).map((p) => [p, m[p]]))
  assert.deepEqual(counterDoc.methods.map(parts), counterList.methods.map(parts), "each method's JSON Schemas")
  assert.deepEqual(parts(await describedJson(["fn/countdown"])), parts(JSON.parse((await call(["list", "fn/countdown", "--json"])).out[0]!)), "a function's")
  assert.deepEqual(counterDoc.commands, { create: rows(counterText.out, "create")[0] }, "the create line")
  const blocks = counterText.out.join("\n").split("\n\n").slice(1).map((b) => b.split("\n"))
  for (const [i, m] of (counterDoc.methods as ReadonlyArray<Record<string, any>>).entries())
    assert.deepEqual(m.commands, Object.fromEntries(["call", "trigger", "curl"].flatMap((k) => rows(blocks[i]!, k).map((v) => [k, v]))), `${m.name}: the text's lines`)
  assert.deepEqual(Object.keys(await describedJson(["counter", "add"])), ["kind", "actor", "name", "argument", "result", "streams", "triggers", "example", "commands"])
  // (11) no such actor, method or function: the wire's error and the hint, exit 2
  const HAS = "shem: this application has: counter, ticker, fn/greet, fn/boom, fn/countdown, fn/double, fn/whose"
  expect(await described(["nosuch"]), { code: 2, out: [], err: ['{"error":"no actor \\"nosuch\\""}', HAS] }, "describe of no actor")
  expect(await described(["counter", "nxt"]), { code: 2, out: [], err: ['{"error":"counter has no method \\"nxt\\""}', "shem: counter has: next, add, fail, reset, feed; did you mean next?"] }, "describe of no method")
  expect(await described(["fn/nosuch"]), { code: 2, out: [], err: ['{"error":"no function \\"nosuch\\""}', HAS] }, "describe of no function")
  // (12) no module, one that does not load or is not Cli.app, or --url without one: one shem: line, exit 2
  usage(await shem(["describe", "fn/greet"], { cwd: tempDir(join(root, ".cli-describe-")) }), /^shem: describe reads the application's definitions, so it needs its module: no application module: give --app <module>, set \$SHEM_APP, or add "shem": \{"app": .*\} to package.json \(a deployment has no listing route\)$/, "describe without a module")
  usage(await run(["describe", "fn/greet", "--app", join(dir, "nope.js")]), /^shem: cannot load .*nope\.js: no such file$/, "a module that does not load")
  usage(await run(["describe", "fn/greet", "--app", join(root, "dist", "test", "cli-bad.js")]), /^shem: \S+ does not default-export Cli\.app\(definitions, layer\)$/, "a module without Cli.app")
  usage(await run(["describe", "fn/greet", "--url", plain.base]), /^shem: describe reads the application's definitions, so it needs its module: .*\(a deployment has no listing route\)$/, "--url without a module")
  // ... and the refusals: a key in the target, extra words, -H, the flags that send
  usage(await described(["counter", "null", "add"]), /^shem: describe is about definitions, not one actor: leave the key out \(shem describe counter add\)$/, "a key in the target")
  usage(await described(["counter", "add", "more", "words"]), /^shem: describe takes <actor> \[<method>\] or fn\/<name>, not more words: "more" "words"$/, "more words")
  usage(await described(["fn/greet", "add"]), /^shem: describe fn\/greet takes no more words: "add"$/, "a word after fn/<name>")
  usage(await described(["fn/"]), /the function's name is missing/, "fn/ without a name")
  usage(await described(["counter", "add", "--url", plain.base, "-H", "Authorization: x"]), /^shem: describe sends nothing, so it takes no --header/, "-H")
  for (const flag of [["--idempotency-key", "k"], ["--at", "2999-12-24T09:00:00Z"]]) assert.equal((await described(["counter", "add", ...flag])).code, 2, `${flag[0]} is refused`)
  // (13) --url names the curl lines' base, and nothing is sent
  let requests = 0
  const counting = await listen((req, res) => { requests++; req.resume(); res.writeHead(200, { "content-type": "application/json" }); res.end("null") })
  const atUrl = await described(["counter", "add", "--url", `${counting.base}/`])
  assert.deepEqual(rows(atUrl.out, "curl"), [`curl -X POST ${counting.base}/counter/arg%3A%7B%22start%22%3A0%7D/add -H 'content-type: application/json' -d '{"by":0}'`], "the --url base in the curl line")
  assert.match(rows((await described(["fn/greet", "--url", "https://x.example"])).out, "curl")[0]!, /^curl -X POST https:\/\/x\.example\/fn\/greet /)
  assert.equal(requests, 0, "describe sends no request")
  counting.server.close()
  // (14) the Layer is never built: an application whose Layer fails is described
  expect(await run(["describe", "fn/ping", "--app", join(root, "dist", "test", "cli-app-broken.js")]), { code: 0, out: ["fn/ping -> string", "  can be triggered", "  result    string", "  call      shem call fn/ping", "  trigger   shem trigger fn/ping", '  curl      curl -X POST "$SHEM_URL/fn/ping"'], err: [] }, "a broken Layer is described")
  assert.ok((await run(["describe", "--help"])).out.some((l) => l.includes("an example argument")), "describe --help")
  ok("CLI16 describe: a method, a streaming, a receiving and a singleton's, a function and an actor in full, human and --json (list's Schemas, the text's lines); examples from annotations or generated with a fixed seed, decoding, or <argument> and why; the printed call, trigger, create and curl lines run; no target, no module, a key, extra words and -H refused (exit 2); --url only names the base; the Layer never built")
  // ---------------------------------------------------------------- CLI17 named targets: shem.json, --target, $SHEM_TARGET (ticket 78)
  const sentRequests: Array<Record<string, string | string[] | undefined>> = []
  const recorder = await listen((req, res) => { sentRequests.push(req.headers); req.resume(); res.writeHead(200, { "content-type": "application/json" }); res.end('"seen"') })
  const last = () => sentRequests[sentRequests.length - 1]!
  const closedBase = closed.base
  const proj = join(dir, "targets")
  mkdirSync(join(proj, "sub"), { recursive: true })
  writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "t" }))
  writeFileSync(join(proj, "app.mjs"), `export { default } from ${JSON.stringify(appPath)}\n`)
  const shemJson = {
    targets: {
      prod: { url: "${PROD_URL}", headers: { Authorization: "Bearer ${PROD_TOKEN}", "X-Trace": "t-$${literal}" }, provider: "cloudflare" },
      staging: { url: plain.base, provider: "http" },
      tok: { url: tokened.base, headers: { Authorization: "Bearer ${TOK}" } },
      lit: { url: recorder.base, headers: { Authorization: "Bearer abc", "X-Api-Key": "k1", "X-Plain": "p" } },
      pw: { url: recorder.base.replace("://", "://u:p%40ss@") },
      down: { url: closedBase, app: "${APPS}/app.mjs" },
      local: { url: plain.base, app: "./app.mjs" },
      dev: { provider: "sqlite:.shem/dev.db" }
    }
  }
  writeFileSync(join(proj, "shem.json"), JSON.stringify(shemJson, null, 2) + "\n")
  const at = (args: ReadonlyArray<string>, env: Record<string, string> = {}, cwd = proj) => shem(args, { cwd, env })
  // (1) a target's url and headers, expanded from the environment, as --url and -H send them
  expect(await at(["call", "fn/greet", "name=T", "--target", "prod"], { PROD_URL: recorder.base, PROD_TOKEN: "s3" }), { code: 0, out: ['"seen"'], err: [] }, "--target prod")
  assert.deepEqual([last().authorization, last()["x-trace"]], ["Bearer s3", "t-${literal}"], "its headers expanded; $${ a literal ${")
  expect(await at(["call", "fn/greet", "name=T", "--target", "staging"]), { code: 0, out: ['"Hello, T!"'], err: [] }, "a target's url reaches the deployment")
  expect(await at(["call", "fn/greet", "name=T", "--target", "tok"], { TOK: "t0k" }), { code: 0, out: ['"Hello, T!"'], err: [] }, "a token from the environment")
  expect(await at(["call", "fn/greet", "name=T", "--target", "tok"], { TOK: "wrong" }), { code: 4, out: [] }, "a target's header refused: exit 4")
  expect(await at(["call", "fn/greet", "--target", "down"], { APPS: proj }), { code: 3, out: [], err: /^shem: cannot reach http:\/\/127\.0\.0\.1:\d+: .*ECONNREFUSED/ }, "a target's url not reachable: exit 3")
  // (2) $SHEM_TARGET, and --target over it
  expect(await at(["call", "fn/greet", "name=E"], { SHEM_TARGET: "staging" }), { code: 0, out: ['"Hello, E!"'] }, "$SHEM_TARGET")
  expect(await at(["call", "fn/greet", "name=F", "--target", "staging"], { SHEM_TARGET: "down" }), { code: 0, out: ['"Hello, F!"'] }, "--target over $SHEM_TARGET")
  // (3) precedence: flags over the target over the environment
  expect(await at(["call", "fn/greet", "name=U", "--target", "down", "--url", plain.base], { APPS: proj }), { code: 0, out: ['"Hello, U!"'] }, "--url over the target's url")
  expect(await at(["call", "fn/greet", "name=U", "--target", "staging"], { SHEM_URL: closedBase }), { code: 0, out: ['"Hello, U!"'] }, "the target's url over $SHEM_URL")
  writeFileSync(join(proj, "broken.mjs"), `export { default } from ${JSON.stringify(join(root, "dist", "test", "cli-app-broken.js"))}\n`)
  assert.ok((await at(["list", "--target", "local"], { SHEM_APP: join(proj, "broken.mjs") })).out.includes("fn/greet { name: string } -> string"), "the target's app over $SHEM_APP")
  assert.ok((await at(["list", "--target", "local", "--app", join(proj, "broken.mjs")])).out.some((l) => l.startsWith("fn/ping")), "--app over the target's app")
  assert.ok((await at(["list", "--target", "down"], { APPS: proj })).out.includes("fn/greet { name: string } -> string"), "${NAME} in app, resolved against the file's folder")
  expect(await at(["call", "fn/greet", "--target", "prod", "-H", "x-trace: flag", "-H", "X-More: m"], { PROD_URL: recorder.base, PROD_TOKEN: "s3" }), { code: 0, out: ['"seen"'] }, "-H with a target")
  assert.deepEqual([last()["x-trace"], last()["x-more"], last().authorization], ["flag", "m", "Bearer s3"], "a -H of the same name replaces the target's header; another is added")
  // (4) an unset variable: exit 2 naming the target and the variable, nothing sent
  const before = sentRequests.length
  usage(await at(["call", "fn/greet", "--target", "prod"], { PROD_URL: recorder.base }), /^shem: target "prod" \(.*shem\.json\): its header Authorization names the environment variable PROD_TOKEN, which is not set$/, "an unset variable")
  usage(await at(["call", "fn/greet", "--target", "prod"], { PROD_TOKEN: "s3" }), /target "prod" .*its url names the environment variable PROD_URL, which is not set/, "an unset variable in the url")
  assert.equal(sentRequests.length, before, "nothing sent")
  // (5) literal credentials: a warning on stderr, the command still runs
  expect(await at(["call", "fn/greet", "--target", "lit"]), { code: 0, out: ['"seen"'], err: [
    'shem: warning: target "lit" holds a literal Authorization header; name an environment variable, ${LIT_TOKEN}',
    'shem: warning: target "lit" holds a literal X-Api-Key header; name an environment variable, ${LIT_X_API_KEY}'] }, "literal credential headers warned about")
  expect(await at(["call", "fn/greet", "--target", "lit", "-H", "Authorization: Bearer ${X}"]), { code: 0, out: ['"seen"'], err: [
    'shem: warning: target "lit" holds a literal X-Api-Key header; name an environment variable, ${LIT_X_API_KEY}'] }, "a header -H replaces is not warned about")
  expect(await at(["call", "fn/greet", "--target", "pw"]), { code: 0, out: ['"seen"'], err: ['shem: warning: target "pw" holds a password in its url; name an environment variable, ${PW_PASSWORD}'] }, "a password in the url")
  assert.equal(last().authorization, `Basic ${Buffer.from("u:p@ss").toString("base64")}`, "a URL's user and password sent as Basic authorization, as curl sends them")
  // (6) package.json's "shem": {"targets"}; the nearer file wins; both in one folder is a mistake
  const pkg = join(dir, "pkg-targets")
  mkdirSync(join(pkg, "near", "deeper"), { recursive: true })
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "p", shem: { targets: { staging: { url: plain.base } } } }))
  expect(await at(["call", "fn/greet", "name=P", "--target", "staging"], {}, join(pkg, "near", "deeper")), { code: 0, out: ['"Hello, P!"'], err: [] }, "package.json's targets, walking up")
  writeFileSync(join(pkg, "near", "shem.json"), JSON.stringify({ targets: { staging: { url: closedBase } } }))
  expect(await at(["call", "fn/greet", "--target", "staging"], {}, join(pkg, "near", "deeper")), { code: 3, out: [] }, "the nearer file wins")
  writeFileSync(join(pkg, "shem.json"), JSON.stringify({ targets: {} }))
  usage(await at(["call", "fn/greet", "--target", "staging"], {}, pkg), /^shem: targets are defined twice, in .*pkg-targets\/shem\.json and in .*pkg-targets\/package\.json's "shem": \{"targets"\}: keep them in one$/, "both in one folder")
  // (7) refusals: exit 2
  usage(await at(["call", "fn/greet", "--target", "stagign"]), /^shem: no target "stagign" in .*shem\.json; its targets are: prod, staging, tok, lit, pw, down, local, dev; did you mean staging\?$/, "an unknown target, the closest named")
  usage(await at(["call", "fn/greet", "--target", "x"], {}, dir), /^shem: no target "x": no shem\.json \(or "shem": \{"targets"\} in a package\.json\) in /, "no targets file")
  usage(await at(["call", "fn/greet", "--target", "dev", "--app", join(proj, "app.mjs")]), /^shem: this module's Layer includes its provider; leave it out/, "an in-process target with a module that includes its provider (ticket 57; CLI19 runs one)")
  usage(await at(["call", "fn/greet", "--target", "dev", "--url", plain.base]), /^shem: target "dev" runs in process .*--url calls a deployment/, "an in-process target with --url")
  const bad = join(dir, "bad-targets")
  mkdirSync(bad, { recursive: true })
  const refused = async (file: unknown, err: RegExp, what: string) => {
    writeFileSync(join(bad, "shem.json"), typeof file === "string" ? file : JSON.stringify(file))
    usage(await at(["call", "fn/greet", "--target", "a"], {}, bad), err, what)
    usage(await at(["targets"], {}, bad), err, `${what} (shem targets)`)
  }
  await refused("{targets:", /^shem: \S*shem\.json is not JSON/, "a file that does not parse")
  await refused({ targets: { a: { urll: "http://x" } } }, /^shem: \S*shem\.json: target "a": "urll" \(did you mean "url"\?\) is not a key; the keys are "url", "headers", "provider", "app"$/, "an unknown key, the closest named")
  await refused({ target: {} }, /"target" \(did you mean "targets"\?\) is not a key/, "an unknown key at the top")
  await refused({ targets: { a: { headers: { "X-A": "1" } } } }, /target "a" has neither a url \(a deployment\) nor a provider \(in process\)/, "neither url nor provider")
  await refused({ targets: { a: { url: "http://x", provider: "cloudflair" } } }, /its provider "cloudflair" is no platform a deployment runs on .*did you mean cloudflare\?/, "a url target's unknown platform")
  await refused({ targets: { a: { provider: "golem" } } }, /its provider "golem" is no in-process provider .*golem is a deployment's platform, given with its url/, "an in-process target's platform")
  await refused({ targets: { a: { url: "http://x", headers: { A: "${A:-x}" } } } }, /its header A .*\$\{ starts an environment variable, \$\{NAME\}/, "${...} that names no variable")
  await refused({ targets: { a: { url: "ftp://x" } } }, /its url "ftp:\/\/x" is not an http:\/\/ or https:\/\/ URL/, "a url that is not http")
  // (9) shem targets: names, urls, providers and header names, never values
  // (columns two spaces apart, each as wide as its widest entry: the urls' width varies with the ports)
  const targetRows = [["prod", "${PROD_URL}", "cloudflare", "Authorization, X-Trace"], ["staging", plain.base, "http", ""], ["tok", tokened.base, "", "Authorization"],
    ["lit", recorder.base, "", "Authorization, X-Api-Key, X-Plain"], ["pw", shemJson.targets.pw.url.replace("p%40ss", "***"), "", ""], ["down", closedBase, "", ""],
    ["local", plain.base, "", ""], ["dev", "sqlite:.shem/dev.db", "(in process)", ""]]
  const widths = [0, 1, 2].map((i) => Math.max(...targetRows.map((r) => r[i]!.length)))
  assert.deepEqual(widths[0], "staging".length)
  expect(await at(["targets"]), { code: 0, out: targetRows.map((r) => r.map((c, i) => i < 3 ? c.padEnd(widths[i]!) : c).join("  ").trimEnd()),
    err: [`shem: note: from ${join(proj, "shem.json")}`] }, "shem targets")
  const listedTargets = JSON.parse((await at(["targets", "--json"])).out.join("\n")) as ReadonlyArray<Record<string, unknown>>
  assert.deepEqual(listedTargets[0], { name: "prod", url: "${PROD_URL}", provider: "cloudflare", headers: ["Authorization", "X-Trace"], file: join(proj, "shem.json") }, "--json, ${...} unexpanded")
  assert.deepEqual(listedTargets[7], { name: "dev", provider: "sqlite:.shem/dev.db", headers: [], file: join(proj, "shem.json") }, "--json of an in-process target")
  assert.ok(!/abc|k1|p%40ss/.test((await at(["targets", "--json"])).out.join("")), "no header value, and no password in a url, listed")
  expect(await at(["targets", "--json"], {}, dir), { code: 0, out: ["[]"], err: /^\{"shem":"note: no targets: .*","kind":"note"\}$/ }, "no targets: [] and a note (with --json, a JSON line)")
  const targetsHelp = (await run(["targets", "--help"])).out.join("\n")
  assert.match(targetsHelp, /TARGETS \(shem\.json\)[\s\S]*\$\{NAME\} in a value reads the environment variable NAME/, "shem targets --help shows the file's shape")
  assert.match(targetsHelp, /shem targets --json[\s\S]*the targets as JSON \(header names only, never values\)|the targets as JSON \(header names only, never values\)\n\s+shem targets --json/, "shem targets --help: --json")
  assert.match((await run(["call", "--help"])).out.join("\n"), /--target name\s+a named target \(default: \$SHEM_TARGET\)/, "every command's help: --target")
  // (10) deploy's record: the URL and platform written into the target, the rest kept; a new target added
  const home = process.cwd()
  const recorded = async (cwd: string, name: string) => {
    process.chdir(cwd)
    return Effect.runPromise(Targets.recordDeployment(name, { url: "https://new.example.com", provider: "cloudflare" }).pipe(Effect.provide(Cli.layer))).finally(() => process.chdir(home))
  }
  const rec = join(dir, "record")
  mkdirSync(join(rec, "sub"), { recursive: true })
  writeFileSync(join(rec, "package.json"), JSON.stringify({ name: "r" }))
  writeFileSync(join(rec, "shem.json"), '{\n    "targets": {\n        "staging": { "headers": { "A": "${A}" }, "url": "http://old", "app": "./x.js" },\n        "other": { "url": "http://o" }\n    }\n}\n')
  assert.equal(await recorded(join(rec, "sub"), "staging"), join(rec, "shem.json"), "the file that defines the target")
  const after78 = (await import("node:fs")).readFileSync(join(rec, "shem.json"), "utf8")
  assert.equal(after78, JSON.stringify({ targets: { staging: { headers: { A: "${A}" }, url: "https://new.example.com", app: "./x.js", provider: "cloudflare" }, other: { url: "http://o" } } }, null, 4) + "\n", "url and provider written, the other keys and their order and the indentation kept")
  await recorded(rec, "fresh")
  assert.deepEqual(Object.keys((JSON.parse((await import("node:fs")).readFileSync(join(rec, "shem.json"), "utf8")) as { targets: object }).targets), ["staging", "other", "fresh"], "a new target added to the file there is")
  const none = join(dir, "record-none")
  mkdirSync(join(none, "sub"), { recursive: true })
  writeFileSync(join(none, "package.json"), JSON.stringify({ name: "n" }))
  assert.equal(await recorded(join(none, "sub"), "staging"), join(none, "shem.json"), "no targets: a new shem.json beside the nearest package.json")
  assert.deepEqual(JSON.parse((await import("node:fs")).readFileSync(join(none, "shem.json"), "utf8")), { targets: { staging: { url: "https://new.example.com", provider: "cloudflare" } } })
  recorder.server.close()
  ok("CLI17 named targets: shem.json or package.json's \"shem\": {\"targets\"} (the nearer wins, both a mistake), --target over $SHEM_TARGET, flags over the target over the environment, ${NAME} expanded ($${ literal, unset a mistake), literal credentials warned about, every refusal, shem targets [--json], deploy's record")

  // ---------------------------------------------------------------- CLI18 schema --openapi (ticket 61)
  const schemaRun = (args: ReadonlyArray<string>, options: CaptureOptions = {}) => call(["schema", ...args], options)
  const printed = await schemaRun(["--openapi"])
  expect(printed, { code: 0, err: [] }, "schema --openapi")
  assert.equal(printed.out.length, 1, "compact in a pipe: one line")
  const document = JSON.parse(printed.out[0]!) as Record<string, any>
  const checked = await new Validator().validate(document as never)
  assert.ok(checked.valid, `an OpenAPI 3.1 validator accepts it: ${String(JSON.stringify(checked.errors)).slice(0, 1000)}`)
  assert.ok(!(await new Validator().validate({ openapi: "3.1.0", paths: {} } as never)).valid, "(and refuses a document without info)")
  assert.deepEqual(document.info, { title: "shem", version: version, "x-shem-version": version }, "info from the nearest package.json; Shem's version")
  assert.equal("servers" in document, false, "no servers without --url")
  assert.deepEqual(document, Http.openApi([Counter, Ticker, Greet, Boom, Countdown, Double, Whose], { title: "shem", version }), "Http.openApi's document, for the same definitions and package data")
  assert.deepEqual(await schemaRun(["--openapi"]), printed, "two runs, the same bytes")
  const onTty = await schemaRun(["--openapi"], { isTTY: true })
  assert.ok(onTty.out.length > 1 && onTty.out[0] === "{" && JSON.stringify(JSON.parse(onTty.out.join("\n"))) === printed.out[0], "indented on a terminal")
  assert.deepEqual((await shem(["schema", "--openapi", "--app", appPath])).out, printed.out, "and in another process")
  // (the package.json nearest the module, not the working folder's)
  const elsewhere = tempDir(join(root, ".cli-schema-"))
  writeFileSync(join(elsewhere, "package.json"), JSON.stringify({ name: "my-app", version: "2.0.0" }))
  writeFileSync(join(elsewhere, "app.mjs"), `export { default } from ${JSON.stringify(appPath)}\n`)
  assert.deepEqual(JSON.parse((await shem(["schema", "--openapi", "--app", join(elsewhere, "app.mjs")])).out[0]!).info, { title: "my-app", version: "2.0.0", "x-shem-version": version })
  // --url: the document's server, and nothing sent
  let schemaRequests = 0
  const watched = await listen((req, res) => { schemaRequests++; req.resume(); res.writeHead(200, { "content-type": "application/json" }); res.end("null") })
  assert.deepEqual(JSON.parse((await schemaRun(["--openapi", "--url", "https://x.example"])).out[0]!).servers, [{ url: "https://x.example" }])
  assert.deepEqual(JSON.parse((await schemaRun(["--openapi", "--url", `${watched.base}/`])).out[0]!).servers, [{ url: watched.base }])
  assert.deepEqual(JSON.parse((await schemaRun(["--openapi"], { env: { SHEM_URL: watched.base } })).out[0]!).servers, [{ url: watched.base }], "$SHEM_URL")
  assert.equal(schemaRequests, 0, "schema sends no request")
  watched.server.close()
  // the mistakes: one shem: line, nothing on stdout, exit 2
  expect(await schemaRun([]), { code: 2, out: [], err: ["shem: schema needs a format: --openapi (Shem's own JSON Schemas: shem list --json)"] }, "no format")
  usage(await shem(["schema", "--openapi"], { cwd: tempDir(join(root, ".cli-schema-")) }), /^shem: schema reads the application's definitions, so it needs its module: [^\n]*$/, "no module")
  usage(await run(["schema", "--openapi", "--app", join(dir, "nope.js")]), /^shem: cannot load .*nope\.js: no such file$/, "a module that does not load")
  usage(await run(["schema", "--openapi", "--app", join(root, "dist", "test", "cli-bad.js")]), /^shem: \S+ does not default-export Cli\.app\(definitions, layer\)$/, "a module without Cli.app")
  usage(await schemaRun(["--openapi", "--url", "ftp://x.example"]), /^shem: --url "ftp:\/\/x\.example" is not an http:\/\/ or https:\/\/ URL/, "a non-http --url")
  usage(await schemaRun(["--openapi", "--url", "https://x.example", "-H", "Authorization: x"]), /^shem: schema sends nothing, so it takes no --header/, "-H")
  for (const flag of [["--idempotency-key", "k"], ["--at", "2999-12-24T09:00:00Z"]]) assert.equal((await schemaRun(["--openapi", ...flag])).code, 2, `${flag[0]} is refused`)
  for (const r of [await schemaRun([]), await schemaRun(["--openapi", "--url", "ftp://x"])]) assert.equal(r.err.length, 1, "one line")
  // the Layer is never built
  expect(await run(["schema", "--openapi", "--app", join(root, "dist", "test", "cli-app-broken.js")]), { code: 0, err: [] }, "a broken Layer's application has a document")
  assert.ok((await run(["schema", "--help"])).out.some((l) => l.includes("OpenAPI 3.1")), "schema --help")
  ok("CLI18 schema --openapi: a document an OpenAPI 3.1 validator accepts, Http.openApi's for the same definitions and package data (the package.json nearest the module); the same bytes each run, indented on a terminal; --url ($SHEM_URL) its servers, nothing sent; no format, no module, a broken module, a non-http --url, -H and the flags that send refused (exit 2, one line); the Layer never built")

  // ---------------------------------------------------------------- CLI19 --provider (ticket 57)
  {
    const free = join(root, "dist", "test", "cli-app-without-provider.js")
    const p57 = join(dir, "providers")
    mkdirSync(join(p57, "sub"), { recursive: true })
    writeFileSync(join(p57, "app.mjs"), `export { default } from ${JSON.stringify(free)}\n`)
    writeFileSync(join(p57, "package.json"), JSON.stringify({ name: "p57", shem: { app: "./app.mjs" } }))
    const at57 = (args: ReadonlyArray<string>, env: Record<string, string> = {}, cwd = p57) => shem(args, { cwd, env })
    const exists = (f: string) => existsSync(f)
    // (keys and handles aside: a fresh actor's key and a receipt's handle differ from run to run)
    const same = (lines: ReadonlyArray<string>) => lines.map((l) => l.replace(/create:[0-9a-f-]{36}/g, "create:K").replace(/"handle":"[^"]*"/g, "\"handle\":\"H\""))
    const db57 = join(p57, "flag.db")
    // (3) call, create, submit and trigger print and exit the same on memory and sqlite, keys and handles aside
    for (const args of [["call", "counter", '{"start":1}', "add", "by:=2"], ["call", "fn/greet", "name=Ada"], ["call", "ticker", "null", "count", "to:=2"],
      ["call", "counter", '{"start":0}', "fail"], ["create", "counter", "start:=5"], ["submit", "counter", '{"start":10}', "add", "by:=5"], ["trigger", "fn/greet", "name=Later"]]) {
      const onMemory = await at57([...args, "--provider", "memory"])
      const onSqlite = await at57([...args, "--provider", `sqlite:${db57}`])
      assert.deepEqual([onSqlite.code, same(onSqlite.out)], [onMemory.code, same(onMemory.out)], `${args.join(" ")}: the same stdout and exit code on memory and sqlite`)
      assert.deepEqual(onSqlite.err, onMemory.err.filter((l) => !l.startsWith("shem: note: this application is on ShemProvider.memory")), `${args.join(" ")}: stderr the same, but memory's note`)
    }
    // (4) on sqlite a key create printed is called by a later command, and a receipt submit printed attaches in another
    const created = await at57(["create", "counter", "start:=5", "--provider", `sqlite:${db57}`])
    expect(created, { code: 0, err: [] }, "create on sqlite: no note")
    const key57 = (JSON.parse(created.out[0]!) as { key: string }).key
    expect(await at57(["call", "counter", key57, "next", "--provider", `sqlite:${db57}`]), { code: 0, out: ["6"], err: [] }, "the key called by a later command")
    expect(await sh(`cd ${JSON.stringify(p57)} && node ${JSON.stringify(bin)} submit counter '{"start":3}' next --provider sqlite:flag.db | node ${JSON.stringify(bin)} attach @- --provider sqlite:flag.db`), { code: 0, out: ["4"], err: [] }, "submit | attach across two processes on sqlite")
    expect(await at57(["create", "counter", "start:=5", "--provider", "memory"]), { code: 0, err: [`shem: note: this application is on ShemProvider.memory, which keeps nothing past this process: the actor created ends with it; to keep it, choose --provider sqlite, or run the application with shem serve and add its --url`] }, "create on memory: the note")
    // (5) sqlite:<file> uses that file (relative to the working folder); sqlite alone .shem/store.db beside the package.json naming the app
    expect(await at57(["call", "fn/greet", "name=F", "--provider", "sqlite:rel.db"], {}, join(p57, "sub")), { code: 0, out: ['"Hello, F!"'] }, "sqlite:<file>")
    assert.ok(exists(join(p57, "sub", "rel.db")) && exists(db57), "sqlite:<file> made that file, relative to the working folder")
    expect(await at57(["call", "fn/greet", "name=S", "--provider", "sqlite"], {}, join(p57, "sub")), { code: 0, out: ['"Hello, S!"'] }, "sqlite alone")
    assert.ok(exists(join(p57, ".shem", "store.db")) && !exists(join(p57, "sub", ".shem")), "sqlite alone: .shem/store.db beside the package.json naming the app, not in the working folder")
    // (try, ticket 73's, runs on the provider chosen too: its own store, asked for unless --yes)
    const tried = await at57(["try", "fn/greet", "--count", "3", "--seed", "1", "--yes", "--provider", "sqlite:try.db"])
    assert.deepEqual([tried.code, tried.out[0]], [0, "fn/greet, seed 1, 3 calls"], "try --provider sqlite:<file>")
    assert.ok(exists(join(p57, "try.db")), "try --provider sqlite:<file> made that store")
    expect(await at57(["try", "fn/greet", "--provider", "cluster"]), { code: 2 }, "try --provider cluster: a mistake")
    const wd = join(dir, "providers-wd")
    mkdirSync(wd, { recursive: true })
    writeFileSync(join(wd, "package.json"), JSON.stringify({ name: "wd" }))
    expect(await shem(["call", "fn/greet", "name=W", "--provider", "sqlite", "--app", free], { cwd: wd }), { code: 0, out: ['"Hello, W!"'] }, "sqlite alone, the module given by --app")
    assert.ok(exists(join(wd, ".shem", "store.db")), "with --app, .shem/store.db in the working folder")
    // (6) flag over $SHEM_PROVIDER over package.json's "shem": {"provider"} over the default (memory)
    const pkg57 = join(dir, "providers-pkg")
    mkdirSync(pkg57, { recursive: true })
    writeFileSync(join(pkg57, "app.mjs"), `export { default } from ${JSON.stringify(free)}\n`)
    writeFileSync(join(pkg57, "package.json"), JSON.stringify({ name: "q", shem: { app: "./app.mjs", provider: "sqlite:pkg.db" } }))
    const made = (args: ReadonlyArray<string>, env: Record<string, string> = {}) => at57(["create", "counter", "start:=1", ...args], env, pkg57)
    expect(await at57(["create", "counter", "start:=1"]), { code: 0, err: [/* the default */ `shem: note: this application is on ShemProvider.memory, which keeps nothing past this process: the actor created ends with it; to keep it, choose --provider sqlite, or run the application with shem serve and add its --url`] }, "no choice: memory")
    expect(await made([]), { code: 0, err: [] }, "package.json's provider")
    assert.ok(exists(join(pkg57, "pkg.db")), "package.json's sqlite:<file>, relative to it")
    expect(await made([], { SHEM_PROVIDER: "sqlite:env.db" }), { code: 0, err: [] }, "$SHEM_PROVIDER over package.json's")
    assert.ok(exists(join(pkg57, "env.db")), "$SHEM_PROVIDER's file")
    expect(await made(["--provider", "sqlite:flag.db"], { SHEM_PROVIDER: "sqlite:env2.db" }), { code: 0, err: [] }, "--provider over $SHEM_PROVIDER")
    assert.ok(exists(join(pkg57, "flag.db")) && !exists(join(pkg57, "env2.db")), "--provider's file, not $SHEM_PROVIDER's")
    expect(await made(["--provider", "memory"], { SHEM_PROVIDER: "sqlite:env3.db" }), { code: 0, err: /keeps nothing past this process/ }, "--provider memory over the defaults")
    usage(await made([], { SHEM_PROVIDER: "sqlit" }), /^shem: \$SHEM_PROVIDER "sqlit" is no provider: memory, sqlite, sqlite:<file>, cloudflare-local, golem-local; did you mean sqlite\?$/, "$SHEM_PROVIDER is checked")
    writeFileSync(join(pkg57, "package.json"), JSON.stringify({ name: "q", shem: { app: "./app.mjs", provider: 7 } }))
    usage(await made([]), /"shem": \{"provider"\} is not a provider's name/, "package.json's provider is checked")
    // (7) a module that includes its provider: --provider refused, $SHEM_PROVIDER and package.json's ignored with a note
    usage(await call(["call", "counter", "null", "next", "--provider", "sqlite"]), /^shem: this module's Layer includes its provider; leave it out, Cli.app\(definitions, implementations\), to choose one$/, "--provider with a module that has its provider")
    expect(await call(["call", "fn/greet", "name=N"], { env: { SHEM_PROVIDER: "sqlite" } }), { code: 0, out: ['"Hello, N!"'], err: ["shem: note: this module's Layer includes its provider, so $SHEM_PROVIDER (sqlite .shem/store.db) is ignored"] }, "$SHEM_PROVIDER ignored for it, with a note")
    assert.ok(!exists(join(root, ".shem")), "and no store made")
    // (a Layer merging its provider beside implementations that read one optionally, as test/cli-app-mcp.ts's: its own)
    const merged = join(root, "dist", "test", "cli-app-mcp.js")
    usage(await call(["call", "fn/greet", "name=M", "--app", merged, "--provider", "sqlite"]), /^shem: this module's Layer includes its provider; leave it out/, "a provider merged beside implementations: the module's own")
    expect(await call(["call", "fn/greet", "name=M", "--app", merged], { env: { SHEM_PROVIDER: "sqlite" } }), { code: 0, out: ['"Hello, M!"'] }, "and run on it, $SHEM_PROVIDER ignored")
    assert.ok(!exists(join(root, ".shem")), "and still no store made")
    // (8) --provider with --url, an unknown name, sqlite: without a file, cluster, --golem-server without golem-local
    const freeApp = (await import(free)).default as Cli.App
    const callFree = (args: ReadonlyArray<string>, env: Record<string, string> = {}) => run(args, { app: freeApp, env })
    usage(await callFree(["call", "fn/greet", "--provider", "memory", "--url", plain.base]), /^shem: --provider chooses the provider the application runs on here, and --url calls a deployment, which runs on its own: give one of them$/, "--provider with --url")
    expect(await callFree(["call", "fn/greet", "name=U", "--provider", "memory"], { SHEM_URL: "http://127.0.0.1:1" }), { code: 0, out: ['"Hello, U!"'] }, "--provider over $SHEM_URL (a flag over the environment)")
    expect(await callFree(["call", "fn/greet", "name=U"], { SHEM_URL: plain.base, SHEM_PROVIDER: "sqlit" }), { code: 0, out: ['"Hello, U!"'] }, "$SHEM_URL: the provider's defaults are not read")
    usage(await callFree(["call", "fn/greet", "--provider", "nope"]), /^shem: --provider "nope" is no provider: memory, sqlite, sqlite:<file>, cloudflare-local, golem-local$/, "an unknown name, the names listed")
    usage(await callFree(["call", "fn/greet", "--provider", "sqlite:"]), /^shem: --provider sqlite: names no file/, "sqlite: without a file")
    usage(await callFree(["call", "fn/greet", "--provider", "cluster"]), /^shem: --provider cluster: Cluster is not offered in process .*shem-cluster's runners and call one with --url$/, "cluster points at runners and --url")
    usage(await callFree(["call", "fn/greet", "--golem-server", "http://localhost:9881"]), /^shem: --golem-server is golem-local's .*give --provider golem-local with it$/, "--golem-server without golem-local")
    usage(await callFree(["call", "fn/greet", "--provider", "golem-local", "--golem-server", "localhost:9881"]), /^shem: --golem-server "localhost:9881" is not an http:\/\/ or https:\/\/ URL/, "--golem-server not a URL")
    expect(await callFree(["list"], { SHEM_PROVIDER: "nope" }), { code: 0 }, "list reads definitions only: the provider does not change it")
    // a provider package's launcher: found from the module's folder; its notes, its answers, its stop; a start that fails exits 3
    const fake = join(dir, "providers-fake")
    mkdirSync(join(fake, "node_modules", "shem-cloudflare"), { recursive: true })
    mkdirSync(join(fake, "node_modules", "shem-golem"), { recursive: true })
    writeFileSync(join(fake, "app.mjs"), `export { default } from ${JSON.stringify(free)}\n`)
    writeFileSync(join(fake, "package.json"), JSON.stringify({ name: "fake" }))
    writeFileSync(join(fake, "node_modules", "shem-cloudflare", "package.json"), JSON.stringify({ name: "shem-cloudflare", type: "module", exports: { "./local": "./local.mjs" } }))
    writeFileSync(join(fake, "node_modules", "shem-cloudflare", "local.mjs"), [
      "import { writeFileSync } from \"node:fs\"",
      "export const launcher = { start: async (o) => { o.note(`fake started ${o.module.endsWith(\"app.mjs\")} in ${o.home}`)",
      "  return { handle: async (r) => new Response(JSON.stringify(new URL(r.url).pathname), { headers: { \"content-type\": \"application/json\" } }),",
      "    stop: async () => { writeFileSync(o.home + \"/stopped\", \"yes\") }, store: o.home + \"/.shem/cloudflare\" } } }"].join("\n"))
    writeFileSync(join(fake, "node_modules", "shem-golem", "package.json"), JSON.stringify({ name: "shem-golem", type: "module", exports: { "./local": "./local.mjs" } }))
    writeFileSync(join(fake, "node_modules", "shem-golem", "local.mjs"), "export default { start: async (o) => { o.note(`server ${o.golemServer}`); throw new Error(\"the golem CLI is not installed\") } }\n")
    expect(await shem(["call", "fn/greet", "--provider", "cloudflare-local", "--app", join(fake, "app.mjs")], { cwd: fake }), { code: 0, out: ['"/fn/greet"'], err: [`shem: note: fake started true in ${fake}`] }, "a launcher answers, its notes on stderr")
    assert.ok(exists(join(fake, "stopped")), "and is stopped when the command ends")
    expect(await run(["call", "fn/greet", "--provider", "golem-local", "--golem-server", "http://localhost:1", "--app", join(fake, "app.mjs")]), { code: 3, out: [], err: ["shem: note: server http://localhost:1", "shem: golem-local did not start: the golem CLI is not installed"] }, "a launcher that fails: exit 3, saying why")
    expect(await run(["call", "fn/greet", "--provider", "cloudflare-local", "--app", free]), { code: 3, out: [], err: [/* none beside dist/ */ "shem: cloudflare-local did not start: the shem-cloudflare package is not installed beside the application (npm install shem-cloudflare)"] }, "no provider package: exit 3")
    usage(await run(["call", "fn/greet", "--provider", "cloudflare-local"], { app: freeApp }), /^shem: cloudflare-local runs the application's module, and none was loaded/, "a launcher needs the module's file")
    usage(await call(["call", "fn/greet", "--provider", "cloudflare-local"]), /^shem: this module's Layer includes its provider/, "a launcher's provider refused for a module with its own")
    // ticket 78: a target without a url runs in process on its provider (resolved against its file); --provider over
    // it; a url target with --provider a mistake
    writeFileSync(join(p57, "shem.json"), JSON.stringify({ targets: { dev: { provider: "sqlite:.shem/dev.db" }, mem: { provider: "memory" }, remote: { url: plain.base } } }))
    const devKey = (JSON.parse((await at57(["create", "counter", "start:=7", "--target", "dev"], {}, join(p57, "sub"))).out[0]!) as { key: string }).key
    assert.ok(exists(join(p57, ".shem", "dev.db")), "the target's sqlite file, beside its shem.json")
    expect(await at57(["call", "counter", devKey, "next", "--target", "dev"], {}, join(p57, "sub")), { code: 0, out: ["8"], err: [] }, "an in-process target keeps its key")
    expect(await at57(["create", "counter", "start:=1", "--target", "dev", "--provider", "memory"]), { code: 0, err: /keeps nothing past this process/ }, "--provider over the target's")
    expect(await at57(["create", "counter", "start:=1", "--target", "dev"], { SHEM_URL: "http://127.0.0.1:1", SHEM_PROVIDER: "memory" }), { code: 0, err: [] }, "the target's provider over $SHEM_PROVIDER and $SHEM_URL")
    usage(await at57(["call", "fn/greet", "--target", "remote", "--provider", "memory"]), /^shem: target "remote" is a deployment \(its url\), which runs on its own provider: leave out --provider$/, "a url target with --provider")
    ok("CLI19 --provider: a module without its provider runs on memory or sqlite alike (call, create, submit | attach, trigger); sqlite keeps keys, memory says it does not; sqlite:<file> and sqlite's .shem/store.db; flag over target over $SHEM_PROVIDER over package.json over memory; a module with its provider refuses --provider and ignores the defaults with a note; --url, unknown names, cluster and --golem-server mistakes; a provider package's launcher; in-process targets")
  }

  plain.server.close(); signed.server.close(); tokened.server.close(); html.server.close()
  await Effect.runPromise(Scope.close(scope, Exit.void))
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
