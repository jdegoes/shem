// `shem doctor` (ticket 63): every check against a good application and each broken one (test/cli-app-broken.ts,
// cli-app-unimplemented.ts, cli-bad.ts, a missing module, none, a .ts module with .js specifiers, a malformed config,
// an unwritable SQLite store, two copies of effect), and over --url against Http.handler on a Node server (a closed
// port, an HTML page, Http.verified, a deployment lacking definitions, a counter's state left alone); --json against
// the text; a mistake in doctor's own command line. In this process (Cli.run), except where a working folder is
// needed (bin/shem.mjs).
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { Readable } from "node:stream"
import { Effect, Exit, Layer, Scope } from "effect"
import { Http } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"
import application, { Counter, Greet, env } from "./cli-app.js"
import { capturedPromise as run, type Captured, type CaptureOptions } from "./cli-capture.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("cli-doctor")

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const dist = (name: string) => join(root, "dist", "test", `${name}.js`)
const dir = tempDir(join(root, ".cli-doctor-test-"))
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")

interface Line { readonly status: string; readonly id: string; readonly message: string; readonly fix?: string }
/** The report's lines read back: each check's status, id, message and fix. */
const report = (r: Captured): ReadonlyArray<Line> => {
  const out: Array<Line> = []
  for (const l of r.out) {
    const fix = /^ {6}fix: (.*)$/.exec(l)
    if (fix !== null) { out[out.length - 1] = { ...out[out.length - 1]!, fix: fix[1]! }; continue }
    const m = /^(ok|warn|fail|skip) +(\S+)(?: +(.*))?$/.exec(l)
    assert.ok(m !== null, `a report line: ${JSON.stringify(l)}`)
    out.push({ status: m[1]!, id: m[2]!, message: m[3] ?? "" })
  }
  return out
}
const IDS = ["node", "config", "module.found", "module.loads", "module.app", "versions", "layer", "definitions", "provider", "url", "url.auth", "url.definitions"]
const doctor = async (args: ReadonlyArray<string>, options: CaptureOptions = {}) => {
  const r = await run(["doctor", ...args], options)
  const checks = report(r)
  assert.deepEqual(checks.map((c) => c.id), IDS, `every check, in order (${JSON.stringify(r.out)})`)
  assert.deepEqual(r.err, [], `nothing on stderr (${JSON.stringify(r.err)})`)
  for (const c of checks) if (c.status === "warn" || c.status === "fail") assert.ok(c.fix !== undefined, `${c.id} says a fix`)
  assert.equal(r.code, checks.some((c) => c.status === "fail") ? 1 : 0, `exit 1 exactly when a check fails (${JSON.stringify(r.out)})`)
  const of = (id: string) => checks.find((c) => c.id === id)!
  return { r, checks, of }
}
const is = (c: Line, status: string, message?: RegExp) => {
  assert.equal(c.status, status, `${c.id}: ${c.status} ${c.message}`)
  if (message !== undefined) assert.match(c.message, message, `${c.id}'s message`)
}
/** bin/shem.mjs in a working folder of its own. */
const shem = (args: ReadonlyArray<string>, cwd: string, more: Record<string, string> = {}) => new Promise<Captured>((done) => {
  const child = spawn(process.execPath, [bin, ...args], { cwd, env: { PATH: process.env.PATH ?? "", ...more } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
/** A Node HTTP server around a fetch handler. */
const serving = async (handle: (request: Request) => Promise<Response>): Promise<{ readonly base: string; readonly server: Server }> => {
  const server = createServer((req, res) => {
    const request = new Request(`http://localhost${req.url}`, { method: req.method, headers: req.headers as Record<string, string>,
      ...(req.method === "POST" ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {}) } as RequestInit)
    void handle(request).then(async (response) => {
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    })
  })
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up))
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server }
}

const main = async () => {
  // ---------------------------------------------------------------- DOC1 a good application
  for (const [what, args, options] of [["given to Cli.run", [], { app: application }], ["--app", ["--app", dist("cli-app")], {}]] as const) {
    const { r, checks, of } = await doctor(args, options)
    assert.equal(r.code, 0, what)
    for (const c of checks) if (c.id !== "provider") assert.ok(c.status === "ok" || c.status === "skip", `${what}: ${c.id} is ${c.status}`)
    is(of("node"), "ok", new RegExp(`^v${process.versions.node.replace(/\./g, "\\.")}$`))
    is(of("module.app"), "ok", /^2 actor types, 5 functions$/)
    is(of("versions"), "ok", /^effect 4\.\d+\.\d+, shem \d+\.\d+\.\d+/)
    is(of("layer"), "ok")
    is(of("definitions"), "ok", /^Http\.handler finds 2 actor types and 5 functions$/)
    is(of("provider"), "warn", /^ShemProvider\.memory: nothing create, submit or trigger leave outlives a command$/)
    assert.match(of("provider").fix!, /shem serve/)
    for (const id of ["url", "url.auth", "url.definitions"]) is(of(id), "skip", /^no --url$/)
  }
  is((await doctor(["--app", dist("cli-app")])).of("module.found"), "ok", /cli-app\.js \(--app\)$/)
  is((await doctor([], { env: { SHEM_APP: dist("cli-app") } })).of("module.found"), "ok", /cli-app\.js \(from \$SHEM_APP\)$/)
  ok("DOC1 a good application: every check ok or skip, provider warns about ShemProvider.memory (naming shem serve), exit 0; module.found says by which rule")

  // ---------------------------------------------------------------- DOC2 a Layer that fails; definitions not implemented; not Cli.app
  {
    const { of } = await doctor(["--app", dist("cli-app-broken")])
    is(of("layer"), "fail", /^the application did not start: the database is not there$/)
    is(of("definitions"), "skip"); is(of("provider"), "skip")
  }
  {
    const { of } = await doctor(["--app", dist("cli-app-unimplemented")])
    is(of("layer"), "ok")
    is(of("definitions"), "fail", /fn\/greet \(not implemented\).*counter \(not hosted\)/)
  }
  {
    const { of } = await doctor(["--app", dist("cli-bad")])
    is(of("module.loads"), "ok")
    is(of("module.app"), "fail", /^its default export is not Cli\.app\(definitions, layer\)/)
    for (const id of ["layer", "definitions", "provider"]) is(of(id), "skip")
  }
  ok("DOC2 cli-app-broken: layer fails naming the database, definitions and provider skip; cli-app-unimplemented: definitions fails naming fn/greet and counter; cli-bad: module.app fails; exit 1")

  // ---------------------------------------------------------------- DOC3 no module, a missing one, a .ts module with .js specifiers
  const nowhere = join(dir, "nowhere")
  mkdirSync(nowhere)
  writeFileSync(join(nowhere, "package.json"), "{}")
  for (const [what, args] of [["a missing module", ["doctor", "--app", "./missing.js"]], ["no module at all", ["doctor"]]] as const) {
    const r = await shem(args, nowhere)
    assert.equal(r.code, 1, `${what}: exit 1 (${JSON.stringify(r)})`)
    const c = report(r).find((x) => x.id === "module.found")!
    is(c, "fail")
    assert.match(c.fix!, /--app <module>, set \$SHEM_APP, or add "shem": \{"app": "\.\/dist\/app\.js"\} to package\.json/, `${what}: the fix names the three ways`)
    for (const id of ["module.loads", "module.app", "layer"]) is(report(r).find((x) => x.id === id)!, "skip")
  }
  const ts = join(dir, "ts")
  mkdirSync(ts)
  writeFileSync(join(ts, "defs.ts"), "export const n: number = 1\n")
  writeFileSync(join(ts, "app.ts"), "import { n } from \"./defs.js\"\nexport default n\n")
  {
    const { of } = await doctor(["--app", join(ts, "app.ts")])
    is(of("module.found"), "ok")
    is(of("module.loads"), "fail", /^cannot load .*app\.ts: Cannot find module '.*defs\.js'$/)
    assert.match(of("module.loads").fix!, /relative imports name \.ts files \(Node does not rewrite a \.js specifier\): import "\.\/defs\.ts"/)
    is(of("module.app"), "skip")
  }
  ok("DOC3 a missing module and no module: module.found fails naming --app, $SHEM_APP and package.json; a .ts module importing ./defs.js: module.loads fails naming the specifier rule")

  // ---------------------------------------------------------------- DOC4 config: a malformed "shem", $SHEM_URL without a scheme
  const malformed = join(dir, "malformed")
  mkdirSync(malformed)
  writeFileSync(join(malformed, "package.json"), JSON.stringify({ shem: { app: 5 } }))
  {
    const r = await shem(["doctor", "--app", dist("cli-app")], malformed)
    assert.equal(r.code, 1)
    const c = report(r).find((x) => x.id === "config")!
    is(c, "fail", /"shem" is not \{"app": "<module>"\}/)
    is(report(r).find((x) => x.id === "module.found")!, "ok")
  }
  {
    const { of } = await doctor([], { app: application, env: { SHEM_URL: "localhost:8787" } })
    is(of("config"), "fail", /^\$SHEM_URL "localhost:8787" is not an http:\/\/ or https:\/\/ URL \(for example http:\/\/localhost:8787\)$/)
    is(of("layer"), "ok")
  }
  is((await doctor([], { app: application, env: { SHEM_TARGET: "nope" } })).of("config"), "fail", /no target "nope"/)
  ok("DOC4 config fails on a package.json \"shem\" that is not {\"app\": ...}, a $SHEM_URL without a scheme, and an unknown target")

  // ---------------------------------------------------------------- DOC5 SQLite: the store file, and one that does not open for writing
  const db = join(dir, "store.db")
  const sqlite = await shem(["doctor", "--app", dist("cli-app-sqlite")], dir, { SHEM_CLI_DB: db })
  assert.equal(sqlite.code, 0, JSON.stringify(sqlite))
  is(report(sqlite).find((x) => x.id === "provider")!, "ok", new RegExp(`its store ${db.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")} opens for writing$`))
  chmodSync(db, 0o444)
  const locked = await shem(["doctor", "--app", dist("cli-app-sqlite")], dir, { SHEM_CLI_DB: db })
  chmodSync(db, 0o644)
  assert.equal(locked.code, 1, JSON.stringify(locked))
  is(report(locked).find((x) => x.id === "provider")!, "fail", /store .*store\.db does not open for writing \(permission denied\)$/)
  ok("DOC5 test/cli-app-sqlite.ts: provider names the store file; a read-only one fails")

  // ---------------------------------------------------------------- DOC6 --url: Shem, a closed port, HTML, Http.verified
  const scope = await Effect.runPromise(Scope.make())
  const context = await Effect.runPromise(Layer.buildWithScope(env, scope))
  const handle = await Effect.runPromise(Effect.provideContext(Http.handler(...(application[Cli.appKey].definitions as never as [])), context as never)) as Http.Handler
  const full = await serving(handle)
  {
    const { of } = await doctor(["--url", full.base])
    is(of("url"), "ok", /answers as Shem \(405 to a GET\)$/)
    is(of("url.auth"), "ok", /^accepted, with no credentials sent$/)
    is(of("url.definitions"), "skip", /no module/)
    for (const id of ["layer", "definitions", "provider"]) is(of(id), "skip", /with --url the Layer is not built/)
    is(of("module.found"), "skip")
  }
  const closed = createServer()
  await new Promise<void>((up) => closed.listen(0, "127.0.0.1", up))
  const closedPort = (closed.address() as AddressInfo).port
  await new Promise<void>((down) => closed.close(() => down()))
  is((await doctor(["--url", `http://127.0.0.1:${closedPort}`])).of("url"), "fail", /^cannot reach http:\/\/127\.0\.0\.1:\d+: .*ECONNREFUSED/)
  const html = await serving(async () => new Response("<html><body>Bad gateway</body></html>", { status: 502, headers: { "content-type": "text/html" } }))
  {
    const { of } = await doctor(["--url", html.base])
    is(of("url"), "fail", /answered 502 with a body that is not JSON, so it is not a Shem application/)
    is(of("url.auth"), "skip")
  }
  const verified = await serving(Http.verified((request) => Effect.succeed(request.headers.get("authorization") === "Bearer t0ken"))(handle))
  {
    const { of } = await doctor(["--url", verified.base])
    is(of("url"), "ok", /answered 401$/)
    is(of("url.auth"), "fail", /refused the request \(401: the request is not verified\); no credentials were sent$/)
    assert.match(of("url.auth").fix!, /-H 'Authorization: Bearer \.\.\.'.*Cli\.app\(definitions, layer, \{ headers \}\)/)
  }
  {
    const { of } = await doctor(["--url", verified.base, "-H", "Authorization: Bearer t0ken"])
    is(of("url"), "ok"); is(of("url.auth"), "ok", /^accepted: Authorization$/)
  }
  ok("DOC6 --url: Http.handler answers as Shem; a closed port fails as unreachable; an HTML page as not Shem; behind Http.verified url.auth fails without the header and passes with it")

  // ---------------------------------------------------------------- DOC7 url.definitions, and nothing ran
  const next = async (base: string) => (await (await fetch(`${base}/counter/${encodeURIComponent('arg:{"start":100}')}/next`, { method: "POST", headers: { authorization: "Bearer t0ken" } })).json()) as number
  assert.equal(await next(full.base), 101)
  {
    const { of } = await doctor(["--url", full.base], { app: application })
    is(of("url.definitions"), "ok", /^serves 2 actor types and 5 functions$/)
  }
  {
    const { of } = await doctor(["--url", verified.base, "-H", "Authorization: Bearer t0ken"], { app: application })
    is(of("url.definitions"), "ok")
  }
  assert.equal(await next(full.base), 102, "no implementation ran: the counter's state is unchanged by doctor")
  const partial = await serving(await Effect.runPromise(Effect.provideContext(Http.handler(Counter, Greet), context as never)) as Http.Handler)
  {
    const { r, of } = await doctor(["--url", partial.base], { app: application })
    assert.equal(r.code, 1)
    is(of("url.definitions"), "fail", /^the deployment does not serve: ticker, fn\/boom, fn\/countdown, fn\/double, fn\/whose$/)
  }
  ok("DOC7 --url with a module: url.definitions is ok when each is served, fails naming each one the deployment lacks; no implementation ran (a counter's state is unchanged)")

  // ---------------------------------------------------------------- DOC8 --json matches the text
  for (const [args, options] of [[[], { app: application }], [["--app", dist("cli-app-broken")], {}], [["--url", partial.base], { app: application }]] as const) {
    const text = await run(["doctor", ...args], options)
    const json = await run(["doctor", "--json", ...args], options)
    assert.equal(json.code, text.code)
    assert.equal(json.out.length, 1, "one line in a pipe")
    const doc = JSON.parse(json.out[0]!) as { ok: boolean; checks: ReadonlyArray<Line> }
    assert.deepEqual(Object.keys(doc), ["ok", "checks"])
    assert.equal(doc.ok, json.code === 0)
    assert.deepEqual(doc.checks.map((c) => ({ status: c.status, id: c.id, message: c.message, ...(c.fix === undefined ? {} : { fix: c.fix }) })), report(text))
  }
  ok("DOC8 --json prints one document matching the text, ok false exactly when the exit code is 1")

  // ---------------------------------------------------------------- DOC9 two copies of effect
  const twice = join(dir, "twice")
  mkdirSync(join(twice, "node_modules", "effect"), { recursive: true })
  writeFileSync(join(twice, "node_modules", "effect", "package.json"), JSON.stringify({ name: "effect", version: "4.0.0" }))
  writeFileSync(join(twice, "app.mjs"), `export { default } from ${JSON.stringify(dist("cli-app"))}\n`)
  {
    const { of } = await doctor(["--app", join(twice, "app.mjs")])
    is(of("module.app"), "ok")
    is(of("versions"), "fail", /^two copies of effect: the application resolves effect 4\.0\.0 \(.*twice\/node_modules\/effect\), and shem runs on effect 4\.\d+\.\d+/)
  }
  const pinned = join(dir, "pinned")
  mkdirSync(join(pinned, "node_modules", "shem-golem"), { recursive: true })
  writeFileSync(join(pinned, "node_modules", "shem-golem", "package.json"), JSON.stringify({ name: "shem-golem", version: "0.1.0", dependencies: { effect: "4.0.0" } }))
  writeFileSync(join(pinned, "app.mjs"), `export { default } from ${JSON.stringify(dist("cli-app"))}\n`)
  is((await doctor(["--app", join(pinned, "app.mjs")])).of("versions"), "fail", /shem-golem pins effect 4\.0\.0, and the application resolves effect 4\.\d+\.\d+/)
  ok("DOC9 versions fails on two copies of effect, and on a provider package pinning another effect than the one resolved")

  // ---------------------------------------------------------------- DOC10 mistakes in doctor's own command line; help
  for (const [args, err] of [
    [["--nope"], /^shem: [^\n]+\nshem: see 'shem doctor --help'$/],
    [["--idempotency-key", "k"], /^shem: [^\n]+\nshem: see 'shem doctor --help'$/],
    [["--at", "2030-01-01T00:00:00Z"], /^shem: [^\n]+\nshem: see 'shem doctor --help'$/],
    [["--url", "ftp://x"], /^shem: --url "ftp:\/\/x" is not an http:\/\/ or https:\/\/ URL/],
    [["-H", "nope"], /^shem: --header "nope" is not 'Name: value'$/],
    [["-H", "A: b"], /^shem: --header is sent only with --url/]
  ] as const) {
    const r = await run(["doctor", ...args], { app: application })
    assert.equal(r.code, 2, `${args.join(" ")}: exit ${r.code}`)
    assert.deepEqual(r.out, [])
    assert.match(r.err.join("\n"), err)
  }
  const help = await run(["doctor", "--help"])
  assert.equal(help.code, 0)
  assert.ok(help.out.some((l) => l.includes("--json")) && help.out.some((l) => l.includes("changes nothing")))
  assert.ok((await run(["--help"])).out.some((l) => /^\s+doctor\s/.test(l)), "shem --help lists doctor")
  ok("DOC10 a bad doctor flag (--nope, --idempotency-key, --at), a bad --url or -H, and -H without --url: one shem: line on stderr, exit 2; doctor --help")

  // ---------------------------------------------------------------- DOC11 --provider (ticket 57)
  {
    const free = dist("cli-app-without-provider")
    const freeApp = (await import(free)).default as Cli.App
    const onMemory = await doctor([], { app: freeApp })
    is(onMemory.of("layer"), "ok"); is(onMemory.of("definitions"), "ok")
    is(onMemory.of("provider"), "warn", /^memory .*: nothing create, submit or trigger leave outlives a command$/)
    assert.match(onMemory.of("provider").fix!, /--provider sqlite/)
    const db = join(dir, "doc11", "store.db")
    const onSqlite = await doctor(["--provider", `sqlite:${db}`], { app: freeApp })
    is(onSqlite.of("provider"), "ok", /its store .*store\.db is made by the first command$/)
    assert.ok(!existsSync(join(dir, "doc11")), "sqlite checked, nothing made")
    is((await doctor(["--provider", "cloudflare-local"], { app: freeApp })).of("provider"), "fail", /runs the application's module, and none was loaded$/)
    is((await doctor(["--app", free, "--provider", "cloudflare-local"])).of("provider"), "fail", /cloudflare-local .*: the shem-cloudflare package is not installed beside the application/)
    is((await doctor(["--provider", "cluster"], { app: freeApp })).of("provider"), "fail", /Cluster is not offered in process/)
    is((await doctor(["--provider", "sqlite"], { app: application })).of("provider"), "fail", /^this module's Layer includes its provider, and --provider chooses sqlite/)
    is((await doctor(["--provider", "memory", "--url", "http://127.0.0.1:1"], { app: freeApp })).of("config"), "fail", /--provider chooses the provider .*--url calls a deployment/)
  }
  ok("DOC11 --provider: a module without its provider built over memory for its checks, the provider chosen checked and not started (memory warned of, sqlite's store not made, cloudflare-local's package, cluster and --provider for a module with its own failing), and --provider with --url a config failure")

  for (const s of [full, html, verified, partial]) s.server.close()
  await Effect.runPromise(Scope.close(scope, Exit.void))
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
