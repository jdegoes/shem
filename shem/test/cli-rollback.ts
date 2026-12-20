// `shem deployments` and `shem rollback` (ticket 77, src/shem/cli/deployments.ts and rollback.ts): the commands' own
// part, over a deployer of the test's own in place of shem-cloudflare's (whose part, Wrangler's arguments and output
// read, is shem-cloudflare's test/cli-rollback.mjs): the platform words, every refusal before Wrangler is asked
// anything, `<to>` checked against the deployments listed, the question on a terminal and `--yes`, `--dry-run`, the
// exit codes a step gives, and stdout (the lines, or JSON valid against its schema: test/cli-capture.ts checks every
// line against `shem output-schema`). In process (`Cli.run` with test services), in a project folder of the test's own.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Effect } from "effect"
import { type CloudflareDeployer, type CloudflareDeployment, Deployers } from "../src/shem/cli/deploy.js"
import { captured, type Captured, type CaptureOptions } from "./cli-capture.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")

const A = "5c1e2a90-0000-4000-8000-000000000003", B = "7a9f0c3d-0000-4000-8000-000000000002", C = "0b7d44e1-0000-4000-8000-000000000001"
const LISTED: ReadonlyArray<CloudflareDeployment> = [
  { id: A, created: "2026-12-16T10:02:11Z", current: true, message: "add reset" },
  { id: B, created: "2026-12-16T09:00:00Z", current: false, message: null },
  { id: C, created: "2026-12-15T17:40:03Z", current: false, message: "first deploy" }]

/** A deployer whose history is `listed` (a rollback puts a deployment of its version first), recording each step;
 *  `fail` makes one step reject with `exitCode`. */
