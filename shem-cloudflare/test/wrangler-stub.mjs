// A stand-in for Wrangler (test/cli-deploy.mjs installs it as `wrangler` on the PATH), so no test reaches Cloudflare:
// it answers `--version`, `whoami --json` and `deploy` as Wrangler 4.175.0 does (its text, and the `deploy` entry of
// its output file, WRANGLER_OUTPUT_FILE_PATH), as $WRANGLER_STUB says, and appends each call (its arguments and
// working folder) to $WRANGLER_STUB_LOG. Only `wrangler deploy`'s upload is stood in for: the files it would upload
// are the ones shem wrote, and test/cli-deploy.mjs runs them on Miniflare.
//
//   WRANGLER_STUB  ok (default) | signed-out | refused (credentials refused at upload) | startup (the Worker's startup
//                  threw, as Cloudflare refuses it) | offline | other (any other refusal) | old (version 4.90.0) |
//                  empty (no deployments) | lifecycle (a rollback refused across a Durable Object class change)
//
// `deployments list --json` and `rollback <version> --message <m>` (ticket 77) answer from a list of deployments in
// Wrangler's JSON, kept in $WRANGLER_STUB_DEPLOYMENTS (three to start with), to which a rollback adds one.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { parseJsonc } from "../src/deploy.mjs"

const args = process.argv.slice(2)
const mode = process.env.WRANGLER_STUB ?? "ok"
if (process.env.WRANGLER_STUB_LOG) appendFileSync(process.env.WRANGLER_STUB_LOG, `${JSON.stringify({ args, cwd: process.cwd() })}\n`)
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] }
const fail = (text) => { process.stderr.write(`\n✘ [ERROR] ${text}\n\n`); process.exit(1) }

if (args[0] === "--version") { console.log(mode === "old" ? "4.90.0" : "4.175.0"); process.exit(0) }
if (args[0] === "whoami") {
  if (mode === "signed-out") { console.log(JSON.stringify({ loggedIn: false })); process.exit(1) }
  if (mode === "offline") fail("fetch failed")
  console.log(JSON.stringify({ loggedIn: true, authType: "OAuth Token", email: "ada@example.com", accounts: [{ name: "Ada's Account", id: "0123" }] }))
  process.exit(0)
}
if (args[0] === "deployments" || args[0] === "rollback") {
  // (ticket 77: the Worker's deployments, Wrangler's JSON, oldest first, kept in $WRANGLER_STUB_DEPLOYMENTS so a
  // rollback adds one; three to start with, the last current)
  if (mode === "signed-out") fail("In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment variable for wrangler to work.")
  if (mode === "refused") fail("A request to the Cloudflare API (/accounts/0123/workers/scripts/x/deployments) failed.\n  Authentication error [code: 10000]")
  if (mode === "offline") fail("fetch failed")
  const file = process.env.WRANGLER_STUB_DEPLOYMENTS
  const deployment = (id, version, created, message) => ({ id, source: "wrangler", strategy: "percentage", author_email: "ada@example.com", created_on: created,
    annotations: { "workers/triggered_by": "upload", ...(message === undefined ? {} : { "workers/message": message }) }, versions: [{ version_id: version, percentage: 100 }] })
  const list = file !== undefined && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : mode === "empty" ? [] : [
    deployment("d1", "0b7d44e1-0000-4000-8000-000000000001", "2026-12-15T17:40:03.123456Z", "first deploy"),
    deployment("d2", "7a9f0c3d-0000-4000-8000-000000000002", "2026-12-16T09:00:00.000000Z"),
    deployment("d3", "5c1e2a90-0000-4000-8000-000000000003", "2026-12-16T10:02:11.500000Z", "add reset")]
  if (args[0] === "deployments") {
    if (args[1] !== "list" || !args.includes("--json")) fail(`the stub does not do ${args.join(" ")}`)
    process.stdout.write(`${JSON.stringify(list, null, 2)}\n`)
    process.exit(0)
  }
  const version = args[1]
  console.log(`╭  Deployment ${list.at(-1)?.id}\n├ Finding latest stable Worker Version to rollback to\n│`)
  if (mode === "lifecycle") fail("A request to the Cloudflare API failed.\n  Cannot rollback to a version with a different Durable Object class configuration. [code: 10211]")
  list.push(deployment(`d${list.length + 1}`, version, `2026-12-17T08:${String(list.length).padStart(2, "0")}:00.000000Z`, flag("--message")))
  if (file !== undefined) writeFileSync(file, JSON.stringify(list))
  console.log(`│ SUCCESS  Worker Version ${version} has been deployed to 100% of traffic.\n\nCurrent Version ID: ${version}`)
  process.exit(0)
}
if (args[0] !== "deploy") fail(`the stub does not do ${args.join(" ")}`)
const config = resolve(flag("--config") ?? "wrangler.jsonc")
const text = readFileSync(config, "utf8")
const parsed = parseJsonc(text)
const name = flag("--name") ?? parsed.name
const main = resolve(dirname(config), parsed.main)
console.log("Total Upload: 2078.33 KiB / gzip: 431.97 KiB")
console.log("Your Worker has access to the following bindings:\nBinding                   Resource\nenv.SHEM (ShemActor)      Durable Object\n")
if (args.includes("--dry-run")) {
  const outdir = resolve(flag("--outdir"))
  mkdirSync(outdir, { recursive: true })
  copyFileSync(main, join(outdir, basename(main).replace(/\.mjs$/, ".js")))
  console.log("--dry-run: exiting now.")
  process.exit(0)
}
if (mode === "refused") fail("A request to the Cloudflare API (/accounts/0123/workers/scripts/x) failed.\n  Authentication error [code: 10000]")
if (mode === "startup") fail("A request to the Cloudflare API failed.\n  Uncaught Error: Broken75: no credentials\n    at worker.js:1:1\n   [code: 10021]")
if (mode === "offline") fail("fetch failed")
if (mode === "other") fail("Your Worker exceeded the size limit of 3 MiB. [code: 10027]")
const temporary = args.includes("--temporary")
if (temporary) console.log("Temporary account ready:\n  Account: brave-otter (created)\n  Claim within: 59 minutes\n  Claim URL: https://dash.cloudflare.com/claim/abc123")
const url = `https://${name}.${temporary ? "brave-otter" : "ada"}.workers.dev`
const version = "5c1e7a2b-0000-4000-8000-0000000000aa"
console.log(`Uploaded ${name} (1.23 sec)\nDeployed ${name} triggers (0.45 sec)\n  ${url}\nCurrent Version ID: ${version}`)
if (process.env.WRANGLER_OUTPUT_FILE_PATH)
  writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, `${JSON.stringify({ type: "wrangler-session", version: 1, wrangler_version: "4.175.0" })}\n${JSON.stringify({ type: "deploy", version: 1, worker_name: name, worker_tag: "t", version_id: version, targets: [url] })}\n`)
