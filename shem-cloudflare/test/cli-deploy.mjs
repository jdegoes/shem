// `shem deploy cloudflare` (ticket 75): a module without its provider (test/cli-app.ts) made a Worker by this
// package's deployer (src/deploy.mjs: the entry generated as cloudflare-local's, bundled as cloudflare-local bundles
// it, a wrangler.jsonc written once and then only checked, the bundle started on Miniflare before any upload), and
// `wrangler deploy` run. Wrangler is test/wrangler-stub.mjs on the PATH, so nothing reaches Cloudflare: its upload is
// the one step stood in for; the files it would upload are run here on Miniflare, with the config's own settings, and
// answer `shem call --url` as the application does on memory. The `shem` command is the installed copy of the core's
// (node_modules/shem/bin/shem.mjs), in processes of its own, in a project folder whose node_modules has this package.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseJsonc } from "../src/deploy.mjs"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const bin = join(root, "node_modules", "shem", "bin", "shem.mjs")
const app = join(root, "test", "cli-app.ts")
// (the stub as `wrangler`, alone in a folder of the PATH; node by its absolute path, so a PATH without the stub has no
// Wrangler at all)
const stubDir = tempDir(join(tmpdir(), "shem-cf-wrangler-"))
writeFileSync(join(stubDir, "wrangler"), `#!${process.execPath}\nimport ${JSON.stringify(join(root, "test", "wrangler-stub.mjs"))}\n`)
chmodSync(join(stubDir, "wrangler"), 0o755)
const noWrangler = tempDir(join(tmpdir(), "shem-cf-nowrangler-"))
/** A project: package.json (its name, the module), and this package in its node_modules. */
const projectOf = (pkg = { name: "@me/Counter_App", shem: { app } }) => {
  const dir = tempDir(join(tmpdir(), "shem-cf-deploy-"))
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg))
  mkdirSync(join(dir, "node_modules"))
  symlinkSync(root, join(dir, "node_modules", "shem-cloudflare"))
  return dir
}
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const shem = (args, options = {}) => new Promise((done) => {
  const log = options.log ?? join(tempDir(join(tmpdir(), "shem-cf-log-")), "calls.ndjson")
  const child = spawn(process.execPath, [bin, ...args], { cwd: options.cwd, env: {
    PATH: options.wrangler === false ? noWrangler : stubDir, WRANGLER_STUB_LOG: log, ...(options.stub ? { WRANGLER_STUB: options.stub } : {}), ...options.env } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end("")
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err),
    calls: existsSync(log) ? lines(readFileSync(log, "utf8")).map((l) => JSON.parse(l)) : [] }))
})
/** The files under `dir`, relative, `.shem/` and node_modules aside. */
const filesOf = (dir, at = "") => readdirSync(join(dir, at), { withFileTypes: true }).filter((e) => at !== "" || (e.name !== ".shem" && e.name !== "node_modules"))
  .flatMap((e) => e.isDirectory() ? filesOf(dir, join(at, e.name)) : [join(at, e.name)]).sort()
/** A usage mistake (or another refusal): its exit code, nothing on stdout, and the cause on stderr's last line. */
const refused = (got, code, err, what) => {
  assert.equal(got.code, code, `${what}: exit ${got.code}, stderr ${JSON.stringify(got.err)}`)
  assert.deepEqual(got.out, [], `${what}: nothing on stdout`)
  assert.match(got.err.at(-1) ?? "", err, `${what}: stderr ${JSON.stringify(got.err)}`)
  assert.equal(got.err.filter((l) => l.startsWith("shem: ") && !/^shem: (building|running|wrote|note|warning)/.test(l)).length, 1, `${what}: one shem: line naming the cause: ${JSON.stringify(got.err)}`)
}

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}

/** The calls test/cli-local.mjs makes, each target of the test app once. */
const CALLS = [["call", "counter", '{"start":1}', "add", "by:=2"], ["call", "fn/greet", "name=Ada"], ["call", "ticker", "null", "count", "to:=2"],
  ["call", "fn/countdown", "from:=2"], ["call", "counter", '{"start":0}', "fail"], ["call", "fn/boom"], ["call", "job", '{"n":"a"}', "run", "millis:=10"],
  ["call", "fn/slow", "millis:=5"]]

