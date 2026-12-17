// `shem deployments cloudflare` and `shem rollback cloudflare` (ticket 77): this package's deployer (src/deploy.mjs,
// `deployments` and `rollback`) running Wrangler, which is test/wrangler-stub.mjs on the PATH (a script recording its
// arguments, answering as Wrangler 4.175.0 does, its deployments kept in a file of the test's), so nothing reaches
// Cloudflare. The `shem` command is the installed copy of the core's (node_modules/shem/bin/shem.mjs), in processes of
// its own, in a project folder whose node_modules has this package. The command's own part (refusals, `<to>`, the
// question) is the core's test/cli-rollback.ts.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { deploymentsOf } from "../src/deploy.mjs"
import { tempDir } from "./temp.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const bin = join(root, "node_modules", "shem", "bin", "shem.mjs")
const stubDir = tempDir(join(tmpdir(), "shem-cf-wrangler-"))
writeFileSync(join(stubDir, "wrangler"), `#!${process.execPath}\nimport ${JSON.stringify(join(root, "test", "wrangler-stub.mjs"))}\n`)
chmodSync(join(stubDir, "wrangler"), 0o755)
const noWrangler = tempDir(join(tmpdir(), "shem-cf-nowrangler-"))
/** A project: package.json, this package in its node_modules, and a file for the stub's deployments. */
const projectOf = (pkg = { name: "counter-app" }) => {
  const dir = tempDir(join(tmpdir(), "shem-cf-rollback-"))
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg))
  mkdirSync(join(dir, "node_modules"))
  symlinkSync(root, join(dir, "node_modules", "shem-cloudflare"))
  return dir
}
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const shem = (args, options = {}) => new Promise((done) => {
  const log = join(options.cwd, "calls.ndjson")
  const child = spawn(process.execPath, [bin, ...args], { cwd: options.cwd, env: {
    PATH: options.wrangler === false ? noWrangler : stubDir, WRANGLER_STUB_LOG: log, WRANGLER_STUB_DEPLOYMENTS: join(options.cwd, "deployments.json"),
    ...(options.stub ? { WRANGLER_STUB: options.stub } : {}) } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end("")
  child.on("close", (code) => {
    const calls = existsSync(log) ? lines(readFileSync(log, "utf8")).map((l) => JSON.parse(l).args) : []
    writeFileSync(log, "")
    done({ code: code ?? -1, out: lines(out), err: lines(err), calls })
  })
})
/** A refusal: its exit code, nothing on stdout, and the cause on stderr's last line, the one shem: line but steps. */
const refused = (got, code, err, what) => {
  assert.equal(got.code, code, `${what}: exit ${got.code}, stderr ${JSON.stringify(got.err)}`)
  assert.deepEqual(got.out, [], `${what}: nothing on stdout`)
  assert.match(got.err.at(-1) ?? "", err, `${what}: stderr ${JSON.stringify(got.err)}`)
  assert.equal(got.err.filter((l) => l.startsWith("shem: ") && !l.startsWith("shem: running")).length, 1, `${what}: one shem: line naming the cause: ${JSON.stringify(got.err)}`)
}

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}

const A = "5c1e2a90-0000-4000-8000-000000000003", B = "7a9f0c3d-0000-4000-8000-000000000002", C = "0b7d44e1-0000-4000-8000-000000000001"

await check("CR1 deployments cloudflare --json runs wrangler deployments list --json (the Worker named: package.json's, else --name, the config passed when there is one) and maps its output to the documented shape, newest first, the newest current; without --json one line each (criterion 6)", async () => {
  const p = projectOf()
  const json = await shem(["deployments", "cloudflare", "--json"], { cwd: p })
  assert.equal(json.code, 0, json.err.join("\n"))
  assert.deepEqual(json.calls, [["deployments", "list", "--json", "--name", "counter-app"]])
  assert.deepEqual(JSON.parse(json.out.join("\n")), [
    { id: A, created: "2026-12-16T10:02:11Z", current: true, message: "add reset" },
    { id: B, created: "2026-12-16T09:00:00Z", current: false, message: null },
    { id: C, created: "2026-12-15T17:40:03Z", current: false, message: "first deploy" }])
  const text = await shem(["deployments", "cloudflare"], { cwd: p })
  assert.deepEqual(text.out, [`${A}  2026-12-16T10:02:11Z  current  add reset`, `${B}  2026-12-16T09:00:00Z`, `${C}  2026-12-15T17:40:03Z           first deploy`])
  // (the Worker's name from wrangler.jsonc, the config passed; --name over both)
  writeFileSync(join(p, "wrangler.jsonc"), `// mine\n{ "name": "my-worker", "main": "src/index.ts" }\n`)
  assert.deepEqual((await shem(["deployments", "cloudflare"], { cwd: p })).calls, [["deployments", "list", "--json", "--config", join(p, "wrangler.jsonc"), "--name", "my-worker"]])
  assert.deepEqual((await shem(["deployments", "cloudflare", "--name", "other"], { cwd: p })).calls, [["deployments", "list", "--json", "--config", join(p, "wrangler.jsonc"), "--name", "other"]])
  // (a split deployment: the version with most traffic, and its versions)
  assert.deepEqual(deploymentsOf([{ id: "d", created_on: "2026-12-16T10:02:11.5Z", annotations: {}, versions: [{ version_id: "a", percentage: 30 }, { version_id: "b", percentage: 70 }] }]),
    [{ id: "b", created: "2026-12-16T10:02:11Z", current: true, message: null, versions: [{ id: "a", percentage: 30 }, { id: "b", percentage: 70 }] }])
})

await check("CR2 rollback cloudflare <id> --yes runs wrangler rollback <id> with a message (--message, else shem rollback) and --yes, passes Wrangler's output to stderr with the state note, and prints the deployment now current as deployments --json lists it; left out, <to> is the one before the current (criterion 6)", async () => {
  const p = projectOf()
  const r = await shem(["rollback", "cloudflare", C, "--yes", "--message", "reset broke"], { cwd: p })
  assert.equal(r.code, 0, r.err.join("\n"))
  assert.deepEqual(r.calls, [["deployments", "list", "--json", "--name", "counter-app"], ["rollback", C, "--message", "reset broke", "--yes", "--name", "counter-app"],
    ["deployments", "list", "--json", "--name", "counter-app"]])
  assert.deepEqual(r.out.map((l) => JSON.parse(l)), [{ id: C, created: "2026-12-17T08:03:00Z", current: true, message: "reset broke" }])
  assert.ok(r.err.some((l) => l.includes(`Worker Version ${C} has been deployed to 100% of traffic.`)), "Wrangler's output on stderr")
  assert.ok(r.err.includes("shem: note: state is not rolled back: each actor keeps its state, and one whose state the earlier code cannot read answers Unavailable (moving back past a change of an actor's state Schema is not possible)"))
  // (left out: the one before the current, C now: the deployment that was current, A)
  const back = await shem(["rollback", "cloudflare", "--yes"], { cwd: p })
  assert.equal(back.code, 0, back.err.join("\n"))
  assert.deepEqual(back.calls[1], ["rollback", A, "--message", "shem rollback", "--yes", "--name", "counter-app"])
  assert.deepEqual(JSON.parse(back.out[0]), { id: A, created: "2026-12-17T08:04:00Z", current: true, message: "shem rollback" })
})

await check("CR3 rollback cloudflare --dry-run asks Wrangler only for the deployments and prints the one it would make current with dryRun; <to> naming no deployment, or the current one, exits 2 before Wrangler rolls back (criteria 4 and 5)", async () => {
  const p = projectOf()
  const dry = await shem(["rollback", "cloudflare", "--dry-run"], { cwd: p })
  assert.equal(dry.code, 0, dry.err.join("\n"))
  assert.deepEqual(dry.calls, [["deployments", "list", "--json", "--name", "counter-app"]])
  assert.deepEqual(JSON.parse(dry.out[0]), { id: B, created: "2026-12-16T09:00:00Z", current: false, message: null, dryRun: true })
  assert.ok(!existsSync(join(p, "deployments.json")), "nothing rolled back")
  const none = await shem(["rollback", "cloudflare", "f00dfeed", "--yes"], { cwd: p })
  refused(none, 2, /^shem: "f00dfeed" names no deployment of counter-app: shem deployments cloudflare lists them$/, "no such deployment")
  assert.deepEqual(none.calls, [["deployments", "list", "--json", "--name", "counter-app"]])
  refused(await shem(["rollback", "cloudflare", A, "--yes"], { cwd: p }), 2, new RegExp(`^shem: ${A} is the current deployment of counter-app already: nothing to roll back$`), "the current one")
  refused(await shem(["rollback", "cloudflare", "--yes"], { cwd: p, stub: "empty" }), 2, /^shem: counter-app has no deployments to roll back to: shem deploy cloudflare deploys it$/, "no deployments")
})

await check("CR4 Wrangler signed out or its credentials refused exits 4, Cloudflare not reached exits 3, a rollback Cloudflare refuses (a Durable Object class change) exits 1 with its reason, no Wrangler exits 2 naming how to install it (criteria 5 and 7)", async () => {
  const p = projectOf()
  for (const args of [["deployments", "cloudflare"], ["rollback", "cloudflare", "--yes"]]) {
    refused(await shem(args, { cwd: p, stub: "signed-out" }), 4, /^shem: Wrangler is not signed in, or its credentials were refused \(wrangler login, or set CLOUDFLARE_API_TOKEN\): In a non-interactive environment/, `${args.join(" ")} signed out`)
    refused(await shem(args, { cwd: p, stub: "refused" }), 4, /^shem: Wrangler is not signed in, or its credentials were refused .*: A request to the Cloudflare API .* failed\. Authentication error \[code: 10000\]$/, `${args.join(" ")} refused`)
    refused(await shem(args, { cwd: p, stub: "offline" }), 3, /^shem: Cloudflare could not be reached: fetch failed$/, `${args.join(" ")} offline`)
    refused(await shem(args, { cwd: p, wrangler: false }), 2, new RegExp(`^shem: Wrangler is not installed: shem ${args[0]} cloudflare runs wrangler; install it in the project \\(npm install -D wrangler\\) or globally \\(npm install -g wrangler\\)$`), `${args.join(" ")} no Wrangler`)
  }
  const lifecycle = await shem(["rollback", "cloudflare", "--yes"], { cwd: p, stub: "lifecycle" })
  refused(lifecycle, 1, /^shem: wrangler rollback failed: A request to the Cloudflare API failed\. Cannot rollback to a version with a different Durable Object class configuration\. \[code: 10211\]$/, "refused across a class change")
  assert.ok(lifecycle.err.some((l) => l.startsWith("✘ [ERROR]")), "Wrangler's own output passed through")
  assert.ok(!lifecycle.err.some((l) => l.includes("state is not rolled back")), "no state note: nothing rolled back")
})

process.exit(failed ? 1 : 0)