interface Fake { readonly steps: Array<string>; listed: ReadonlyArray<CloudflareDeployment>; fail?: { readonly step: string; readonly code: number; readonly message: string; readonly nth?: number }; history: boolean }
const fakeOf = (fake: Fake): CloudflareDeployer => {
  const counts = new Map<string, number>()
  const at = async (name: string) => {
    fake.steps.push(name)
    const step = name.split(" ")[0]!
    counts.set(step, (counts.get(step) ?? 0) + 1)
    if (fake.fail !== undefined && step === fake.fail.step && counts.get(step) === (fake.fail.nth ?? 1))
      throw Object.assign(new Error(fake.fail.message), { exitCode: fake.fail.code })
  }
  const none = async () => { throw new Error("not this test's") }
  return {
    prepare: none, account: none, build: none, deploy: none,
    ...(fake.history ? {
      deployments: async (o) => {
        await at(`deployments ${o.name ?? "-"}`)
        return { name: o.name ?? "counter-app", deployments: fake.listed }
      },
      rollback: async (o) => {
        await at(`rollback ${o.to} ${o.message}`)
        o.output("Worker Version rolled back\nCurrent Version ID: ")
        o.output(`${o.to}\n`)
        fake.listed = [{ id: o.to, created: "2026-12-17T08:00:00Z", current: true, message: o.message }, ...fake.listed.map((d) => ({ ...d, current: false }))]
      }
    } satisfies Partial<CloudflareDeployer> : {})
  }
}
const project = tempDir(join(root, ".cli-rollback-"))
writeFileSync(join(project, "package.json"), JSON.stringify({ name: "counter-app" }))
const shem = async (args: ReadonlyArray<string>, options: CaptureOptions & { fake?: Partial<Fake> } = {}) => {
  const fake: Fake = { steps: [], listed: LISTED, history: true, ...options.fake }
  const before = process.cwd()
  process.chdir(project)
  const got = await Effect.runPromise(captured(args, options).pipe(
    Effect.provideService(Deployers, async () => fakeOf(fake)))).finally(() => process.chdir(before))
  return { ...got, steps: fake.steps }
}
const rollback = (args: ReadonlyArray<string>, options: Parameters<typeof shem>[1] = {}) => shem(["rollback", "cloudflare", ...args], options)
const deployments = (args: ReadonlyArray<string>, options: Parameters<typeof shem>[1] = {}) => shem(["deployments", "cloudflare", ...args], options)
const expect = (got: Captured, code: number, what: string) =>
  assert.equal(got.code, code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
/** A usage mistake: exit 2, nothing on stdout, one `shem:` line on stderr naming the cause, and the deployer's steps. */
const usage = (got: Captured & { steps: ReadonlyArray<string> }, err: RegExp, what: string, steps: ReadonlyArray<string> = []) => {
  expect(got, 2, what)
  assert.deepEqual(got.out, [], `${what}: nothing on stdout`)
  assert.equal(got.err.length, 1, `${what}: one line on stderr: ${JSON.stringify(got.err)}`)
  assert.match(got.err[0]!, err, `${what}: stderr`)
  assert.deepEqual(got.steps.map((s) => s.split(" ")[0]), steps, `${what}: the deployer's steps`)
}
const STATE = "shem: note: state is not rolled back: each actor keeps its state, and one whose state the earlier code cannot read answers Unavailable (moving back past a change of an actor's state Schema is not possible)"

// ---------------------------------------------------------------- RB1 the platform words
for (const command of ["deployments", "rollback"]) {
  const verb = command === "rollback" ? "roll back" : "list"
  usage(await shem([command]), new RegExp(`^shem: ${command} needs a platform: shem ${command} cloudflare \\(or golem\\)$`), `${command} alone`)
  usage(await shem([command, "clodflare"]), /^shem: "clodflare" is no platform with deployments: cloudflare, golem; did you mean cloudflare\?$/, `${command} clodflare`)
  for (const p of ["memory", "sqlite", "sqlite:x.db", "cluster", "cloudflare-local", "golem-local"])
    usage(await shem([command, p]), new RegExp(`^shem: ${p} has no deployments to ${verb}: it runs where you start it, with shem serve --provider ${p}$`), `${command} ${p}`)
}
usage(await shem(["rollback", "golem"]), /^shem: rollback golem is not available yet; shem rollback cloudflare is$/, "rollback golem (tickets 32 and 102)")
ok("RB1 shem deployments and shem rollback need a platform word: none, another word, memory, sqlite, cluster and the local providers (naming shem serve), and rollback golem (not yet) each exit 2 with one shem: line")

// ---------------------------------------------------------------- RB2 refusals before Wrangler is asked anything
for (const [command, run] of [["deployments cloudflare", deployments], ["rollback cloudflare", (a: ReadonlyArray<string>) => rollback([...a, "--yes"])]] as const) {
  usage(await run(["--url", "https://x.example"]), new RegExp(`^shem: ${command} calls no application, so it takes no --url: it asks the platform$`), `${command} --url`)
  usage(await run(["-H", "Authorization: x"]), new RegExp(`^shem: ${command} calls no application, so it takes no --header$`), `${command} -H`)
  usage(await run(["--provider", "memory"]), new RegExp(`^shem: ${command} asks the platform its word names, so it takes no --provider$`), `${command} --provider`)
  usage(await run(["--app", "x.js"]), new RegExp(`^shem: ${command} reads no module, so it takes no --app: the platform's config names the Worker \\(or give --name\\)$`), `${command} --app`)
  usage(await run(["--target", "prod"]), new RegExp(`^shem: ${command} takes no --target: give the Worker's --name$`), `${command} --target`)
  const idem = await run(["--idempotency-key", "k"])
  expect(idem, 2, `${command} --idempotency-key (no flag of its)`)
  assert.deepEqual([idem.out, idem.steps], [[], []])
}
usage(await rollback(["--yes", "--skip-agent-updates"]), /^shem: rollback cloudflare has no agents to move, so it takes no --skip-agent-updates: each Durable Object adopts the rolled-back code when it next starts$/, "--skip-agent-updates")
usage(await rollback([]), /^shem: rollback cloudflare changes what serves traffic: give --yes to roll back \(off a terminal there is no prompt\)$/, "off a terminal without --yes")
usage(await rollback([B]), /^shem: rollback cloudflare changes what serves traffic: give --yes/, "off a terminal without --yes, <to> given")
const older = await shem(["deployments", "cloudflare"], { fake: { history: false } })
usage(older, /^shem: the project's shem-cloudflare is older than this shem and keeps no deployments: update it \(npm install shem-cloudflare\)$/, "an older shem-cloudflare")
ok("RB2 deployments cloudflare and rollback cloudflare refuse --url, -H, --provider, --app, --target and --idempotency-key, rollback --skip-agent-updates and no --yes off a terminal, and a shem-cloudflare without deployments, each exit 2 with one shem: line, Wrangler not asked")

// ---------------------------------------------------------------- RB3 <to>
usage(await rollback(["--yes", "f00dfeed"]), new RegExp(`^shem: "f00dfeed" names no deployment of counter-app: shem deployments cloudflare lists them$`), "<to> naming no deployment", ["deployments"])
usage(await rollback(["--yes", A]), new RegExp(`^shem: ${A} is the current deployment of counter-app already: nothing to roll back$`), "<to> the current one", ["deployments"])
usage(await rollback(["--yes", "5c1e"]), new RegExp(`^shem: ${A} is the current deployment`), "<to> the start of the current one's id", ["deployments"])
usage(await rollback(["--yes", "abc"], { fake: { listed: [LISTED[0]!, { ...LISTED[1]!, id: "abc1" }, { ...LISTED[2]!, id: "abc2" }] } }),
  /^shem: "abc" names no deployment/, "fewer than four characters: no prefix", ["deployments"])
usage(await rollback(["--yes", "abcd"], { fake: { listed: [LISTED[0]!, { ...LISTED[1]!, id: "abcd1" }, { ...LISTED[2]!, id: "abcd2" }] } }),
  /^shem: "abcd" is the start of more than one deployment's id: abcd1, abcd2; give more of it$/, "an ambiguous start", ["deployments"])
usage(await rollback(["--yes"], { fake: { listed: [] } }), /^shem: counter-app has no deployments to roll back to: shem deploy cloudflare deploys it$/, "no deployments", ["deployments"])
usage(await rollback(["--yes"], { fake: { listed: [LISTED[0]!, { ...LISTED[1]!, id: A }] } }), /^shem: counter-app has no earlier deployment to roll back to \(shem deployments cloudflare lists them\)$/, "none earlier but the current's own version", ["deployments"])
const split = await rollback(["--dry-run"], { fake: { listed: [LISTED[0]!, { ...LISTED[1]!, versions: [{ id: B, percentage: 60 }, { id: A, percentage: 40 }] }, LISTED[2]!] } })
assert.equal(JSON.parse(split.out[0]!).id, C, "left out, <to> is the latest earlier deployment serving one version whole (as wrangler rollback picks)")
ok("RB3 rollback's <to> is a deployment listed (its id, or a unique start of four or more characters); one naming none, the current one, an ambiguous start, or no earlier deployment exit 2 before Wrangler rolls anything back; left out, the latest earlier one serving one version whole")

// ---------------------------------------------------------------- RB4 --dry-run
const dry = await rollback(["--dry-run"])
expect(dry, 0, "--dry-run, off a terminal without --yes")
assert.deepEqual(dry.out.map((l) => JSON.parse(l)), [{ ...LISTED[1], dryRun: true }], "the deployment it would make current, with dryRun")
assert.deepEqual(dry.steps, ["deployments -"], "nothing rolled back")
assert.ok(dry.err.includes(`shem: would make ${B} (2026-12-16T09:00:00Z) the current deployment of counter-app; nothing changed`) && dry.err.includes(STATE), JSON.stringify(dry.err))
const dryTo = await rollback(["--dry-run", "0b7d", "--name", "other"])
assert.deepEqual([JSON.parse(dryTo.out[0]!).id, dryTo.steps], [C, ["deployments other"]], "<to> and --name")
const dryTty = await rollback(["--dry-run"], { isTTY: true })
assert.deepEqual(JSON.parse(dryTty.out.join("\n")), { ...LISTED[1], dryRun: true })
assert.ok(dryTty.out.length > 1, "indented on a terminal")
ok("RB4 rollback --dry-run lists the deployments, rolls nothing back, and prints the deployment it would make current with \"dryRun\":true (indented on a terminal), the state note on stderr; it never asks")

// ---------------------------------------------------------------- RB5 the question, and --yes
const asked = await rollback([], { stdinIsTTY: true, stdin: "y\n" })
expect(asked, 0, "on a terminal, answered y")
assert.ok(asked.err.includes(`roll counter-app back to ${B} (2026-12-16T09:00:00Z)? [y/N]`), JSON.stringify(asked.err))
assert.deepEqual(asked.steps, ["deployments -", `rollback ${B} shem rollback`, "deployments -"])
const declined = await rollback([C], { stdinIsTTY: true, stdin: "n\n" })
expect(declined, 2, "answered n")
assert.ok(declined.err.includes(`roll counter-app back to ${C} (2026-12-15T17:40:03Z, first deploy)? [y/N]`))
assert.deepEqual([declined.out, declined.err.at(-1), declined.steps], [[], "shem: not confirmed: nothing rolled back", ["deployments -"]])
const yes = await rollback(["--yes"], { stdinIsTTY: true })
expect(yes, 0, "--yes on a terminal")
assert.ok(!yes.err.some((l) => l.includes("[y/N]")), "--yes: no question")
ok("RB5 on a terminal rollback cloudflare asks (the Worker, the deployment, when, its message) and only y rolls back; n exits 2 with nothing rolled back; --yes skips the question")

// ---------------------------------------------------------------- RB6 a rollback: Wrangler's output, the state note, the deployment now current
const done = await rollback([B, "--yes", "--message", "reset broke", "--name", "w"])
expect(done, 0, "rollback")
assert.deepEqual(done.steps, ["deployments w", `rollback ${B} reset broke`, "deployments w"], "listed, rolled back with the message, listed again")
assert.deepEqual(done.out.map((l) => JSON.parse(l)), [{ id: B, created: "2026-12-17T08:00:00Z", current: true, message: "reset broke" }], "the deployment now current, as listed")
assert.deepEqual(done.err, [`shem: running wrangler rollback ${B}`, "Worker Version rolled back", `Current Version ID: ${B}`, STATE], "Wrangler's output line by line, then the state note")
const json = await rollback([B, "--yes", "--json"])
assert.ok(json.err.includes(JSON.stringify({ shem: STATE.slice(6), kind: "note" })), "--json: the note as JSON")
const unlisted = await rollback(["--yes"], { fake: { fail: { step: "deployments", nth: 2, code: 3, message: "Cloudflare could not be reached: fetch failed" } } })
expect(unlisted, 0, "rolled back, not listed again")
assert.deepEqual(JSON.parse(unlisted.out[0]!), { ...LISTED[1], current: true }, "the deployment rolled back to, marked current")
assert.ok(unlisted.err.includes("shem: note: rolled back, but the deployments could not be listed again: Cloudflare could not be reached: fetch failed"))
ok("RB6 rollback cloudflare runs the rollback with its message (default: shem rollback), passes Wrangler's output to stderr, says state is not rolled back, and prints the deployment now current as listed again (else the one rolled back to, marked current, with a note)")

// ---------------------------------------------------------------- RB7 exit codes
const failing = async (args: ReadonlyArray<string>, step: string, code: number, message: string) => {
  const got = await shem(args, { fake: { fail: { step, code, message } } })
  expect(got, code, `${args.join(" ")}: ${step} failing with ${code}`)
  assert.deepEqual([got.out, got.err.at(-1)], [[], `shem: ${message}`], `${step}: its reason, the last line on stderr`)
  return got
}
await failing(["deployments", "cloudflare"], "deployments", 2, "Wrangler is not installed: shem deployments cloudflare runs wrangler; install it")
await failing(["deployments", "cloudflare"], "deployments", 3, "Cloudflare could not be reached: fetch failed")
await failing(["deployments", "cloudflare"], "deployments", 4, "Wrangler is not signed in, or its credentials were refused (wrangler login, or set CLOUDFLARE_API_TOKEN): Authentication error [code: 10000]")
await failing(["rollback", "cloudflare", "--yes"], "deployments", 4, "Wrangler is not signed in, or its credentials were refused (wrangler login, or set CLOUDFLARE_API_TOKEN): no token")
const refused = await failing(["rollback", "cloudflare", "--yes"], "rollback", 1, "wrangler rollback failed: Cannot rollback to a version with a different Durable Object class configuration. [code: 10211]")
assert.ok(!refused.err.includes(STATE), "no state note: nothing rolled back")
await failing(["rollback", "cloudflare", "--yes"], "rollback", 3, "Cloudflare could not be reached: fetch failed")
const missing = await Effect.runPromise(captured(["deployments", "cloudflare"], {}).pipe(Effect.provideService(Deployers, async () => { throw Object.assign(new Error("the shem-cloudflare package is not installed in the project: deploy cloudflare builds the Worker with it (npm install shem-cloudflare)"), { exitCode: 2 }) })))
assert.deepEqual([missing.code, missing.out], [2, []])
ok("RB7 a step's failure ends the command with its exit code and reason (2 no Wrangler or no shem-cloudflare, 3 Cloudflare not reached, 4 not signed in or refused, 1 the platform refused the rollback, with no state note)")

// ---------------------------------------------------------------- RB8 deployments: lines, or JSON
const lines = await deployments([])
expect(lines, 0, "deployments cloudflare")
assert.deepEqual(lines.out, [`${A}  2026-12-16T10:02:11Z  current  add reset`, `${B}  2026-12-16T09:00:00Z`, `${C}  2026-12-15T17:40:03Z           first deploy`])
assert.deepEqual(lines.err, [], "nothing on stderr")
const listedJson = await deployments(["--json", "--name", "w"])
assert.deepEqual([listedJson.out.length, JSON.parse(listedJson.out[0]!), listedJson.steps], [1, LISTED, ["deployments w"]], "one line of JSON, the array; --name passed")
const tty = await deployments([], { stdinIsTTY: true, stdin: "" })
assert.ok(!tty.err.some((l) => l.includes("[y/N]")), "never asks")
ok("RB8 deployments cloudflare prints one line per deployment, newest first (id, created, current, message), or with --json the array valid against its schema; it never asks")
