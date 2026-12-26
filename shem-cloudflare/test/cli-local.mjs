// `shem --provider cloudflare-local` (ticket 57): a module without its provider (test/cli-app.ts) bundled as a Worker
// (src/local.mjs, src/app-host.ts) and run on Miniflare. Each command prints and exits as on memory, keys and handles
// aside; keys and receipts outlive a command (Durable Object storage in .shem/cloudflare/); a Node-only import, or a
// missing Miniflare, exits 3 saying which; `shem serve --provider cloudflare-local` answers --url commands. The `shem`
// command is the installed copy of the core's (node_modules/shem/bin/shem.mjs), in processes of its own.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { outputSchema } from "shem/cli"
import { assertOutput } from "shem/test-properties/outputs"
import { tempDir } from "./temp.mjs"
import { asNotes, runtimeLog } from "../src/local.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const bin = join(root, "node_modules", "shem", "bin", "shem.mjs")
const app = join(root, "test", "cli-app.ts")
const project = tempDir(join(tmpdir(), "shem-cf-cli-"))
writeFileSync(join(project, "package.json"), JSON.stringify({ name: "p", shem: { app } }))
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const shem = (args, options = {}) => new Promise((done, fail) => {
  const child = spawn(process.execPath, [bin, ...args], { cwd: options.cwd ?? project, env: { PATH: process.env.PATH ?? "", ...options.env } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end(options.input ?? "")
  // (every line checked against shem output-schema (ticket 79): a body Miniflare's Worker sends that no shape describes,
  // or one that differs from memory's, fails here)
  child.on("close", (code) => { const r = { code: code ?? -1, out: lines(out), err: lines(err) }; try { assertOutput(outputs, args, r); done(r) } catch (e) { fail(e) } })
})
const outputs = outputSchema()
const same = (ls) => ls.map((l) => l.replace(/create:[0-9a-f-]{36}/g, "create:K").replace(/"handle":"[^"]*"/g, "\"handle\":\"H\""))
const MEMORY_NOTE = /^shem: note: this application is on ShemProvider\.memory/

let failed = false
// (`SHEM_CLI_LOCAL_ONLY=<check>`: only that check, which then runs alone: its mutant's run, test/check-seed-mutants.mjs)
const only = process.env.SHEM_CLI_LOCAL_ONLY
const check = async (name, f) => {
  if (only !== undefined && name.split(" ")[0] !== only) return
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}

await check("CLI-CF1 on cloudflare-local, call, create, submit and trigger print and exit as on memory (keys and handles aside)", async () => {
  for (const args of [["call", "counter", '{"start":1}', "add", "by:=2"], ["call", "fn/greet", "name=Ada"], ["call", "ticker", "null", "count", "to:=2"],
    ["call", "fn/countdown", "from:=2"], ["call", "counter", '{"start":0}', "fail"], ["call", "fn/boom"], ["create", "counter", "start:=5"],
    ["submit", "counter", '{"start":10}', "add", "by:=5"], ["trigger", "fn/greet", "name=Later"], ["call", "nosuch", "null", "x"]]) {
    const onMemory = await shem([...args, "--provider", "memory"])
    const onCloudflare = await shem([...args, "--provider", "cloudflare-local"])
    assert.deepEqual([onCloudflare.code, same(onCloudflare.out)], [onMemory.code, same(onMemory.out)], `${args.join(" ")}: stdout and exit code`)
    assert.deepEqual(onCloudflare.err, onMemory.err.filter((l) => !MEMORY_NOTE.test(l)), `${args.join(" ")}: stderr, but memory's note`)
  }
})

await check("CLI-CF2 cloudflare-local keeps keys and receipts across commands, in .shem/cloudflare/ of the package.json naming the app", async () => {
  const made = await shem(["create", "counter", "start:=5", "--provider", "cloudflare-local"])
  assert.equal(made.code, 0, made.err.join("\n"))
  const key = JSON.parse(made.out[0]).key
  assert.deepEqual(await shem(["call", "counter", key, "next", "--provider", "cloudflare-local"], { cwd: tempDir(join(tmpdir(), "shem-cf-cwd-")), env: { SHEM_APP: app } }).then((r) => r.code), 2,
    "(another home: --app's, the working folder, has no such key)")
  assert.deepEqual(await shem(["call", "counter", key, "next", "--provider", "cloudflare-local"]), { code: 0, out: ["6"], err: [] }, "the key, called by a later command")
  const submitted = await shem(["submit", "counter", '{"start":3}', "next", "--provider", "cloudflare-local"])
  assert.equal(submitted.code, 0)
  assert.deepEqual(await shem(["attach", "@-", "--provider", "cloudflare-local"], { input: submitted.out[0] }), { code: 0, out: ["4"], err: [] }, "a receipt one command printed attaches in another")
  assert.ok(existsSync(join(project, ".shem", "cloudflare")), "the Durable Objects' storage")
})

await check("CLI-CF3 on cloudflare-local, an implementation importing a Node-only module exits 3 naming the import; a missing Miniflare exits 3; a module with its provider exits 2", async () => {
  const node = await shem(["call", "fn/uname", "--provider", "cloudflare-local", "--app", join(root, "test", "cli-app-node.ts")])
  assert.equal(node.code, 3)
  assert.deepEqual(node.out, [])
  assert.match(node.err.join("\n"), /^shem: cloudflare-local did not start: the module cannot be bundled as a Worker: .*cli-app-node\.ts:\d+ imports node:child_process, which a Worker does not have$/)
  // (a package that resolves as shem-cloudflare does, whose launcher cannot import Miniflare)
  const bare = tempDir(join(tmpdir(), "shem-cf-nomf-"))
  mkdirSync(join(bare, "node_modules", "shem-cloudflare"), { recursive: true })
  writeFileSync(join(bare, "package.json"), JSON.stringify({ name: "bare" }))
  writeFileSync(join(bare, "app.mjs"), `export { default } from ${JSON.stringify(app)}\n`)
  writeFileSync(join(bare, "node_modules", "shem-cloudflare", "package.json"), JSON.stringify({ name: "shem-cloudflare", type: "module", exports: { "./local": "./local.mjs" } }))
  writeFileSync(join(bare, "node_modules", "shem-cloudflare", "local.mjs"),
    `import { make } from ${JSON.stringify(join(root, "src", "local.mjs"))}\nexport const launcher = make({ esbuild: () => import(${JSON.stringify(import.meta.resolve("esbuild"))}), miniflare: () => import("miniflare-not-installed") })\n`)
  assert.deepEqual(await shem(["call", "fn/greet", "--provider", "cloudflare-local", "--app", "app.mjs"], { cwd: bare }),
    { code: 3, out: [], err: ["shem: cloudflare-local did not start: Miniflare is not installed beside shem-cloudflare (npm install -D miniflare): cloudflare-local runs the Worker on it"] })
  const own = await shem(["call", "fn/g", "--provider", "cloudflare-local", "--app", join(root, "test", "cli-app-own.ts")])
  assert.equal(own.code, 2)
  assert.deepEqual(own.err, ["shem: this module's Layer includes its provider; leave it out, Cli.app(definitions, implementations), to choose one"])
})

/** `shem serve --provider cloudflare-local` in the project, once its ports file is there. */
const serving = async (ports) => {
  rmSync(ports, { force: true })
  const child = spawn(process.execPath, [bin, "serve", "--port", "0", "--ports-file", ports, "--provider", "cloudflare-local"], { cwd: project, env: { PATH: process.env.PATH ?? "" } })
  let err = ""
  child.stderr.on("data", (b) => { err += b })
  const ended = new Promise((done) => child.on("close", (code) => done(code)))
  for (const until = Date.now() + 60_000; !existsSync(ports); await new Promise((go) => setTimeout(go, 50)))
    if (Date.now() > until) { child.kill("SIGKILL"); throw new Error(`serve did not start: ${err}`) }
  return { child, ended, err: () => err, info: JSON.parse(readFileSync(ports, "utf8")) }
}

await check("CLI-CF4 shem serve --provider cloudflare-local answers --url commands as serve on sqlite does", async () => {
  const ports = join(project, "ports.json")
  const { child, ended, err: said, info } = await serving(ports)
  assert.deepEqual([info.provider, info.store], ["cloudflare-local", join(project, ".shem", "cloudflare")], "the ports file names the provider and its storage")
  const made = await shem(["create", "counter", "start:=5", "--url", info.url])
  assert.equal(made.code, 0, made.err.join("\n"))
  assert.deepEqual(await shem(["call", "counter", JSON.parse(made.out[0]).key, "next", "--url", info.url]), { code: 0, out: ["6"], err: [] })
  assert.deepEqual(await shem(["call", "ticker", "null", "count", "to:=1", "--url", info.url]), { code: 0, out: ['{"element":1}', '{"result":"done"}'], err: [] })
  const submitted = await shem(["submit", "counter", '{"start":0}', "next", "--url", info.url])
  assert.deepEqual(await shem(["attach", "@-", "--url", info.url], { input: submitted.out[0] }), { code: 0, out: ["1"], err: [] })
  child.kill("SIGTERM")
  assert.equal(await ended, 0)
  assert.match(said(), /^shem: serving .* on cloudflare-local .*\.shem\/cloudflare \(Ctrl-C stops\)\n$/)
})

await check("CLI-CF5 shem restart behind serve --provider cloudflare-local: the whole application (graceful or --crash) keeps its objects' storage; one actor is its object evicted, and a call in flight on it still hears its real end (ticket 72's criterion 9)", async () => {
  const ports = join(project, "ports-restart.json")
  const s = await serving(ports)
  try {
    const url = s.info.url
    const made = await shem(["create", "counter", "start:=5", "--url", url])
    const key = JSON.parse(made.out[0]).key
    assert.deepEqual((await shem(["call", "counter", key, "next", "--url", url])).out, ["6"])
    for (const crash of [false, true]) {
      const r = await shem(["restart", "--url", url, ...(crash ? ["--crash"] : [])])
      assert.equal(r.code, 0, r.err.join("\n"))
      assert.deepEqual(JSON.parse(r.out[0]).restarted, true)
      assert.deepEqual((await shem(["call", "counter", key, "next", "--url", url])).out, [crash ? "8" : "7"], `after a ${crash ? "crash" : "restart"}, the actor's state kept`)
    }
    // (one actor: its object evicted while a call on it waits on a slow function)
    const inFlight = shem(["call", "job", '{"n":"a"}', "run", "millis:=1500", "--url", url])
    await new Promise((go) => setTimeout(go, 500))
    const one = await shem(["restart", "--url", url, "job", '{"n":"a"}'])
    assert.equal(one.code, 0, one.err.join("\n"))
    const answered = JSON.parse(one.out[0])
    assert.deepEqual([answered.restarted, answered.actor, answered.key, answered.cut], [true, "job", 'arg:{"n":"a"}', false], "the eviction answered: a call waiting on a function is no turn, so nothing cut (decision 708)")
    assert.deepEqual(await inFlight, { code: 0, out: ['"worked"'], err: [] }, "the call in flight hears its real end")
    assert.match(s.err(), /\nshem: evicted job\/arg:\{"n":"a"\} in [0-9.]+ s: no turn was under way, so the eviction cut nothing\n/, "said on serve's stderr")
    // (the version's eviction path is not reachable through serve)
    const outside = await fetch(`${url}/.shem/evict`, { method: "POST", body: JSON.stringify({ name: `counter/${key}` }) })
    assert.equal(outside.status, 404, "the eviction path is no route from outside")
    assert.deepEqual((await shem(["call", "counter", key, "next", "--url", url])).out, ["9"], "nothing evicted from outside")
  } finally {
    s.child.kill("SIGTERM")
    assert.equal(await s.ended, 0)
  }
})

await check("CLI-CF6 shem check runs a command on memory, sqlite and cloudflare-local, each fresh, and they agree (ticket 74)", async () => {
  // (check's fresh folders under a TMPDIR of the test's own, so what is left behind shows)
  const scratch = tempDir(join(tmpdir(), "shem-cf-check-"))
  const checked = (command, flags = []) => shem(["check", "--providers", "memory,sqlite,cloudflare-local", ...flags, "--", ...command], { env: { TMPDIR: scratch } })
  for (const round of [1, 2])
    assert.deepEqual(await checked(["call", "counter", '{"start":0}', "next"]), { code: 0, out: ["agree: memory, sqlite, cloudflare-local (exit 0)", "1"], err: [] },
      `round ${round}: a fresh counter on each provider, and in each check`)
  const submitted = await checked(["submit", "counter", '{"start":3}', "next"])
  assert.deepEqual([submitted.code, submitted.out[0], JSON.parse(submitted.out[1]).handle], [0, "agree: memory, sqlite, cloudflare-local (exit 0)", "handle:#1"],
    "receipts' handles normalized")
  assert.deepEqual(await checked(["call", "counter", '{"start":0}', "fail"]), { code: 0, out: ["agree: memory, sqlite, cloudflare-local (exit 1)", "stderr:", '{"error":"nope"}'], err: [] })
  assert.deepEqual(readdirSync(scratch), [], "nothing left behind")
  const kept = await checked(["create", "counter", "start:=1"], ["--keep"])
  assert.equal(kept.code, 0, kept.err.join("\n"))
  const where = kept.err.find((l) => l.startsWith("shem: kept cloudflare-local: "))?.slice("shem: kept cloudflare-local: ".length)
  assert.ok(where !== undefined && where.startsWith(scratch) && existsSync(where), "--keep: the Durable Objects' storage kept, and where said")
})

await check("CLI-CF7 cloudflare-local's Durable Objects are SQLite-backed, as a deploy's config declares them: its store is marked so; a store an earlier, key-value-backed cloudflare-local wrote is refused (exit 2, saying to move it aside), never opened or mixed", async () => {
  assert.equal(readFileSync(join(project, ".shem", "cloudflare", "backend"), "utf8"), "sqlite\n", "the store CLI-CF2 used, marked")
  // (an old store: files, and no marker)
  const old = tempDir(join(tmpdir(), "shem-cf-old-"))
  writeFileSync(join(old, "package.json"), JSON.stringify({ name: "old", shem: { app } }))
  mkdirSync(join(old, ".shem", "cloudflare", "miniflare-DurableObjectObject"), { recursive: true })
  writeFileSync(join(old, ".shem", "cloudflare", "miniflare-DurableObjectObject", "x.sqlite"), "")
  const refused = await shem(["call", "counter", '{"start":0}', "next", "--provider", "cloudflare-local"], { cwd: old })
  assert.deepEqual([refused.code, refused.out], [2, []])
  assert.deepEqual(refused.err, ["shem: .shem/cloudflare holds Durable Objects stored key-value-backed, by an earlier cloudflare-local, and cloudflare-local now runs them SQLite-backed, as a deploy does; to start fresh, move it aside (mv .shem/cloudflare .shem/cloudflare.kv), which leaves its actors behind"])
  assert.ok(!existsSync(join(old, ".shem", "cloudflare", "backend")), "not marked")
  const doctor = await shem(["doctor", "--provider", "cloudflare-local", "--json"], { cwd: old })
  assert.match(JSON.stringify(JSON.parse(doctor.out[0]).checks.find((c) => c.id === "provider")), /"status":"fail".*key-value-backed/, "shem doctor fails its provider check, saying why")
  // (moved aside: a fresh store)
  renameSync(join(old, ".shem", "cloudflare"), join(old, ".shem", "cloudflare.kv"))
  assert.deepEqual(await shem(["call", "counter", '{"start":0}', "next", "--provider", "cloudflare-local"], { cwd: old }), { code: 0, out: ["1"], err: [] })
})

await check("CLI-CF9 shem try on cloudflare-local: a function whose implementation crashes ends each call interrupted over the wire (decision 636), each a finding (exit 1), the report the same as memory's; memory's crash is its log line on stderr; shem check -- try agrees, and shem check -- call on an actor whose handler crashes", async () => {
  const NOT_BY_TRY = "interrupted, not by try (a crash or a provider stop; see the host's log)"
  const args = ["try", "fn/crash", "--count", "2", "--seed", "1", "--json", "--yes"]
  const onMemory = await shem([...args, "--provider", "memory"])
  const onCloudflare = await shem([...args, "--provider", "cloudflare-local"])
  assert.equal(onMemory.code, 1, `memory: findings exit 1 (${onMemory.err.join(" | ")})`)
  assert.deepEqual([onCloudflare.code, onCloudflare.out], [onMemory.code, onMemory.out], "the same exit and report on both")
  const report = JSON.parse(onMemory.out.join("\n"))
  assert.equal(report.findings.length, 2, "every call a finding")
  for (const f of report.findings) assert.deepEqual(f.end, { interrupted: NOT_BY_TRY })
  assert.equal(onMemory.err.filter((l) => l.includes("crash: a defect; its call ends interrupted: Error: crash on purpose")).length, 2, `memory's crashes, its log on stderr: ${onMemory.err.join(" | ")}`)
  // (shem check compares stdout exactly and stderr without notes and crash logs: memory's crash lines are no difference)
  const checked = await shem(["check", "--providers", "memory,cloudflare-local", "--", "try", "fn/crash", "--count", "2", "--seed", "1", "--json"])
  assert.equal(checked.code, 0, `check agrees: ${checked.out.join(" | ")}`)
  assert.match(checked.out[0], /^agree: memory, cloudflare-local \(exit 1\)$/)
  // (an actor's handler that throws: the same report, its actor and method first, so check agrees on it too)
  const actorArgs = ["call", "counter", '{"start":0}', "crash"]
  const actorOnMemory = await shem([...actorArgs, "--provider", "memory"])
  assert.ok(actorOnMemory.err.some((l) => /^shem: error: counter\/.* crash: a defect; its call ends interrupted: .*handler crash on purpose/.test(l)), `memory's actor crash, the one report: ${actorOnMemory.err.join(" | ")}`)
  const actorChecked = await shem(["check", "--providers", "memory,cloudflare-local", "--", ...actorArgs])
  assert.equal(actorChecked.code, 0, `check agrees on an actor's crash: ${actorChecked.out.join(" | ")}`)
  assert.match(actorChecked.out[0], /^agree: memory, cloudflare-local \(exit 1\)$/)
})

await check("CLI-CF10 a stopping turn's defects that are no crash of a call (its handler throws, it calls while stopping, what it ends with does not encode) are said alike on memory and cloudflare-local: shem check agrees, nothing filtered (decision 391)", async () => {
  // (try --timeout stops each call, so the invocation's stopping turn runs; the defect's path names the invocation as
  // <invocation>, not by the handle its caller's host made)
  const rows = [
    ["throws", /stopper\/arg:: a stopping handler crashed at \/throws\/<invocation>: stopping on purpose/],
    ["calls", /stopper\/arg:: Call while stopping at \/calls\/<invocation>/],
    ["misencodes", /stopper\/arg:: a stopping handler crashed at \/misencodes\/<invocation>: /]
  ]
  for (const [method, said] of rows) {
    const command = ["try", "stopper", "null", method, "--count", "1", "--timeout", "500ms", "--json"]
    const onMemory = await shem([...command, "--provider", "memory"])
    assert.ok(onMemory.err.some((l) => said.test(l)), `${method}: the defect said on memory's stderr: ${onMemory.err.join(" | ")}`)
    const checked = await shem(["check", "--providers", "memory,cloudflare-local", "--", ...command])
    assert.equal(checked.code, 0, `${method}: check agrees: ${[...checked.out, ...checked.err].join(" | ")}`)
    assert.match(checked.out[0], /^agree: memory, cloudflare-local \(exit 1\)$/, method)
  }
})

await check("CLI-CF8 the runtime's own diagnostics (workerd's NOSENTRY warning) go to its log, not the command's stderr, which is then memory's, as CLI-CF1 compares it; its other stderr lines reach the command's stderr as Shem's note lines, with and without --json", async () => {
  // (workerd's warning from the first full run that met it, split across chunks, with an empty line; an
  // implementation's console.error and a failure's line, which are the application's, and a last line without its newline)
  const warning = "workerd/io/actor-sqlite.c++:1045: warning: NOSENTRY SQLite alarm handler canceled with requestScheduledAlarm.; scheduledTime = 1797559033.924s"
  const through = (json, chunks, options = {}) => new Promise((done) => {
    let text = ""
    const logged = []
    const t = asNotes(json, { log: (l) => logged.push(l), ...options })
    t.on("data", (b) => { text += b }).on("end", () => done({ err: lines(text), logged }))
    for (const c of chunks.slice(0, -1)) t.write(c)
    t.end(chunks.at(-1))
  })
  const mixed = [warning.slice(0, 40), warning.slice(40) + "\n\n", "the run failed: boom\n", "a last line without its newline"]
  const args = ["call", "fn/greet", "name=Ada", "--provider", "cloudflare-local"]
  const text = await through(false, mixed)
  assert.deepEqual(text.err, ["shem: workerd: the run failed: boom", "shem: workerd: a last line without its newline"])
  assert.deepEqual(text.logged, [warning])
  assertOutput(outputs, args, { code: 0, out: ["\"Hello, Ada\""], err: text.err })
  const json = await through(true, mixed)
  assert.deepEqual(json.err.map((l) => JSON.parse(l)), [{ shem: "workerd: the run failed: boom", kind: "note" }, { shem: "workerd: a last line without its newline", kind: "note" }])
  assert.deepEqual(json.logged, [warning])
  assertOutput(outputs, [...args, "--json"], { code: 0, out: ["\"Hello, Ada\""], err: json.err })
  // (a command whose runtime wrote only the warning: its stderr is memory's, nothing, as CLI-CF1 requires)
  const alone = await through(false, [warning + "\n"])
  assert.deepEqual(alone, { err: [], logged: [warning] })
  // (the mutant: the runtime's diagnostic let through, as before ticket 165, reaches the stderr CLI-CF1 compares with
  // memory's, and is caught)
  const through_ = await through(false, [warning + "\n"], { diagnostic: () => false })
  assert.notDeepEqual(through_.err, [], "the mutant (diagnostics let through) is not caught")
  // (the launcher's log: in the application's home, beside its store)
  assert.equal(runtimeLog("/h"), join("/h", ".shem", "cloudflare-runtime.log"))
})

process.exit(failed ? 1 : 0)
