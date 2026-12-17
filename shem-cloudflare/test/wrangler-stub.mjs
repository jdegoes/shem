// A stand-in for Wrangler (test/cli-deploy.mjs installs it as `wrangler` on the PATH), so no test reaches Cloudflare:
// it answers `--version`, `whoami --json` and `deploy` as Wrangler 4.175.0 does (its text, and the `deploy` entry of
// its output file, WRANGLER_OUTPUT_FILE_PATH), as $WRANGLER_STUB says, and appends each call (its arguments and
// working folder) to $WRANGLER_STUB_LOG. Only `wrangler deploy`'s upload is stood in for: the files it would upload
// are the ones shem wrote, and test/cli-deploy.mjs runs them on Miniflare.
//
//   WRANGLER_STUB  ok (default) | signed-out | refused (credentials refused at upload) | startup (the Worker's startup
//                  threw, as Cloudflare refuses it) | offline | other (any other refusal) | old (version 4.90.0)
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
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