const dry = projectOf()
await check("CD1 given a provider-less app and no wrangler.jsonc, deploy cloudflare --dry-run writes the entry, bundle and config to the outdir, runs wrangler deploy --dry-run --outdir, prints the outdir, writes nothing else in the project, and exits 0 (criterion 1)", async () => {
  const r = await shem(["deploy", "cloudflare", "--dry-run"], { cwd: dry })
  const outdir = join(dry, ".shem", "deploy", "cloudflare", "dry-run")
  assert.equal(r.code, 0, r.err.join("\n"))
  assert.deepEqual(r.out, [outdir], "stdout: the outdir alone")
  for (const f of ["entry.mjs", "worker.mjs", "wrangler.jsonc"]) assert.ok(existsSync(join(outdir, f)), `${f} in the outdir`)
  assert.deepEqual(filesOf(dry), ["package.json"], "nothing else in the project")
  assert.deepEqual(r.calls.map((c) => [c.args, c.cwd]), [[["deploy", "--config", join(outdir, "wrangler.jsonc"), "--dry-run", "--outdir", join(outdir, "wrangler")], outdir]], "wrangler deploy --dry-run, nothing else asked of it")
  assert.ok(existsSync(join(outdir, "wrangler", "worker.js")), "Wrangler's own build in <outdir>/wrangler")
  assert.match(readFileSync(join(outdir, "entry.mjs"), "utf8"), /import \{ hostApp \} from .*app-host\.ts"\nconst \{ ShemActor, worker \} = hostApp\(application\)\nexport \{ ShemActor \}\nexport default worker\n$/)
  assert.ok(r.err.includes("shem: warning: the Worker serves the application's routes to anyone with its URL (the generated entry verifies no request)"))
  // (--outdir, and --json)
  const json = await shem(["deploy", "cloudflare", "--dry-run", "--outdir", "out", "--json"], { cwd: dry })
  assert.equal(json.code, 0, json.err.join("\n"))
  assert.deepEqual(JSON.parse(json.out[0]), { provider: "cloudflare", dryRun: true, outdir: join(dry, "out"), config: join(dry, "out", "wrangler.jsonc"), writes: [join(dry, "wrangler.jsonc")] })
  assert.deepEqual(filesOf(dry).filter((f) => !f.startsWith("out")), ["package.json"])
  rmSync(join(dry, "out"), { recursive: true, force: true })
})

await check("CD2 the generated config has the name, main, compatibility date and flags, the binding SHEM to ShemActor and the class declared in exports, SQLite-backed; the bundle runs on Miniflare with that config and answers shem call --url for every target as memory does (criterion 2)", async () => {
  const outdir = join(dry, ".shem", "deploy", "cloudflare", "dry-run")
  const config = parseJsonc(readFileSync(join(outdir, "wrangler.jsonc"), "utf8"))
  assert.deepEqual(config, {
    name: "counter-app", main: "worker.mjs", compatibility_date: "2026-08-01", compatibility_flags: ["nodejs_compat", "enable_request_signal"],
    durable_objects: { bindings: [{ name: "SHEM", class_name: "ShemActor" }] }, exports: { ShemActor: { type: "durable-object", storage: "sqlite" } }
  })
  // (Miniflare as Wrangler would set it up from the config: its main, date, flags, and SQLite-backed objects)
  const mf = new Miniflare({ modules: true, scriptPath: join(outdir, config.main), compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
    modulesRoot: outdir, durableObjects: { SHEM: { className: "ShemActor", useSQLite: config.exports.ShemActor.storage === "sqlite" } }, cf: false, host: "127.0.0.1", port: 0 })
  try {
    const url = (await mf.ready).toString().replace(/\/$/, "")
    for (const args of CALLS) {
      const onWorker = await shem([...args, "--url", url], { cwd: dry })
      const onMemory = await shem([...args, "--provider", "memory"], { cwd: dry })
      assert.deepEqual([onWorker.code, onWorker.out], [onMemory.code, onMemory.out], `${args.join(" ")}: as on memory`)
    }
  } finally { await mf.dispose() }
})

await check("CD3 an existing wrangler.jsonc with the binding is left byte for byte unchanged by a deploy (its main the generated bundle: built and deployed; another main: deployed as it is, with a note); its class declared in exports or migrations alike; one without the binding, or the class, exits 2 naming it (criterion 3)", async () => {
  const p = projectOf()
  const text = `// mine\n{\n  "name": "my-worker", // kept\n  "main": ".shem/deploy/cloudflare/worker.mjs",\n  "compatibility_date": "2026-08-01",\n  "compatibility_flags": ["nodejs_compat", "enable_request_signal"],\n  "durable_objects": { "bindings": [{ "name": "SHEM", "class_name": "ShemActor" }] },\n  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["ShemActor"] }],\n  "vars": { "MODE": "prod" },\n}\n`
  writeFileSync(join(p, "wrangler.jsonc"), text)
  const r = await shem(["deploy", "cloudflare", "--yes"], { cwd: p })
  assert.equal(r.code, 0, r.err.join("\n"))
  assert.deepEqual(r.out, ["https://my-worker.ada.workers.dev"], "the config's name")
  assert.equal(readFileSync(join(p, "wrangler.jsonc"), "utf8"), text, "byte for byte")
  assert.ok(existsSync(join(p, ".shem", "deploy", "cloudflare", "worker.mjs")), "the bundle its main names, built")
  assert.deepEqual(r.calls.map((c) => c.args), [["whoami", "--json"], ["deploy", "--config", join(p, "wrangler.jsonc")]])
  // (the class declared in exports instead of migrations: accepted alike)
  const declarative = text.replace('"migrations": [{ "tag": "v1", "new_sqlite_classes": ["ShemActor"] }]', '"exports": { "ShemActor": { "type": "durable-object", "storage": "sqlite" } }')
  writeFileSync(join(p, "wrangler.jsonc"), declarative)
  const viaExports = await shem(["deploy", "cloudflare", "--yes"], { cwd: p })
  assert.equal(viaExports.code, 0, viaExports.err.join("\n"))
  assert.equal(readFileSync(join(p, "wrangler.jsonc"), "utf8"), declarative, "byte for byte, in exports form too")
  // (its main another file: the user's entry, deployed as it is)
  const own = text.replace(".shem/deploy/cloudflare/worker.mjs", "src/index.ts")
  writeFileSync(join(p, "wrangler.jsonc"), own)
  const mine = await shem(["deploy", "cloudflare", "--yes"], { cwd: p })
  assert.equal(mine.code, 0, mine.err.join("\n"))
  assert.equal(readFileSync(join(p, "wrangler.jsonc"), "utf8"), own)
  assert.ok(mine.err.includes(`shem: note: ${join(p, "wrangler.jsonc")}'s main is not the generated bundle, so it is taken as your own entry and deployed as it is`))
  assert.ok(!mine.err.some((l) => l.startsWith("shem: building") || l.startsWith("shem: warning")), "nothing built, no warning")
  // (without the binding)
  writeFileSync(join(p, "wrangler.jsonc"), JSON.stringify({ name: "x", main: "src/index.ts", durable_objects: { bindings: [{ name: "OTHER", class_name: "ShemActor" }] } }))
  refused(await shem(["deploy", "cloudflare", "--yes"], { cwd: p }), 2, /^shem: wrangler\.jsonc does not bind SHEM to the Durable Object class ShemActor: add \{"name": "SHEM", "class_name": "ShemActor"\}/, "no binding")
  refused(await shem(["deploy", "cloudflare", "--dry-run"], { cwd: p }), 2, /^shem: wrangler\.jsonc does not bind SHEM/, "no binding, --dry-run")
  writeFileSync(join(p, "wrangler.jsonc"), JSON.stringify({ name: "x", main: "src/index.ts", durable_objects: { bindings: [{ name: "SHEM", class_name: "ShemActor" }] } }))
  refused(await shem(["deploy", "cloudflare", "--yes"], { cwd: p }), 2, /^shem: wrangler\.jsonc does not declare the Durable Object class ShemActor: add "exports"/, "the class declared in neither form")
})

await check("CD4 a first deploy writes wrangler.jsonc; adding an actor type to the app and deploying again changes neither its exports nor any byte of the config (criterion 4)", async () => {
  const p = projectOf({ name: "grow", shem: { app: "./app.mjs" } })
  writeFileSync(join(p, "app.mjs"), `export { default } from ${JSON.stringify(app)}\n`)
  const first = await shem(["deploy", "cloudflare", "--yes"], { cwd: p })
  assert.equal(first.code, 0, first.err.join("\n"))
  assert.ok(first.err.includes(`shem: wrote ${join(p, "wrangler.jsonc")}`))
  const config = readFileSync(join(p, "wrangler.jsonc"), "utf8")
  assert.equal(parseJsonc(config).main, ".shem/deploy/cloudflare/worker.mjs")
  const bundle = readFileSync(join(p, ".shem", "deploy", "cloudflare", "worker.mjs"), "utf8")
  writeFileSync(join(p, "app.mjs"), `export { more as default } from ${JSON.stringify(app)}\n`)
  const again = await shem(["deploy", "cloudflare", "--yes"], { cwd: p })
  assert.equal(again.code, 0, again.err.join("\n"))
  assert.equal(readFileSync(join(p, "wrangler.jsonc"), "utf8"), config, "the config, byte for byte")
  assert.deepEqual(parseJsonc(config).exports, { ShemActor: { type: "durable-object", storage: "sqlite" } }, "the one class, no export per actor type")
  assert.notEqual(readFileSync(join(p, ".shem", "deploy", "cloudflare", "worker.mjs"), "utf8"), bundle, "a new bundle")
  // (the new bundle hosts the new actor type, in the one class the config creates)
  const generated = join(p, ".shem", "deploy", "cloudflare")
  const mf = new Miniflare({ modules: true, scriptPath: join(generated, "worker.mjs"), modulesRoot: generated, compatibilityDate: "2026-08-01",
    compatibilityFlags: ["nodejs_compat", "enable_request_signal"], durableObjects: { SHEM: { className: "ShemActor", useSQLite: true } }, cf: false, host: "127.0.0.1", port: 0 })
  try {
    const url = (await mf.ready).toString().replace(/\/$/, "")
    assert.deepEqual(await shem(["call", "tally", "null", "bump", "--url", url], { cwd: p }).then((r) => [r.code, r.out]), [0, ["1"]], "the new actor type answers")
  } finally { await mf.dispose() }
})

await check("CD5 refusals, each exit 2 with one shem: line naming the cause: a module with its provider, one importing a Node-only module, no module, no name, Wrangler missing (with how to install it), --temporary on a Wrangler without it (criteria 5 and 8)", async () => {
  const p = projectOf()
  refused(await shem(["deploy", "cloudflare", "--yes", "--app", join(root, "test", "cli-app-own.ts")], { cwd: p }), 2,
    /^shem: this module's Layer includes its provider; leave it out, Cli\.app\(definitions, implementations\), so the Worker supplies its own$/, "with its provider")
  refused(await shem(["deploy", "cloudflare", "--yes", "--app", join(root, "test", "cli-app-node.ts")], { cwd: p }), 2,
    /^shem: the module cannot be bundled as a Worker: .*cli-app-node\.ts:\d+ imports node:child_process, which a Worker does not have$/, "a Node-only import")
  const noModule = projectOf({ name: "nomod" })
  refused(await shem(["deploy", "cloudflare", "--yes"], { cwd: noModule }), 2, /^shem: deploy cloudflare generates the Worker from the application's module: give --app <module>/, "no module")
  const nameless = projectOf({ shem: { app } })
  refused(await shem(["deploy", "cloudflare", "--dry-run"], { cwd: nameless }), 2, /^shem: the Worker needs a name: give --name <name>, or a "name" in package\.json$/, "no name")
  refused(await shem(["deploy", "cloudflare", "--dry-run", "--name", "Not_Valid"], { cwd: nameless }), 2, /^shem: "Not_Valid" is not a Worker's name/, "a name a Worker cannot have")
  const missing = await shem(["deploy", "cloudflare", "--yes"], { cwd: p, wrangler: false })
  refused(missing, 2, /^shem: Wrangler is not installed: deploy cloudflare runs wrangler deploy; install it in the project \(npm install -D wrangler\) or globally \(npm install -g wrangler\)$/, "no Wrangler")
  refused(await shem(["deploy", "cloudflare", "--yes", "--temporary"], { cwd: p, stub: "old" }), 2, /^shem: --temporary needs Wrangler 4\.102\.0 or later, and this one is 4\.90\.0/, "an old Wrangler")
  assert.ok(!existsSync(join(p, "wrangler.jsonc")), "no config written by any of them")
})

await check("CD6 a functions Layer that fails as the Worker starts exits 3 with the Layer's error, before any upload (Miniflare); Cloudflare refusing the Worker's startup at upload exits 3 too (criterion 9)", async () => {
  const p = projectOf({ name: "broken", shem: { app: "./app.mjs" } })
  writeFileSync(join(p, "app.mjs"), `export { default } from ${JSON.stringify(join(root, "test", "cli-app-broken.ts"))}\n`)
  const r = await shem(["deploy", "cloudflare", "--yes"], { cwd: p })
  refused(r, 3, /^shem: the Worker did not start: .*Broken75: no credentials/, "on Miniflare")
  assert.ok(!r.calls.some((c) => c.args[0] === "deploy"), "wrangler deploy not run")
  const dryRun = await shem(["deploy", "cloudflare", "--dry-run"], { cwd: p })
  refused(dryRun, 3, /^shem: the Worker did not start: .*Broken75: no credentials/, "the dry run too")
  const atUpload = await shem(["deploy", "cloudflare", "--yes"], { cwd: projectOf(), stub: "startup" })
  refused(atUpload, 3, /^shem: the Worker did not start on Cloudflare: /, "refused at upload")
})

await check("CD7 Wrangler not signed in exits 4 before building, its credentials refused at upload exit 4; Cloudflare not reached exits 3; any other refusal exits 1, Wrangler's reason on stderr (criterion 10)", async () => {
  const p = projectOf()
  const out = await shem(["deploy", "cloudflare", "--yes"], { cwd: p, stub: "signed-out" })
  refused(out, 4, /^shem: Wrangler is not signed in: run wrangler login, or set CLOUDFLARE_API_TOKEN \(or deploy to a temporary account with --temporary\)$/, "signed out")
  assert.ok(!existsSync(join(p, ".shem")) && !existsSync(join(p, "wrangler.jsonc")), "nothing built or written")
  refused(await shem(["deploy", "cloudflare", "--yes"], { cwd: p, stub: "refused" }), 4, /^shem: Wrangler is not signed in, or its credentials were refused .*: /, "refused at upload")
  refused(await shem(["deploy", "cloudflare", "--yes"], { cwd: projectOf(), stub: "offline" }), 3, /^shem: Cloudflare could not be reached: fetch failed$/, "offline")
  const other = await shem(["deploy", "cloudflare", "--yes"], { cwd: projectOf(), stub: "other" })
  refused(other, 1, /^shem: wrangler deploy failed: Your Worker exceeded the size limit of 3 MiB\. \[code: 10027\]$/, "another refusal")
  assert.ok(other.err.some((l) => l.includes("✘ [ERROR] Your Worker exceeded")), "Wrangler's own output passed through on stderr")
  // (--temporary needs no sign-in: Wrangler is not asked who it is)
  const temporary = await shem(["deploy", "cloudflare", "--yes", "--temporary"], { cwd: projectOf(), stub: "signed-out" })
  assert.equal(temporary.code, 0, temporary.err.join("\n"))
  assert.ok(!temporary.calls.some((c) => c.args[0] === "whoami"))
})

await check("CD8 a deploy prints only the URL on stdout; --json one object (provider, name, url, version, temporary; claimUrl and expires with --temporary); --name is passed to Wrangler; --target records the URL (criterion 11)", async () => {
  const p = projectOf()
  const plain = await shem(["deploy", "cloudflare", "--yes"], { cwd: p })
  assert.equal(plain.code, 0, plain.err.join("\n"))
  assert.deepEqual(plain.out, ["https://counter-app.ada.workers.dev"])
  assert.ok(plain.err.includes("Current Version ID: 5c1e7a2b-0000-4000-8000-0000000000aa"), "Wrangler's output on stderr")
  const json = await shem(["deploy", "cloudflare", "--yes", "--json", "--name", "other-name"], { cwd: p })
  assert.equal(json.code, 0, json.err.join("\n"))
  assert.equal(json.out.length, 1)
  assert.deepEqual(JSON.parse(json.out[0]), { provider: "cloudflare", name: "other-name", url: "https://other-name.ada.workers.dev", version: "5c1e7a2b-0000-4000-8000-0000000000aa", temporary: false })
  assert.deepEqual(json.calls.at(-1).args, ["deploy", "--config", join(p, "wrangler.jsonc"), "--name", "other-name"])
  const temporary = await shem(["deploy", "cloudflare", "--yes", "--json", "--temporary"], { cwd: p })
  const t = JSON.parse(temporary.out[0])
  assert.deepEqual({ ...t, expires: typeof t.expires }, { provider: "cloudflare", name: "counter-app", url: "https://counter-app.brave-otter.workers.dev",
    version: "5c1e7a2b-0000-4000-8000-0000000000aa", temporary: true, claimUrl: "https://dash.cloudflare.com/claim/abc123", expires: "string" })
  const left = Date.parse(t.expires) - Date.now()
  assert.ok(left > 58 * 60_000 && left <= 59 * 60_000, "expires: Wrangler's 'Claim within: 59 minutes' from now")
  assert.deepEqual(temporary.calls.at(-1).args, ["deploy", "--config", join(p, "wrangler.jsonc"), "--temporary"])
  const recorded = await shem(["deploy", "cloudflare", "--yes", "--target", "prod"], { cwd: p })
  assert.equal(recorded.code, 0, recorded.err.join("\n"))
  assert.deepEqual(JSON.parse(readFileSync(join(p, "shem.json"), "utf8")), { targets: { prod: { url: "https://counter-app.ada.workers.dev", provider: "cloudflare" } } })
})

await check("CD9 --entry deploys an entry the user wrote (the module not read), bundled and started as a generated one; with an entry of the user's there is no open-routes warning", async () => {
  const p = projectOf({ name: "own-entry" })
  writeFileSync(join(p, "worker.mjs"), [
    `import application from ${JSON.stringify(app)}`,
    `import { hostApp } from ${JSON.stringify(join(root, "src", "app-host.ts"))}`,
    "const hosted = hostApp(application)",
    "export const ShemActor = hosted.ShemActor",
    "export default { fetch: (request, env, ctx) => new URL(request.url).pathname === '/hello' ? new Response('mine') : hosted.worker.fetch(request, env, ctx) }", ""].join("\n"))
  const r = await shem(["deploy", "cloudflare", "--dry-run", "--entry", "worker.mjs"], { cwd: p })
  assert.equal(r.code, 0, r.err.join("\n"))
  assert.ok(!r.err.some((l) => l.startsWith("shem: warning")))
  const outdir = r.out[0]
  assert.ok(!existsSync(join(outdir, "entry.mjs")) && existsSync(join(outdir, "worker.mjs")), "no generated entry; the bundle")
  const mf = new Miniflare({ modules: true, scriptPath: join(outdir, "worker.mjs"), modulesRoot: outdir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
    durableObjects: { SHEM: { className: "ShemActor", useSQLite: true } }, cf: false })
  try {
    assert.equal(await (await mf.dispatchFetch("https://w/hello")).text(), "mine")
    assert.equal(await (await mf.dispatchFetch("https://w/fn/greet", { method: "POST", body: JSON.stringify({ name: "E" }) })).text(), '"Hello, E!"')
  } finally { await mf.dispose() }
  refused(await shem(["deploy", "cloudflare", "--dry-run", "--entry", "nope.mjs"], { cwd: p }), 2, /^shem: --entry .*nope\.mjs: no such file$/, "a missing entry")
})

process.exit(failed ? 1 : 0)
