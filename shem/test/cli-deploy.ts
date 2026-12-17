// `shem deploy` (ticket 75, src/shem/cli/deploy.ts): the command's own part, over a deployer of the test's own in
// place of shem-cloudflare's (whose part, the Worker, its config and Wrangler, is shem-cloudflare's
// test/cli-deploy.mjs): the platform words, every refusal before anything is built, the question on a terminal and
// `--yes`, the exit codes a deployer's step gives, stdout (the URL alone, or one JSON object valid against its schema),
// the deployment recorded in a `--target` (ticket 78's criterion 10), and a project without shem-cloudflare. In process
// (`Cli.run` with test services, test/cli-capture.ts), in a project folder of the test's own.
import assert from "node:assert/strict"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Effect } from "effect"
import { type CloudflareDeployer, type CloudflarePlan, Deployers } from "../src/shem/cli/deploy.js"
import { captured, type Captured, type CaptureOptions } from "./cli-capture.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const withoutProvider = join(root, "dist", "test", "cli-app-without-provider.js")
const withProvider = join(root, "dist", "test", "cli-app.js")

/** A deployer that records each step it is asked for; `fail` makes one step reject (with `exitCode`). */
interface Fake { readonly steps: Array<string>; fail?: { readonly step: string; readonly code: number; readonly message: string }; loggedIn: boolean; deployed: Record<string, string> }
const fakeOf = (fake: Fake): CloudflareDeployer => {
  const at = async (name: string) => {
    fake.steps.push(name)
    if (fake.fail !== undefined && name.startsWith(fake.fail.step)) throw Object.assign(new Error(fake.fail.message), { exitCode: fake.fail.code })
  }
  return {
    prepare: async (o) => {
      await at(`prepare ${JSON.stringify(o)}`.replace(/"project":"[^"]*",?/, ""))
      return { project: o.project, name: o.name ?? "counter-app", configFile: join(o.project, "wrangler.jsonc"), configNew: true, ownEntry: false,
        outdir: o.dryRun ? join(o.project, o.outdir ?? ".shem/deploy/cloudflare/dry-run") : undefined, writes: [join(o.project, "wrangler.jsonc")] } satisfies CloudflarePlan
    },
    account: async () => { await at("account"); return fake.loggedIn ? { loggedIn: true, account: "Ada's account" } : { loggedIn: false } },
    build: async (_plan, o) => { await at(`build ${o.module === undefined ? "entry" : "module"}`); o.note("a note from the build") },
    deploy: async (_plan, o) => { await at("deploy"); o.output("wrangler says\nhello"); return fake.deployed }
  }
}
const project = tempDir(join(root, ".cli-deploy-"))
writeFileSync(join(project, "package.json"), JSON.stringify({ name: "counter-app", shem: { app: withoutProvider } }))
const deployed = { url: "https://counter-app.example.workers.dev", version: "5c1e0000-0000-4000-8000-000000000000" }
const deploy = async (args: ReadonlyArray<string>, options: CaptureOptions & { fake?: Partial<Fake>; cwd?: string } = {}) => {
  const fake: Fake = { steps: [], loggedIn: true, deployed, ...options.fake }
  const before = process.cwd()
  process.chdir(options.cwd ?? project)
  const got = await Effect.runPromise(captured(["deploy", ...args], options).pipe(
    Effect.provideService(Deployers, async () => fakeOf(fake)))).finally(() => process.chdir(before))
  return { ...got, steps: fake.steps }
}
const expect = (got: Captured, code: number, what: string) =>
  assert.equal(got.code, code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
/** A usage mistake: exit 2, nothing on stdout, one `shem:` line on stderr naming the cause, and nothing built. */
const usage = (got: Captured & { steps: ReadonlyArray<string> }, err: RegExp, what: string, steps: ReadonlyArray<string> = []) => {
  expect(got, 2, what)
  assert.deepEqual(got.out, [], `${what}: nothing on stdout`)
  assert.equal(got.err.length, 1, `${what}: one line on stderr: ${JSON.stringify(got.err)}`)
  assert.match(got.err[0]!, err, `${what}: stderr`)
  assert.deepEqual(got.steps.map((s) => s.split(" ")[0]), steps, `${what}: the deployer's steps`)
}

// ---------------------------------------------------------------- DEP1 the platform words
usage(await deploy([]), /^shem: deploy needs a platform: shem deploy cloudflare \(or golem\)$/, "deploy alone")
usage(await deploy(["clouflare"]), /^shem: "clouflare" is no platform to deploy to: cloudflare, golem; did you mean cloudflare\?$/, "another word")
for (const p of ["memory", "sqlite", "sqlite:x.db", "cloudflare-local", "golem-local"])
  usage(await deploy([p]), new RegExp(`^shem: ${p} has no platform to deploy to: run it with shem serve --provider ${p}, and call it with --url$`), `deploy ${p}`)
usage(await deploy(["cluster"]), /^shem: cluster has no platform to deploy to: .*shem serve.*--url$/, "deploy cluster")
usage(await deploy(["golem"]), /^shem: deploy golem is not available yet; shem deploy cloudflare is$/, "deploy golem (ticket 76)")
ok("DEP1 shem deploy names its platforms: alone, or with another word, a usage mistake naming cloudflare and golem; memory, sqlite, cloudflare-local, golem-local and cluster have none and name shem serve (exit 2)")

// ---------------------------------------------------------------- DEP2 refusals before anything is built
const cf = (args: ReadonlyArray<string>, options: Parameters<typeof deploy>[1] = {}) => deploy(["cloudflare", ...args], options)
usage(await cf(["--yes", "--url", "https://x.example"]), /^shem: deploy calls no application, so it takes no --url: it prints the URL to use with --url$/, "--url")
usage(await cf(["--yes", "-H", "Authorization: x"]), /^shem: deploy calls no application, so it takes no --header$/, "-H")
usage(await cf(["--yes", "--provider", "memory"]), /^shem: deploy cloudflare runs the application on cloudflare's own provider, so it takes no --provider$/, "--provider (ticket 57)")
usage(await cf(["--yes", "--outdir", "out"]), /^shem: --outdir is where --dry-run writes: give --dry-run with it$/, "--outdir without --dry-run")
usage(await cf(["--dry-run", "--temporary"]), /^shem: --dry-run uploads nothing, so --temporary has nothing to claim: give one of them$/, "--dry-run --temporary")
usage(await cf(["--yes", "--entry", "worker.ts", "--app", withoutProvider]), /^shem: --entry and --app are two sources of the Worker: give one/, "--entry with --app")
usage(await cf([]), /^shem: deploy cloudflare uploads to Cloudflare: give --yes to deploy \(off a terminal there is no prompt\)$/, "off a terminal without --yes: refused before building")
const idem = await cf(["--yes", "--idempotency-key", "k"])
expect(idem, 2, "--idempotency-key (no flag of deploy's)")
assert.deepEqual([idem.out, idem.steps], [[], []])
// (a module that includes its provider, and no module: after the plan, before the build)
usage(await cf(["--yes", "--app", withProvider]), /^shem: this module's Layer includes its provider; leave it out, Cli\.app\(definitions, implementations\), so the Worker supplies its own$/,
  "a module with its provider", ["prepare"])
const bare = tempDir(join(root, ".cli-deploy-bare-"))
writeFileSync(join(bare, "package.json"), JSON.stringify({ name: "bare" }))
usage(await cf(["--yes"], { cwd: bare }), /^shem: deploy cloudflare generates the Worker from the application's module: give --app <module>, set \$SHEM_APP, or add "shem": \{"app": "\.\/dist\/app\.js"\} to package\.json, or give --entry <file>$/,
  "no module", ["prepare"])
ok("DEP2 deploy cloudflare refuses, each with one shem: line and exit 2, before building: --url, -H, --provider, --outdir without --dry-run, --dry-run --temporary, --entry with --app, off a terminal without --yes, a module that includes its provider, no module")

// ---------------------------------------------------------------- DEP3 the question, and --yes
const asked = await cf([], { stdinIsTTY: true, stdin: "y\n" })
expect(asked, 0, "on a terminal, answered y")
assert.match(asked.err.join("\n"), /^deploy counter-app to Cloudflare \(account Ada's account\), writing a new .*wrangler\.jsonc\? \[y\/N\]$/m, "the question names the Worker, the account and the new config")
assert.deepEqual(asked.steps.map((s) => s.split(" ")[0]), ["prepare", "account", "build", "deploy"])
const declined = await cf([], { stdinIsTTY: true, stdin: "n\n" })
expect(declined, 2, "on a terminal, answered n")
assert.deepEqual([declined.out, declined.err.at(-1), declined.steps.map((s) => s.split(" ")[0])], [[], "shem: not confirmed: nothing deployed", ["prepare", "account"]], "nothing built")
const yes = await cf(["--yes"], { stdinIsTTY: true })
expect(yes, 0, "--yes on a terminal")
assert.ok(!yes.err.some((l) => l.includes("[y/N]")), "--yes: no question")
const temp = await cf(["--temporary"], { stdinIsTTY: true, stdin: "yes\n" })
assert.ok(temp.err.some((l) => l.startsWith("deploy counter-app to a temporary Cloudflare account")), "--temporary: asks, naming the temporary account")
assert.ok(!temp.steps.includes("account"), "--temporary: no sign-in asked of Wrangler")
const dry = await cf(["--dry-run"])
expect(dry, 0, "--dry-run off a terminal, without --yes: never asks")
assert.deepEqual(dry.steps.map((s) => s.split(" ")[0]), ["prepare", "build", "deploy"], "--dry-run: no account asked")
ok("DEP3 on a terminal deploy cloudflare asks (name, account, a new wrangler.jsonc) and only y or yes deploys; --yes skips the question; --dry-run never asks")

// ---------------------------------------------------------------- DEP4 the exit codes of the steps
const failing = async (step: string, code: number, message: string) => {
  const got = await cf(["--yes"], { fake: { fail: { step, code, message } } })
  expect(got, code, `${step} failing with ${code}`)
  assert.deepEqual([got.out, got.err.at(-1)], [[], `shem: ${message}`], `${step}: its reason, the last line on stderr`)
}
await failing("prepare", 2, "Wrangler is not installed: deploy cloudflare runs wrangler deploy; install it")
await failing("build module", 2, "the module cannot be bundled as a Worker: app.ts:3 imports node:child_process, which a Worker does not have")
await failing("build module", 3, "the Worker did not start: Broken: no credentials")
await failing("deploy", 1, "wrangler deploy failed: a reason")
await failing("deploy", 3, "Cloudflare could not be reached: fetch failed")
await failing("deploy", 4, "Wrangler is not signed in, or its credentials were refused: Authentication error")
const signedOut = await cf(["--yes"], { fake: { loggedIn: false } })
expect(signedOut, 4, "not signed in")
assert.deepEqual([signedOut.out, signedOut.err.at(-1), signedOut.steps.map((s) => s.split(" ")[0])],
  [[], "shem: Wrangler is not signed in: run wrangler login, or set CLOUDFLARE_API_TOKEN (or deploy to a temporary account with --temporary)", ["prepare", "account"]], "nothing built")
const missing = await Effect.runPromise(captured(["deploy", "cloudflare", "--yes"], {}).pipe(Effect.provideService(Deployers, async () => { throw Object.assign(new Error("the shem-cloudflare package is not installed in the project: deploy cloudflare builds the Worker with it (npm install shem-cloudflare)"), { exitCode: 2 }) })))
assert.deepEqual([missing.code, missing.err], [2, ["shem: the shem-cloudflare package is not installed in the project: deploy cloudflare builds the Worker with it (npm install shem-cloudflare)"]])
// (the default: shem-cloudflare resolved from the project, which has none)
const before = process.cwd()
process.chdir(project)
const none = await Effect.runPromise(captured(["deploy", "cloudflare", "--yes"], {})).finally(() => process.chdir(before))
assert.deepEqual([none.code, none.out, none.err], [2, [], ["shem: the shem-cloudflare package is not installed in the project: deploy cloudflare builds the Worker with it (npm install shem-cloudflare)"]])
ok("DEP4 a deployer's step ends the command with its exit code (2 a mistake, 3 not started or not reached, 4 not signed in, 1 Wrangler's other refusals) and its reason as the last stderr line; not signed in is exit 4 before building")

// ---------------------------------------------------------------- DEP5 stdout: the URL, or one JSON object
const plain = await cf(["--yes"])
expect(plain, 0, "deploy")
assert.deepEqual(plain.out, [deployed.url], "the URL alone on stdout")
assert.deepEqual(plain.err.filter((l) => !l.startsWith("shem: ")), ["wrangler says", "hello"], "Wrangler's output passed through on stderr, line by line")
assert.ok(plain.err.includes("shem: note: a note from the build") && plain.err.includes("shem: running wrangler deploy"), "steps and notes as shem: lines")
assert.ok(plain.err.includes("shem: warning: the Worker serves the application's routes to anyone with its URL (the generated entry verifies no request)"), "the open-routes warning")
assert.ok(!(await cf(["--yes", "--entry", "worker.ts"])).err.some((l) => l.startsWith("shem: warning:")), "no warning for an entry of the user's")
const schema = { required: ["provider", "name", "url", "temporary"], keys: ["provider", "name", "url", "version", "temporary", "claimUrl", "expires"] }
const valid = (o: Record<string, unknown>) => {
  for (const k of schema.required) assert.ok(k in o, `has ${k}`)
  for (const k of Object.keys(o)) assert.ok(schema.keys.includes(k), `${k} is one of its keys`)
  assert.equal(o.provider, "cloudflare")
  for (const k of ["name", "url", "version", "claimUrl", "expires"]) if (k in o && o[k] !== null) assert.equal(typeof o[k], "string", `${k} a string`)
  assert.equal(typeof o.temporary, "boolean")
}
const json = await cf(["--yes", "--json"])
expect(json, 0, "--json")
assert.equal(json.out.length, 1, "one line off a terminal")
const object = JSON.parse(json.out[0]!)
valid(object)
assert.deepEqual(object, { provider: "cloudflare", name: "counter-app", url: deployed.url, version: deployed.version, temporary: false })
const claimed = await cf(["--temporary", "--yes", "--json"], { fake: { deployed: { url: deployed.url, claimUrl: "https://dash.cloudflare.com/claim/x", expires: "2026-12-16T13:00:00.000Z" } } })
const claimedObject = JSON.parse(claimed.out[0]!)
valid(claimedObject)
assert.deepEqual(claimedObject, { provider: "cloudflare", name: "counter-app", url: deployed.url, temporary: true, claimUrl: "https://dash.cloudflare.com/claim/x", expires: "2026-12-16T13:00:00.000Z" }, "--temporary: claimUrl and expires; no version when none is reported")
assert.ok(claimed.err.includes(JSON.stringify({ shem: "claim the Worker at https://dash.cloudflare.com/claim/x before 2026-12-16T13:00:00.000Z", kind: "step" })), "--json: the claim line as JSON")
const dryJson = await cf(["--dry-run", "--json", "--outdir", "out"])
assert.deepEqual(JSON.parse(dryJson.out[0]!), { provider: "cloudflare", dryRun: true, outdir: join(project, "out"), config: join(project, "wrangler.jsonc"), writes: [join(project, "wrangler.jsonc")] })
assert.deepEqual((await cf(["--dry-run"])).out, [join(project, ".shem/deploy/cloudflare/dry-run")], "--dry-run: the outdir alone on stdout")
ok("DEP5 a deploy prints only the URL on stdout, Wrangler's output and the steps on stderr, the open-routes warning for a generated entry; --json one object (provider, name, url, version when reported, temporary; claimUrl and expires with --temporary) valid against its schema; --dry-run the outdir, or its JSON")

// ---------------------------------------------------------------- DEP6 --target records the deployment (ticket 78's criterion 10)
const recorded = await cf(["--yes", "--target", "prod"])
expect(recorded, 0, "--target prod")
assert.deepEqual(JSON.parse(readFileSync(join(project, "shem.json"), "utf8")), { targets: { prod: { url: deployed.url, provider: "cloudflare" } } }, "a new shem.json beside package.json")
assert.ok(recorded.err.includes(`shem: recorded in target "prod" (${join(project, "shem.json")})`))
writeFileSync(join(project, "shem.json"), JSON.stringify({ targets: { prod: { headers: { Authorization: "Bearer ${TOKEN}" }, url: "https://old.example" } } }, null, 4) + "\n")
await cf(["--yes", "--target", "prod"])
assert.equal(readFileSync(join(project, "shem.json"), "utf8"), JSON.stringify({ targets: { prod: { headers: { Authorization: "Bearer ${TOKEN}" }, url: deployed.url, provider: "cloudflare" } } }, null, 4) + "\n",
  "an existing target: url and provider written, its headers and indentation kept")
const dryTarget = tempDir(join(root, ".cli-deploy-dry-"))
writeFileSync(join(dryTarget, "package.json"), JSON.stringify({ name: "d", shem: { app: withoutProvider } }))
await cf(["--dry-run", "--target", "prod"], { cwd: dryTarget })
assert.ok(!existsSync(join(dryTarget, "shem.json")), "--dry-run records nothing")
ok("DEP6 deploy cloudflare --target <name> records the URL and provider cloudflare in the target (a new shem.json, or the target's file, its other keys kept); --dry-run records nothing")
