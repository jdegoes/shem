// `shem init` (ticket 59): the memory and sqlite templates written into temporary folders (outside this package, so
// nothing resolves from its node_modules), installed with shem from this repository (its `file:` dependency, as the
// template writes it), built, their own tests run, then called with no flags (package.json names the module and the
// provider), served (`shem serve`) and called over --url; the cloudflare and golem templates' files (their installs
// and runs are in shem-cloudflare's tests and shem-golem's test.sh); a folder not empty, --force, --dry-run, --json,
// the mistakes (exit 2), a write that fails (exit 1), stdin closed, and the help. Every process is spawned through
// test/children.ts, so none outlives the file.
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { runWithChildren, type Spawn } from "./children.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const tmp = tempDir(join(tmpdir(), "shem-init-test-"))
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
interface Ran { readonly code: number; readonly out: ReadonlyArray<string>; readonly err: ReadonlyArray<string> }
const FILES = ["package.json", ".npmrc", ".gitignore", "tsconfig.json", "README.md", "src/definitions.ts", "src/implementations.ts", "src/app.ts", "test/app.test.mjs"]

const main = async (spawn: Spawn) => {
  /** A command to its end, its stdin closed at once (init never reads it). */
  const run = (command: string, args: ReadonlyArray<string>, cwd = tmp) => new Promise<Ran>((done) => {
    const child = spawn(command, args, { cwd, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } })
    let out = "", err = ""
    child.stdout!.on("data", (b) => { out += b })
    child.stderr!.on("data", (b) => { err += b })
    child.stdin!.end()
    child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
  })
  const shem = (args: ReadonlyArray<string>, cwd = tmp) => run(process.execPath, [bin, ...args], cwd)
  const expect = (got: Ran, want: { code: number; out?: ReadonlyArray<string>; err?: RegExp }, what: string) => {
    assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
    if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
    if (want.err !== undefined) assert.match(got.err.join("\n"), want.err, `${what}: stderr`)
  }
  const npm = async (args: ReadonlyArray<string>, cwd: string) => {
    const r = await run("npm", [...args, "--no-audit", "--no-fund"], cwd)
    assert.equal(r.code, 0, `npm ${args.join(" ")} in ${cwd}: exit ${r.code}\n${r.out.join("\n")}\n${r.err.join("\n")}`)
    return r
  }
  /** The application's own shem (installed from this repository), in its folder. */
  const its = (app: string, args: ReadonlyArray<string>) => run(process.execPath, [join(app, "node_modules", "shem", "bin", "shem.mjs"), ...args], app)

  // ---------------------------------------------------------------- INIT1 memory and sqlite: written, installed, built, tested, called
  const memory = join(tmp, "hello-memory"), sqlite = join(tmp, "hello")
  const wrote = await shem(["init", "hello-memory", "--provider", "memory"])
  expect(wrote, { code: 0, err: /^$/ }, "init --provider memory")
  assert.deepEqual(wrote.out, [...FILES.map((f) => `hello-memory/${f}`), "next:", "  cd hello-memory && npm install && npm run build && npm test",
    "  shem call counter '{\"start\":0}' next", "  shem serve"], "the files written, then the next commands")
  // (sqlite, the default: no --provider)
  expect(await shem(["init", "hello"]), { code: 0, err: /^$/ }, "init (sqlite)")
  for (const [app, provider] of [[memory, "memory"], [sqlite, "sqlite"]] as const) {
    const pkg = JSON.parse(readFileSync(join(app, "package.json"), "utf8"))
    assert.deepEqual(pkg.shem, { app: "./dist/app.js", provider }, `${provider}: "shem": {"app", "provider"}`)
    assert.equal(pkg.type, "module")
    assert.deepEqual(Object.keys(pkg.scripts), ["build", "test"])
    assert.equal(pkg.dependencies.shem, `file:${root}`, `${provider}: shem is file: the package running init`)
    assert.equal(pkg.dependencies.effect, JSON.parse(readFileSync(join(root, "node_modules", "effect", "package.json"), "utf8")).version, "effect: the version shem uses")
    assert.equal(readFileSync(join(app, ".npmrc"), "utf8"), "install-links=true\n")
    assert.deepEqual(lines(readFileSync(join(app, ".gitignore"), "utf8")), ["node_modules", "dist", ".shem"])
    assert.match(readFileSync(join(app, "src", "app.ts"), "utf8"), /Cli\.app\(\[Counter, Greet\], implementations\)/, "the module without its provider")
  }
  await Promise.all([memory, sqlite].map((app) => npm(["install", "--prefer-offline"], app)))
  await Promise.all([memory, sqlite].map((app) => npm(["run", "build"], app)))
  for (const app of [memory, sqlite]) {
    const tested = await npm(["test"], app)
    assert.match(tested.out.join("\n"), /pass 3\n[^]*fail 0\n/, `${app}: its 3 tests pass`)
  }
  ok("INIT1 init --provider memory and init (sqlite) write the files and print them with the next commands; npm install, npm run build and npm test pass in each")

  // ---------------------------------------------------------------- INIT2 no flags: package.json names the module and the provider
  for (const app of [memory, sqlite]) {
    expect(await its(app, ["call", "counter", '{"start":0}', "next"]), { code: 0, out: ["1"] }, `${app}: call counter next`)
    expect(await its(app, ["call", "fn/greet", "name=Ada"]), { code: 0, out: ["\"Hello, Ada!\""] }, `${app}: call fn/greet`)
  }
  const made = await its(sqlite, ["create", "counter", "start:=5"])
  expect(made, { code: 0, err: /^$/ }, "sqlite: create")
  const key = (JSON.parse(made.out[0]!) as { key: string }).key
  expect(await its(sqlite, ["call", "counter", key, "add", "by:=2"]), { code: 0, out: ["7"] }, "sqlite: the created key, called by a later command")
  assert.ok(existsSync(join(sqlite, ".shem", "store.db")), "sqlite: the store in .shem/")
  expect(await its(memory, ["create", "counter", "start:=5"]), { code: 0, err: /^shem: note: this application is on ShemProvider\.memory, which keeps nothing past this process/ }, "memory: create's note")
  ok("INIT2 in each, call counter '{\"start\":0}' next prints 1 and call fn/greet name=Ada the greeting, with no flags; sqlite's create key is called by a later command; memory's create prints the memory note")

  // ---------------------------------------------------------------- INIT3 shem serve, called over --url
  const ports = join(tmp, "ports.json")
  const server = spawn(process.execPath, [join(sqlite, "node_modules", "shem", "bin", "shem.mjs"), "serve", "--port", "0", "--ports-file", ports],
    { cwd: sqlite, env: { PATH: process.env.PATH ?? "" } })
  let serverErr = ""
  server.stderr!.on("data", (b) => { serverErr += b })
  for (const until = Date.now() + 30_000; !existsSync(ports); await sleep(25))
    if (server.exitCode !== null || Date.now() > until) throw new Error(`serve did not start: ${serverErr}`)
  const url = (JSON.parse(readFileSync(ports, "utf8")) as { url: string }).url
  expect(await its(sqlite, ["call", "counter", key, "next", "--url", url]), { code: 0, out: ["8"] }, "the created key, over --url")
  expect(await its(sqlite, ["call", "fn/greet", "name=Bo", "--url", url]), { code: 0, out: ["\"Hello, Bo!\""] }, "fn/greet over --url")
  server.kill("SIGTERM")
  await new Promise((done) => server.exitCode !== null ? done(null) : server.once("exit", done))
  assert.equal(server.exitCode, 0, `serve stopped: exit 0 (${serverErr})`)
  ok("INIT3 the sqlite template's shem serve serves its store; call over --url reaches the key create made")

  // ---------------------------------------------------------------- INIT4 cloudflare and golem: their files
  expect(await shem(["init", "api", "--provider", "cloudflare"]), { code: 0 }, "init --provider cloudflare")
  const cf = JSON.parse(readFileSync(join(tmp, "api", "package.json"), "utf8"))
  const cfPkg = JSON.parse(readFileSync(join(root, "..", "shem-cloudflare", "package.json"), "utf8"))
  assert.deepEqual(cf.shem, { app: "./dist/app.js", provider: "cloudflare-local" })
  assert.equal(cf.dependencies["shem-cloudflare"], `file:${resolve(root, "..", "shem-cloudflare")}`)
  assert.deepEqual([cf.devDependencies.esbuild, cf.devDependencies.miniflare], [cfPkg.devDependencies.esbuild, cfPkg.devDependencies.miniflare], "esbuild and Miniflare: shem-cloudflare's")
  assert.ok(cf.devDependencies.wrangler, "wrangler")
  assert.ok(lines(readFileSync(join(tmp, "api", ".gitignore"), "utf8")).includes(".wrangler"))
  assert.doesNotMatch(readFileSync(join(tmp, "api", "src", "implementations.ts"), "utf8"), /from "node:/, "no Node-only import")
  const golem = await shem(["init", "agents", "--provider", "golem", "--json"])
  expect(golem, { code: 0 }, "init --provider golem")
  assert.deepEqual((JSON.parse(golem.out[0]!) as { next: Array<string> }).next.at(-1), "shem deploy golem")
  const g = JSON.parse(readFileSync(join(tmp, "agents", "package.json"), "utf8"))
  const gPkg = JSON.parse(readFileSync(join(root, "..", "shem-golem", "package.json"), "utf8"))
  assert.deepEqual(g.shem, { app: "./dist/app.js", provider: "golem-local" })
  assert.equal(g.dependencies["@golemcloud/effect-golem"], gPkg.dependencies["@golemcloud/effect-golem"], "the Golem Effect SDK at shem-golem's version")
  assert.equal(g.dependencies["shem-golem"], `file:${resolve(root, "..", "shem-golem")}`)
  ok("INIT4 the cloudflare template adds shem-cloudflare, esbuild, Miniflare and Wrangler and runs on cloudflare-local; the golem template adds the Golem Effect SDK at shem-golem's version and shem-golem, and runs on golem-local")

  // ---------------------------------------------------------------- INIT5 a folder not empty; --force
  const busy = join(tmp, "busy")
  mkdirSync(join(busy, "src"), { recursive: true })
  writeFileSync(join(busy, "package.json"), "{}\n")
  writeFileSync(join(busy, "notes.txt"), "mine\n")
  expect(await shem(["init", "busy"]), { code: 2, out: [], err: /^shem: busy is not empty \(notes\.txt, package\.json, src\/\); --force writes over the template's files and leaves the others$/ }, "a folder not empty")
  assert.deepEqual(readdirSync(busy).sort(), ["notes.txt", "package.json", "src"], "nothing written")
  const forced = await shem(["init", "busy", "--force"])
  expect(forced, { code: 0, err: /^$/ }, "--force")
  assert.equal(forced.out[0], "busy/package.json   (replaces the file there)", "--force says which it replaces")
  assert.equal(readFileSync(join(busy, "notes.txt"), "utf8"), "mine\n", "the others left")
  assert.equal(JSON.parse(readFileSync(join(busy, "package.json"), "utf8")).name, "busy", "package.json written over")
  ok("INIT5 a folder not empty exits 2 listing what is in it, writing nothing; --force writes the template's files over those of the same name and leaves the others")

  // ---------------------------------------------------------------- INIT6 --dry-run, --json
  const dry = await shem(["init", "dry", "--dry-run"])
  expect(dry, { code: 0, err: /^$/ }, "--dry-run")
  assert.ok(!existsSync(join(tmp, "dry")), "--dry-run writes nothing, not even the folder")
  assert.deepEqual(dry.out.slice(0, FILES.length), FILES.map((f) => `dry/${f}`), "the files a real run writes")
  const real = await shem(["init", "dry"])
  assert.deepEqual(dry.out, real.out, "the same listing as the real run")
  const asJson = await shem(["init", "j", "--json", "--provider", "memory", "--name", "@me/j"])
  expect(asJson, { code: 0, err: /^$/ }, "--json")
  assert.equal(asJson.out.length, 1, "one line")
  assert.deepEqual(JSON.parse(asJson.out[0]!), { dir: join(tmp, "j"), provider: "memory", files: FILES,
    next: ["cd j && npm install && npm run build && npm test", "shem call counter '{\"start\":0}' next", "shem serve"] })
  assert.equal(JSON.parse(readFileSync(join(tmp, "j", "package.json"), "utf8")).name, "@me/j", "--name")
  const dryJson = JSON.parse((await shem(["init", "k", "--json", "--dry-run"])).out[0]!)
  assert.deepEqual([dryJson.written, dryJson.provider, existsSync(join(tmp, "k"))], [false, "sqlite", false], "--dry-run --json: written false")
  expect(await shem(["init", "--dry-run"], join(tmp, "j")), { code: 2, err: /^shem: \. is not empty/ }, "the working folder, not empty")
  const empty = join(tmp, "Empty Folder!")
  mkdirSync(empty)
  const here = await shem(["init", "--json"], empty)
  expect(here, { code: 0 }, "the working folder, empty")
  assert.deepEqual(JSON.parse(here.out[0]!).next[0], "npm install && npm run build && npm test", "no cd for the working folder")
  assert.equal(JSON.parse(readFileSync(join(empty, "package.json"), "utf8")).name, "empty-folder", "the folder's name made a valid npm name")
  ok("INIT6 --dry-run writes nothing and lists the files a real run writes; --json prints one object {dir, provider, files, next} (written false with --dry-run); the working folder is the default")

  // ---------------------------------------------------------------- INIT7 mistakes (exit 2), a write that fails (exit 1)
  writeFileSync(join(tmp, "a-file"), "")
  for (const [args, err] of [
    [["init", "x", "--provider", "cloudflare-local"], /^shem: --provider "cloudflare-local": init writes an application for memory, sqlite, cloudflare or golem; did you mean cloudflare\?$/],
    [["init", "x", "--provider", "sqlte"], /did you mean sqlite\?$/],
    [["init", "a-file"], /^shem: a-file is not a folder/],
    [["init", "x", "--name", "Bad Name"], /^shem: --name "Bad Name" is not a name npm takes/],
    [["init", "x", "--name", "_x"], /is not a name npm takes/],
    [["init", "x", "--url", "http://localhost:1"], /^shem: init writes a new application and reaches none: --url is not for init$/],
    [["init", "x", "--app", "a.js", "-H", "a: b"], /--app, -H are not for init$/],
    [["init", "___"], /^shem: ___'s name makes no package name npm takes: give --name <package>$/]
  ] as const) expect(await shem([...args]), { code: 2, out: [], err }, args.join(" "))
  assert.ok(!existsSync(join(tmp, "x")), "nothing written by a mistake")
  const locked = join(tmp, "locked")
  mkdirSync(join(locked, "src"), { recursive: true })
  chmodSync(join(locked, "src"), 0o555)
  const failed = await shem(["init", "locked", "--force"])
  chmodSync(join(locked, "src"), 0o755)
  expect(failed, { code: 1, out: [], err: /^shem: cannot write locked\/src\/definitions\.ts: [^\n]+\nshem: written before it, to remove: locked\/package\.json, locked\/\.npmrc, locked\/\.gitignore, locked\/tsconfig\.json, locked\/README\.md$/ }, "a write that fails")
  ok("INIT7 an unknown provider, a dir that is a file, an invalid --name, --url, --app or -H exit 2 writing nothing; a write that fails exits 1 listing the files written")

  // ---------------------------------------------------------------- INIT8 help
  const help = await shem(["init", "--help"])
  expect(help, { code: 0 }, "init --help")
  for (const want of ["shem init [flags] [<dir>]", "--provider names where it is meant to run: memory, sqlite (the default), cloudflare or golem", "--name package",
    "--force", "--dry-run", "--json", "shem init hello"]) assert.ok(help.out.join("\n").includes(want), `init --help: ${want}`)
  assert.match((await shem(["--help"])).out.join("\n"), /\n {2}init +write a small working application/, "shem --help lists init")
  ok("INIT8 shem init --help prints its usage, flags and examples; shem --help lists init")
}

runWithChildren(main)
