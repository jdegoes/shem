// `shem deploy golem` (ticket 76, src/shem/cli/deploy.ts and golem-deploy.ts): the command's own part, over a deploy
// of the test's own in place of shem-golem's deploy library (`shem-golem/deploy`: it says the lines the real one says
// and resolves to its typed result, as each case needs) and a `golem` of the test's own on PATH (its version, and `golem deploy --plan`), with a stand-in
// for the local server's health check. Golem's own part, against a throwaway Golem server, is shem-golem's
// scripts/cli-deploy.mjs. Covered here: every refusal (exit 2, one shem: line), the question and --yes, the deploy
// called with the environment's flags, stdout (the router's URL alone, or one JSON object valid against its schema),
// the result reported (deployment, components, agents moved, held or the fallback's window, skipped), agents left
// behind (exit 1, each named, in agents.failed), the exit codes (3 no server or an application that did not start, 4
// credentials refused, 1 the rest, with the switch-forward command), --plan, --target, the environments and
// golem.yaml's reader. In process (`Cli.run` with test
// services, test/cli-capture.ts), in project folders of the test's own.
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { join, resolve } from "node:path"
import { Effect, Option } from "effect"
import { type GolemGenerator, GolemDeployers, GolemGenerators } from "../src/shem/cli/deploy.js"
import { environmentOf, type GolemDeployer, type GolemDeployResult, manifestOf, readYaml, routerUrlOf, servesRouter } from "../src/shem/cli/golem-deploy.js"
import { captured, type Captured, type CaptureOptions } from "./cli-capture.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const withoutProvider = join(root, "dist", "test", "cli-app-without-provider.js")
const withProvider = join(root, "dist", "test", "cli-app.js")
const work = tempDir(join(root, ".cli-deploy-golem-"))

// ---------------------------------------------------------------- the stand-ins

const GOLEM_YAML = `# a test app's manifest
manifestVersion: 1.6.0

app: shemapp

environments:
  local:
    server: local
  cloud:
    server: cloud
    deployment:
      versionCheck: true

httpApi:
  deployments:
    local:
      - subdomain: shem
        scheme: http
        agents:
          ShemHttp: {}
          Other: {}
    cloud:
      - subdomain: shemapp
        agents:
          ShemHttp: {}

components:
  shemapp:main:
    dir: ""
    templates: effect
    env:
      SHEM_GOLEM_API_URL: "{{ SHEM_GOLEM_AGENT_API_URL }}"
`
const projectOf = (name: string, files: Record<string, string>) => {
  const dir = join(work, name)
  mkdirSync(dir, { recursive: true })
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
  return dir
}
const project = projectOf("app", { "package.json": JSON.stringify({ name: "shemapp", shem: { app: withoutProvider } }), "golem.yaml": GOLEM_YAML })

/** The deploy, standing in for shem-golem's library: what it is called with goes to `runs`; FAKE_DEPLOY picks what it
 *  says and what it resolves to. */
const deployRuns: Array<{ args: Array<string>; cwd: string; skip?: true; drainBound?: number }> = []
const deployer: GolemDeployer = {
  deploy: async (o) => {
    deployRuns.push({ args: [...o.args], cwd: o.cwd, ...(o.skipAgentUpdates ? { skip: true as const } : {}), ...(o.drainBound === undefined ? {} : { drainBound: o.drainBound }) })
    const say = (s: string) => o.out(`shem-golem deploy: ${s}`)
    const skip = o.skipAgentUpdates
    const components = [{ name: "shemapp:main", revision: 7 }]
    const agents = { moved: skip ? 0 : 41, skipped: skip, failed: [] as Array<{ component: string; agent: string; reason: string }> }
    const end = () => {
      say("shemapp:main: revision 7 answered in 30 ms")
      if (skip) say("agent updates skipped (--skip-agent-updates): every Shem agent stays on its revision until something moves it")
      else say("shemapp:main: 41 Shem agents below revision 7; 41 updates asked, 40 applied, 1 queued (applied as each wakes), in 900 ms")
    }
    const base: GolemDeployResult = { code: 0, deployment: 12, components, held: true, agents }
    switch (process.env.FAKE_DEPLOY) {
      case "held":
        o.golemOutput("Deploying shemapp (Golem's own output)")
        say("shemapp:main: loading revision 7 with ShemLog(\"shem-golem-deploy-1\")")
        say("deployment 12 is current, its new revisions loaded before it")
        end(); say("deployed and loaded in 1000 ms")
        return base
      case "fallback":
        say("switched back to deployment 11 4 ms after deployment 12 became current")
        say("switched to deployment 12 in 3 ms")
        end(); say("deployed and loaded in 1000 ms")
        return { ...base, held: false, window: 4 }
      case "refused": case "refused-ok": {
        say("deployment 12 is current, its new revisions loaded before it")
        end()
        o.err('shem-golem update-agents: shemapp:main: refused: ShemCounter("a"): POST components/c1/workers/ShemCounter(%22a%22)/update: 409 refused by the proxy')
        o.err('shem-golem update-agents: shemapp:main: failed, so it stays on its old code: ShemDesk("b"): replay failed: a reason')
        const failed = [
          { component: "shemapp:main", agent: "ShemCounter(\"a\")", reason: "POST components/c1/workers/ShemCounter(%22a%22)/update: 409 refused by the proxy" },
          { component: "shemapp:main", agent: "ShemDesk(\"b\")", reason: "replay failed: a reason" }]
        if (process.env.FAKE_DEPLOY === "refused-ok") return { ...base, agents: { ...agents, failed } }
        o.err("shem-golem deploy: some agents were not moved to the new code (above)")
        return { ...base, code: 1, failure: { kind: "agents-left", message: "some agents were not moved to the new code (above)" }, agents: { ...agents, failed } }
      }
      case "noload":
        say("shemapp:main: revision 7 not loaded by its mover (on 6); loaded after the switch")
        o.err("shem-golem deploy: deployment 11 is still current: switch to the new one with golem deploy --revision 12 -Y -L")
        say("deployment 11, the one before the deploy, is still the current one")
        o.err("shem-golem deploy: failed: shemapp:main: revision 7 not loaded in 600000 ms")
        return { ...base, code: 1, failure: { kind: "failed", message: "failed: shemapp:main: revision 7 not loaded in 600000 ms" }, deployment: 11, components: [], held: false, forward: "golem deploy --revision 12 -Y -L" }
      case "didnotstart":
        say("shemapp:main: ShemLog(\"shem-golem-deploy-1\") not made (POST components/c1/workers: 500 shem: the application did not start: the Layer failed: boom) in 40 ms")
        o.err("shem-golem deploy: deployment 11 is still current: switch to the new one with golem deploy --revision 12 -Y -L")
        o.err("shem-golem deploy: the application did not start: shemapp:main: the Layer failed: boom")
        return { ...base, code: 3, failure: { kind: "did-not-start", message: "the application did not start: shemapp:main: the Layer failed: boom" }, deployment: 11, components: [], held: false, forward: "golem deploy --revision 12 -Y -L" }
      case "sdk":
        o.err("shem-golem deploy: the build left @golemcloud/effect-golem 9.9.9 installed, and this Shem supports 2.0.5: set it and run npm install; nothing deployed")
        return { ...base, code: 2, failure: { kind: "unsupported-sdk", message: "the build left @golemcloud/effect-golem 9.9.9 installed, and this Shem supports 2.0.5: set it and run npm install; nothing deployed" }, deployment: null, components: [], held: false }
      // (decision 670: the environment has no default for the deploy gate's secret; and a drain unfinished at its bound)
      case "gate-default":
        o.err("shem-golem deploy: golem.yaml gives environment local no default for Shem's deploy gate, the secret shemDeploy; nothing deployed")
        return { ...base, code: 2, failure: { kind: "gate-default-missing", message: "golem.yaml gives environment local no default for Shem's deploy gate, the secret shemDeploy; nothing deployed" }, deployment: null, components: [], held: false }
      case "drain":
        o.err("shem-golem deploy: still in flight: shemapp:main: ShemCounter(\"a\") (Running), for at least 120 s")
        o.err("shem-golem deploy: the work in flight did not end within the drain bound (120 s): 1 agent still in flight (above). Nothing deployed; the gate lifted. Run the deploy again with a longer --drain-bound, or let that work finish first")
        return { ...base, code: 1, failure: { kind: "drain-unfinished", message: "the work in flight did not end within the drain bound (120 s)" }, deployment: 11, components: [], held: false }
      case "unreachable":
        o.golemOutput("error: error sending request for url (http://localhost:9881/v1/envs): tcp connect error: Connection refused (os error 61)")
        o.err("shem-golem deploy: failed: golem deploy exited with 1")
        return { ...base, code: 3, failure: { kind: "unreachable", message: "failed: golem deploy exited with 1" }, deployment: null, components: [], held: false }
      case "unauthorized":
        o.golemOutput("error: API error: 401 Unauthorized")
        return { ...base, code: 4, failure: { kind: "unauthorized", message: "failed: golem deploy exited with 1" }, deployment: null, components: [], held: false }
      case "broken":
        o.golemOutput("error: component build failed: a newer effect than the SDK pins")
        return { ...base, code: 1, failure: { kind: "failed", message: "failed: golem deploy exited with 1" }, deployment: null, components: [], held: false }
      case "stopped":
        o.err("shem-golem deploy: stopped by SIGINT, before deploying")
        return { ...base, code: 130, failure: { kind: "stopped", message: "stopped by SIGINT, before deploying" }, deployment: null, components: [], held: false }
      case "wait": {
        // (a deploy that runs until it is stopped: the interruption's abort ends it as a signal does, and is waited for)
        await new Promise<void>((done) => o.signal.addEventListener("abort", () => done(), { once: true }))
        await new Promise((done) => setTimeout(done, 50))
        o.err(`shem-golem deploy: stopped by ${String(o.signal.reason)}, after the switch forward`)
        stoppedBy.push(String(o.signal.reason))
        return { ...base, code: 130, failure: { kind: "stopped", message: "stopped" } }
      }
    }
    throw new Error(`no scenario ${process.env.FAKE_DEPLOY}`)
  },
  // (deployments golem: FAKE_HISTORY picks the history, or how reading it fails)
  deployments: async (o) => {
    deployRuns.push({ args: [...o.args], cwd: o.cwd })
    const kind = process.env.FAKE_HISTORY ?? "two"
    if (kind !== "two") throw Object.assign(new Error(`${kind}: as the stand-in says`), { kind })
    return { environment: "E", current: 12, deployments: [
      { revision: 12, version: "0.0.2", hash: "h12", created: null, components: [{ name: "shemapp:main", revision: 7 }] },
      { revision: 11, version: null, hash: "h11", created: "2026-12-18T10:00:00Z", components: [{ name: "shemapp:main", revision: 6 }] }] }
  },
  // (rollback golem: FAKE_ROLLBACK picks how it ends; what it is asked goes to `rollbacks`)
  rollback: async (o) => {
    rollbacks.push({ args: [...o.args], cwd: o.cwd, to: o.to, skipAgentUpdates: o.skipAgentUpdates, ...(o.drainBound === undefined ? {} : { drainBound: o.drainBound }) })
    // (the current one named, its move finished: shem-golem's usage mistake, decision 674)
    if (o.to === 12) return { code: 2, failure: { kind: "mistake", message: "deployment 12 is the current one, and its move has finished" }, deployment: null, previous: null, agents: { moved: 0, skipped: false, failed: [] } }
    const target = { revision: o.to ?? 11, version: null, hash: "h11", created: "2026-12-18T10:00:00Z", components: [{ name: "shemapp:main", revision: 6 }] }
    const previous = { revision: 12, version: "0.0.2", hash: "h12", created: null, components: [{ name: "shemapp:main", revision: 7 }] }
    o.out(`shem-golem rollback: switching environment E from deployment 12 to ${target.revision}`)
    switch (process.env.FAKE_ROLLBACK ?? "moved") {
      case "moved":
        o.out("shem-golem update-agents: shemapp:main: 2 Shem agents off (2 above it) revision 6; 2 updates asked, 2 applied, 0 queued (applied as each wakes), in 5 ms")
        return { code: 0, failure: null, deployment: target, previous, agents: { moved: 2, skipped: o.skipAgentUpdates, failed: [] } }
      case "left": {
        const failed = [{ component: "shemapp:main", agent: "ShemCounter(\"a\")", reason: "replay failed: a reason" }]
        o.err('shem-golem update-agents: shemapp:main: failed, so it stays on its old code: ShemCounter("a"): replay failed: a reason')
        return { code: 1, failure: { kind: "agents-left", message: "some agents were not moved to the rolled-back code (above)" }, deployment: target, previous, agents: { moved: 1, skipped: false, failed } }
      }
      case "undecodable": {
        const undecodable = [{ component: "shemapp:main", agent: "ShemCounter(\"a\")", actor: "Counter", key: "a", reason: "ShemCounter: its state does not decode: a reason" }]
        o.err('shem-golem rollback: shemapp:main: ShemCounter("a") is not hosted: its state does not decode under the rolled-back code, so its calls answer Unavailable: a reason')
        return { code: 1, failure: { kind: "undecodable", message: "1 actor's state does not decode under the rolled-back code (above)" }, deployment: target, previous, agents: { moved: 2, skipped: false, failed: [], undecodable } }
      }
      case "refused":
        return { code: 1, failure: { kind: "failed", message: "PUT envs/E/current-deployment: 409 a reason" }, deployment: null, previous: null, agents: { moved: 0, skipped: false, failed: [] } }
      case "unreachable":
        return { code: 3, failure: { kind: "unreachable", message: "PUT envs/E/current-deployment: ECONNREFUSED" }, deployment: null, previous: null, agents: { moved: 0, skipped: false, failed: [] } }
    }
    throw new Error(`no rollback ${process.env.FAKE_ROLLBACK}`)
  }
}
const rollbacks: Array<{ args: ReadonlyArray<string>; cwd: string; to: number | undefined; skipAgentUpdates: boolean; drainBound?: number }> = []
const stoppedBy: Array<string> = []
/** The fake golem: its version (FAKE_GOLEM_VERSION), and a plan (JSON with --format json). */
const bin = join(work, "bin")
mkdirSync(bin)
writeFileSync(join(bin, "golem"), `#!/bin/sh
echo "$@" >> "$FAKE_GOLEM_LOG"
if [ "$1" = "--version" ]; then echo "golem \${FAKE_GOLEM_VERSION:-1.6.4}"; exit 0; fi
if [ "$1" = "--format" ]; then echo '{"components":[{"name":"shemapp:main","change":"update"}]}'; exit 0; fi
echo "Planned changes:"
echo "  shemapp:main: update"
exit 0
`)
chmodSync(join(bin, "golem"), 0o755)
const noGolem = join(work, "empty-bin")
mkdirSync(noGolem)

/** The local server's health check, standing in for Golem's. */
const health: Server = await new Promise((done) => { const s = createServer((_, res) => res.writeHead(200).end("ok")).listen(0, "127.0.0.1", () => done(s)) })
const healthUrl = `http://127.0.0.1:${(health.address() as { port: number }).port}`
const closed: Server = await new Promise((done) => { const s = createServer().listen(0, "127.0.0.1", () => done(s)) })
const closedUrl = `http://127.0.0.1:${(closed.address() as { port: number }).port}`
await new Promise((done) => closed.close(done))

/** The generator, standing in for shem-golem's (shem-golem's own tests cover it): what it is given goes to `generated`;
 *  it writes a generated golem.yaml, as the real one does, and FAKE_GENERATE=fail makes it refuse. */
const generated: Array<{ project: string; module?: string; entry?: string; actors?: ReadonlyArray<unknown>; component: string }> = []
const generator: GolemGenerator = {
  appNameOf: (name) => (name ?? "app").replace(/[^a-z0-9-]/g, ""),
  componentOf: (app) => `${app}:main`,
  golemYaml: (app) => GOLEM_YAML.replace("app: shemapp", `app: ${app}`).replace("shemapp:main:\n    dir: \"\"", `${app}:main:\n    dir: .shem/deploy/golem`),
  generate: async (o) => {
    if (process.env.FAKE_GENERATE === "fail") throw Object.assign(new Error("the module cannot be bundled for Golem: a reason"), { exitCode: 2 })
    generated.push(o)
    const dir = join(o.project, ".shem", "deploy", "golem")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "golem.yaml"), "manifestVersion: 1.6.0\nincludes:\n  - ../../../golem.yaml\n")
    return { dir, manifest: join(dir, "golem.yaml") }
  }
}

const golemLog = join(work, "golem.log")
const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_GOLEM_LOG: golemLog, GOLEM_BUILTIN_LOCAL_URL: healthUrl }
const golemCalls = () => { try { return readFileSync(golemLog, "utf8").trim().split("\n").filter((l) => l !== "") } catch { return [] } }

const deploy = async (args: ReadonlyArray<string>, options: Omit<CaptureOptions, "env"> & { scenario?: string; cwd?: string; env?: Record<string, string | undefined>; library?: "default" | "old"; interruptAfter?: number; command?: ReadonlyArray<string> } = {}) => {
  deployRuns.length = 0
  writeFileSync(golemLog, "")
  generated.length = 0
  const saved = { ...process.env }
  Object.assign(process.env, env, { FAKE_DEPLOY: options.scenario ?? "held" })
  for (const [k, v] of Object.entries(options.env ?? {})) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  const before = process.cwd()
  process.chdir(options.cwd ?? project)
  const { env: _vars, interruptAfter, command = ["deploy", "golem"], library: _library, ...capture } = options
  // (interrupted after `interruptAfter` ms: code -1)
  const run = interruptAfter === undefined ? captured([...command, ...args], capture)
    : captured([...command, ...args], capture).pipe(Effect.timeoutOption(interruptAfter), Effect.map(Option.getOrElse((): Captured => ({ code: -1, out: [], err: [] }))))
  const withGenerator = run.pipe(Effect.provideService(GolemGenerators, async () => generator))
  rollbacks.length = 0
  const { deployments: _history, rollback: _rollback, ...older } = deployer
  const got = await Effect.runPromise(options.library === "default" ? withGenerator
    : withGenerator.pipe(Effect.provideService(GolemDeployers, async () => options.library === "old" ? older : deployer)))
    .finally(() => { process.chdir(before); for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved) })
  return { ...got, runs: [...deployRuns], golem: golemCalls(), generated: [...generated], rollbacks: [...rollbacks] }
}
const expect = (got: Captured, code: number, what: string) =>
  assert.equal(got.code, code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
/** A usage mistake: exit 2, nothing on stdout, one `shem:` line on stderr naming the cause, and nothing deployed. */
const usage = (got: Captured & { runs: ReadonlyArray<unknown> }, err: RegExp, what: string) => {
  expect(got, 2, what)
  assert.deepEqual(got.out, [], `${what}: nothing on stdout`)
  assert.equal(got.err.length, 1, `${what}: one line on stderr: ${JSON.stringify(got.err)}`)
  assert.match(got.err[0]!, err, `${what}: stderr`)
  assert.deepEqual(got.runs, [], `${what}: the deploy not run`)
}
const URL_LOCAL = "http://shem.localhost:9006/shem"

// ---------------------------------------------------------------- GD1 refusals (criterion 8)
usage(await deploy(["-L", "-C", "--yes"]), /^shem: -L, -C and -E each pick Golem's environment: give one \(-L, -C given\)$/, "-L with -C")
usage(await deploy(["-L", "-E", "staging", "--yes"]), /^shem: -L, -C and -E each pick Golem's environment: give one \(-L, -E given\)$/, "-L with -E")
usage(await deploy(["-L", "--plan", "--skip-agent-updates"]), /^shem: --plan moves no agents, so --skip-agent-updates has nothing to skip: give one of them$/, "--plan with --skip-agent-updates")
usage(await deploy(["-L"]), /^shem: deploy golem deploys to Golem: give --yes to deploy \(off a terminal there is no prompt\)$/, "off a terminal without --yes")
usage(await deploy(["-L", "--yes", "--url", "https://x.example"]), /^shem: deploy calls no application, so it takes no --url/, "--url")
usage(await deploy(["-L", "--yes", "-H", "A: b"]), /^shem: deploy calls no application, so it takes no --header$/, "-H")
usage(await deploy(["-L", "--yes", "--provider", "memory"]), /^shem: deploy golem runs the application on golem's own provider, so it takes no --provider$/, "--provider")
usage(await deploy(["-L", "--yes", "--entry", "main.ts"]), /^shem: --entry deploys your entry as the component generated in \.shem\/deploy\/golem, and .*golem\.yaml names no component with that dir: add one \(dir: \.shem\/deploy\/golem, templates: effect\)/, "--entry with a golem.yaml that names no generated component")
usage(await deploy(["-L", "--yes", "--entry", "main.ts", "--app", withoutProvider]), /^shem: --entry and --app are two sources of the component: give one/, "--entry with --app")
usage(await deploy(["-L", "--yes", "--app", withProvider]), /^shem: this module's Layer includes its provider; leave it out, Cli\.app\(definitions, implementations\), so the Golem component supplies its own$/, "a module with its provider")
const bare = projectOf("bare", { "package.json": JSON.stringify({ name: "bare" }) })
usage(await deploy(["-L", "--yes"], { cwd: bare }), /^shem: deploy golem generates the component from the application's module, and none is found \(.*\): give --app <module> or --entry <file>, or write a golem\.yaml whose components you deploy$/, "no module, no golem.yaml")
assert.ok(!existsSync(join(bare, "golem.yaml")), "no golem.yaml written")
const twice = projectOf("twice", { "package.json": JSON.stringify({ name: "t" }), "golem.yaml": GOLEM_YAML.replace('dir: ""', "dir: .shem/deploy/golem") + "  shemapp:other:\n    dir: ./.shem/deploy/golem/\n" })
usage(await deploy(["-L", "--yes", "--app", withoutProvider], { cwd: twice }), /^shem: .*golem\.yaml names \.shem\/deploy\/golem as the folder of more than one component \(shemapp:main, shemapp:other\)/, "two generated components")
const genNoModule = projectOf("gen-no-module", { "package.json": JSON.stringify({ name: "g" }), "golem.yaml": GOLEM_YAML.replace('dir: ""', "dir: .shem/deploy/golem") })
usage(await deploy(["-L", "--yes"], { cwd: genNoModule }), /^shem: .*golem\.yaml's component shemapp:main is generated from the application's module, and none is found \(.*\): give --app <module> or --entry <file>$/, "a generated component, no module")
usage(await deploy(["-L", "--yes", "--app", withoutProvider], { cwd: genNoModule, env: { FAKE_GENERATE: "fail" } }).then((g) => ({ ...g, err: g.err.filter((l) => !l.startsWith("shem: generating")) })),
  /^shem: the module cannot be bundled for Golem: a reason$/, "a module the generator refuses")
const noRouter = projectOf("no-router", { "package.json": JSON.stringify({ name: "n" }), "golem.yaml": GOLEM_YAML.replace(/ShemHttp/g, "MyApi") })
usage(await deploy(["-L", "--yes"], { cwd: noRouter }), /^shem: .*golem\.yaml serves no Shem router: add the agent ShemHttp to an HTTP API deployment/, "a golem.yaml without the router")
usage(await deploy(["-E", "staging", "--yes"]), /^shem: golem\.yaml has no environment "staging": it has local, cloud$/, "an environment golem.yaml lacks")
const noCloudRouter = projectOf("no-cloud-router", { "package.json": JSON.stringify({ name: "n" }), "golem.yaml": GOLEM_YAML.replace(/ {4}cloud:\n {6}- subdomain: shemapp\n {8}agents:\n {10}ShemHttp: \{\}\n/, "") })
usage(await deploy(["-C", "--yes"], { cwd: noCloudRouter }), /^shem: golem\.yaml has no HTTP API deployment for the cloud environment that serves Shem's router: add one under httpApi\.deployments\.cloud with the agent ShemHttp$/, "no router deployment in the environment")
usage(await deploy(["-L", "--yes"], { env: { PATH: noGolem } }), /^shem: the golem CLI is not installed: deploy golem runs golem deploy \(install it: https:\/\/learn\.golem\.cloud\/quickstart\)$/, "golem missing")
usage(await deploy(["-L", "--yes"], { env: { FAKE_GOLEM_VERSION: "1.5.2" } }), /^shem: golem 1\.5\.2 is not supported: deploy golem needs Golem 1\.6 \(install it: /, "an unsupported golem")
const noPackage = await deploy(["-L", "--yes"], { library: "default" })
usage(noPackage, /^shem: the shem-golem package is not installed in the project: deploy golem runs its deploy \(npm install shem-golem\)$/, "shem-golem not installed")
ok("GD1 deploy golem refuses, each with one shem: line and exit 2 and nothing deployed: -L with -C or -E, --plan with --skip-agent-updates, off a terminal without --yes, --url, -H, --provider, --entry with no generated component and --entry with --app, a module with its provider, no golem.yaml and no module (none written), a golem.yaml without the router, two components in .shem/deploy/golem, a generated component with no module, a module the generator refuses, an unknown environment or one without the router's deployment, golem missing or unsupported, shem-golem not installed")

// ---------------------------------------------------------------- GD2 the question, and --yes
const asked = await deploy(["-L"], { stdinIsTTY: true, stdin: "y\n" })
expect(asked, 0, "on a terminal, answered y")
assert.ok(asked.err.includes(`deploy shemapp (${join(project, "golem.yaml")}) to Golem's local environment? [y/N]`), "the question names the app, golem.yaml and the environment")
assert.equal(asked.runs.length, 1)
const declined = await deploy(["-L"], { stdinIsTTY: true, stdin: "n\n" })
expect(declined, 2, "answered n")
assert.deepEqual([declined.out, declined.err.at(-1), declined.runs], [[], "shem: not confirmed: nothing deployed", []])
const yes = await deploy(["-L", "--yes"], { stdinIsTTY: true })
assert.ok(!yes.err.some((l) => l.endsWith("[y/N]")), "--yes: no question")
ok("GD2 on a terminal deploy golem asks (app, golem.yaml, environment) and only y deploys; --yes skips the question")

// ---------------------------------------------------------------- GD3 a deploy: the script, stdout, the report (criteria 1, 2, 10)
const plain = await deploy(["-L", "--yes"])
expect(plain, 0, "deploy -L")
assert.deepEqual(plain.out, [URL_LOCAL], "the router's URL alone on stdout")
assert.deepEqual(plain.runs, [{ args: ["-L"], cwd: project }], "shem-golem's deploy called in the project with -L (as npm run deploy -- -L)")
assert.ok(plain.err.includes("Deploying shemapp (Golem's own output)") && plain.err.includes("shem-golem deploy: deployment 12 is current, its new revisions loaded before it"),
  "the deploy's and Golem's lines passed through on stderr")
assert.ok(plain.err.some((l) => /^shem: deploying to the local environment with shem-golem's deploy \(golem deploy -L\): it holds traffic/.test(l)), "the step, as a shem: line")
assert.ok(plain.err.includes("shem: note: loading a new revision can take minutes on Golem 1.6 (on macOS): the deploy waits for it, its steps below"), "says the wait")
const json = await deploy(["-L", "--yes", "--json"])
expect(json, 0, "--json")
assert.equal(json.out.length, 1)
assert.deepEqual(JSON.parse(json.out[0]!), { provider: "golem", environment: "local", url: URL_LOCAL, deployment: 12, components: [{ name: "shemapp:main", revision: 7 }],
  agents: { moved: 41, skipped: false, failed: [] }, held: true })
const none = await deploy(["--yes"])
assert.deepEqual([none.code, none.out, none.runs.map((r) => r.args)], [0, [URL_LOCAL], [[]]], "no environment flag: golem.yaml's first (Golem's default), nothing passed")
const defaulted = projectOf("default-env", { "package.json": JSON.stringify({ name: "d" }), "golem.yaml": GOLEM_YAML.replace("  cloud:\n    server: cloud\n", "  cloud:\n    default: true\n    server: cloud\n") })
assert.deepEqual((await deploy(["--yes"], { cwd: defaulted, env: { SHEM_GOLEM_API_URL: "u", SHEM_GOLEM_API_TOKEN: "t" } })).out, ["https://shemapp.apps.golem.cloud/shem"], "default: true picks the environment")
ok("GD3 deploy golem calls shem-golem's deploy library in the project with the environment's flag, passes its and Golem's lines to stderr, prints the router's URL alone; --json one object (environment, url, deployment, components, agents moved, held) valid against its schema")

// ---------------------------------------------------------------- GD4 the fallback, and --skip-agent-updates (criterion 4)
const fallback = JSON.parse((await deploy(["-L", "--yes", "--json"], { scenario: "fallback" })).out[0]!)
assert.deepEqual([fallback.held, fallback.window, fallback.deployment], [false, 4, 12], "the switch back: held false, its window, the deployment")
const skipped = await deploy(["-L", "--yes", "--json", "--skip-agent-updates"])
expect(skipped, 0, "--skip-agent-updates")
assert.deepEqual(skipped.runs.map((r) => [r.args, r.skip]), [[["-L"], true]], "passed to the deploy")
assert.ok(skipped.err.some((l) => l.includes("agent updates skipped")), "says agent updates skipped on stderr")
assert.deepEqual(JSON.parse(skipped.out[0]!).agents, { moved: 0, skipped: true, failed: [] })
ok("GD4 the switch-back fallback reads as held false with its window; --skip-agent-updates goes to the deploy, says agent updates skipped on stderr, and --json has skipped true")

// ---------------------------------------------------------------- GD5 agents left behind (criterion 6)
for (const scenario of ["refused", "refused-ok"]) {
  const got = await deploy(["-L", "--yes", "--json"], { scenario })
  expect(got, 1, `${scenario}: an agent left behind`)
  const o = JSON.parse(got.out[0]!)
  assert.deepEqual(o.agents.failed, [
    { component: "shemapp:main", agent: "ShemCounter(\"a\")", reason: "POST components/c1/workers/ShemCounter(%22a%22)/update: 409 refused by the proxy" },
    { component: "shemapp:main", agent: "ShemDesk(\"b\")", reason: "replay failed: a reason" }], `${scenario}: agents.failed`)
  assert.ok(got.err.includes(JSON.stringify({ shem: "left on its old code: shemapp:main ShemCounter(\"a\"): POST components/c1/workers/ShemCounter(%22a%22)/update: 409 refused by the proxy", kind: "failed" })), `${scenario}: named on stderr`)
  assert.ok(got.err.at(-1)!.includes("the deployment is current, but 2 Shem agents were not moved to the new code"), `${scenario}: the last line`)
}
const text = await deploy(["-L", "--yes"], { scenario: "refused" })
assert.deepEqual([text.code, text.out], [1, [URL_LOCAL]], "the URL still printed: the deployment is current")
ok("GD5 an agent whose update Golem refused or failed makes the deploy exit 1 (whether shem-golem's deploy ends with 1 or 0), each named with its reason on stderr and in agents.failed; the URL still printed")

// ---------------------------------------------------------------- GD6 the exit codes (criteria 7, 9)
const failing = async (scenario: string, code: number, last: string | RegExp) => {
  const got = await deploy(["-L", "--yes"], { scenario })
  expect(got, code, scenario)
  assert.deepEqual(got.out, [], `${scenario}: nothing on stdout`)
  if (typeof last === "string") assert.equal(got.err.at(-1), last, `${scenario}: the last line`); else assert.match(got.err.at(-1)!, last, `${scenario}: the last line`)
}
await failing("noload", 1, "shem: the earlier deployment is still current: switch to the new one with golem deploy --revision 12 -Y -L")
await failing("unreachable", 3, "shem: the Golem server was not reached: start the local one with golem server run, or check the environment's server")
await failing("unauthorized", 4, "shem: Golem refused the credentials: sign in with the profile the environment uses (golem profile), or check its token")
await failing("broken", 1, "shem: shem-golem's deploy failed (exit 1): its reason is above")
await failing("stopped", 130, "shem: stopped: the deploy said above which deployment is current")
await failing("didnotstart", 3, "shem: the application did not start on Golem: shemapp:main: the Layer failed: boom (the earlier deployment is still current; golem deploy --revision 12 -Y -L switches to the new one)")
const down = await deploy(["-L", "--yes"], { env: { GOLEM_BUILTIN_LOCAL_URL: closedUrl } })
expect(down, 3, "no local server")
assert.deepEqual([down.out, down.err, down.runs], [[], [`shem: no Golem server answers at ${closedUrl}: start the local one with golem server run`], []], "said before anything runs")
// (interrupted, the command stops the deploy as a SIGINT stops npm run deploy, and waits for it to end: the deploy has
// ended, its stop noted, by the time the interrupted command returns)
const cut = await deploy(["-L", "--yes"], { scenario: "wait", interruptAfter: 300 })
assert.equal(cut.code, -1, "the command was interrupted")
assert.deepEqual(stoppedBy, ["SIGINT"], "the deploy stopped with SIGINT, and its end waited for")
ok("GD6 exit codes: 1 a revision not loaded (the golem deploy --revision command said) or another failure, 3 no local server answering (before anything runs), Golem not reached or an application that did not start (its initialization failed: the earlier deployment kept, the switch-forward command said), 4 credentials refused, 130 stopped; an interrupted command stops the deploy and waits for its end")

// ---------------------------------------------------------------- GD7 --plan (criterion 5)
const plan = await deploy(["-L", "--plan"])
expect(plan, 0, "--plan, off a terminal, without --yes: never asks")
assert.deepEqual(plan.runs, [], "shem-golem's deploy not run: nothing uploaded, switched or moved")
assert.deepEqual(plan.golem, ["--version", "deploy --plan -L"], "golem deploy --plan -L")
assert.deepEqual(plan.out, ["Planned changes:", "  shemapp:main: update"], "Golem's plan as Golem prints it, on stdout")
const planJson = await deploy(["-L", "--plan", "--json"])
assert.deepEqual(planJson.golem.at(-1), "--format json deploy --plan -L")
assert.deepEqual(JSON.parse(planJson.out[0]!), { provider: "golem", plan: { components: [{ name: "shemapp:main", change: "update" }] } })
ok("GD7 --plan runs golem deploy --plan (with --format json for --json), never asks, prints Golem's plan (or {provider, plan}) and runs no deploy")

// ---------------------------------------------------------------- GD8 environments, --target
const cloud = await deploy(["-C", "--yes"], { env: { GOLEM_BUILTIN_LOCAL_URL: closedUrl, SHEM_GOLEM_API_URL: undefined, SHEM_GOLEM_API_TOKEN: undefined } })
expect(cloud, 0, "-C: no local server needed")
assert.deepEqual([cloud.out, cloud.runs.map((r) => r.args)], [["https://shemapp.apps.golem.cloud/shem"], [["-C"]]])
assert.ok(cloud.err.some((l) => l.startsWith("shem: note: SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN are not both set")), "the cloud token said, when not set")
const ported = projectOf("ported", { "package.json": JSON.stringify({ name: "p" }), "golem.yaml": GOLEM_YAML.replace("app: shemapp\n", "app: shemapp\n\nincludes:\n  - \"golem-server-ports*.yaml\"\n"),
  "golem-server-ports.yaml": JSON.stringify({ manifestVersion: "1.6.0", localServer: { customRequestPort: 41234, mcpPort: 41235 } }) + "\n" })
assert.deepEqual((await deploy(["-L", "--yes"], { cwd: ported })).out, ["http://shem.localhost:41234/shem"], "a throwaway server's HTTP port, from golem.yaml's includes")
const recorded = await deploy(["-L", "--yes", "--target", "dev"])
expect(recorded, 0, "--target dev")
assert.deepEqual(JSON.parse(readFileSync(join(project, "shem.json"), "utf8")), { targets: { dev: { url: URL_LOCAL, provider: "golem" } } }, "the URL and provider golem recorded")
assert.ok(recorded.err.includes(`shem: recorded in target "dev" (${join(project, "shem.json")})`))
await deploy(["-L", "--plan", "--target", "plan"])
assert.ok(!("plan" in JSON.parse(readFileSync(join(project, "shem.json"), "utf8")).targets), "--plan records nothing")
const leftTarget = await deploy(["-L", "--yes", "--target", "broken"], { scenario: "broken" })
expect(leftTarget, 1, "a failed deploy")
assert.ok(!("broken" in JSON.parse(readFileSync(join(project, "shem.json"), "utf8")).targets), "a failed deploy records nothing")
ok("GD8 -C deploys to the cloud environment (its URL from the subdomain, no local server, the REST API token said when unset); a throwaway server's port read from golem.yaml's includes; --target records the URL and provider golem, --plan and a failed deploy nothing")

// ---------------------------------------------------------------- GD9 golem.yaml's reader
const shemGolem = manifestOf(readFileSync(join(root, "..", "shem-golem", "golem.yaml"), "utf8"))
assert.deepEqual([shemGolem.app, shemGolem.environments.map((e) => `${e.name}:${e.server}`), servesRouter(shemGolem), shemGolem.includes],
  ["shemgolem", ["local:local", "cloud:cloud"], true, ["golem-server-ports*.yaml"]], "shem-golem's own golem.yaml")
const local = environmentOf(shemGolem, "local")
assert.ok(typeof local !== "string")
assert.deepEqual(routerUrlOf(shemGolem, local), { url: URL_LOCAL })
assert.deepEqual(readYaml("a:\n  - x: 1\n    y: [1, \"two\", {z: true}]\n  - plain # a comment\nb: |\n  one\n  two\nc: 'it''s'\nd:\n- e\n"),
  { a: [{ x: 1, y: [1, "two", { z: true }] }, "plain"], b: "one\ntwo", c: "it's", d: ["e"] })
ok("GD9 golem.yaml's reader: shem-golem's own manifest (app, environments, the router, includes, the router's URL), and the YAML forms it uses")

// ---------------------------------------------------------------- GD10 the generated component (criteria 1, 11)
const fresh = projectOf("fresh", { "package.json": JSON.stringify({ name: "fresh-app", shem: { app: withoutProvider } }) })
const first = await deploy(["-L", "--yes"], { cwd: fresh })
expect(first, 0, "a module, no golem.yaml")
const written = readFileSync(join(fresh, "golem.yaml"), "utf8")
assert.match(written, /^app: fresh-app$/m, "golem.yaml written, its app named from package.json")
assert.ok(first.err.includes(`shem: wrote ${join(fresh, "golem.yaml")} (once: it is yours from now on, and deploy golem only reads it)`), "says it wrote golem.yaml, once")
assert.deepEqual(first.generated.map((g) => [g.project, g.module, g.entry, g.component]), [[fresh, withoutProvider, undefined, "fresh-app:main"]], "the component generated from the module")
assert.ok((first.generated[0]!.actors ?? []).length > 0, "the module's actors collected for the cards")
const gen = join(fresh, ".shem", "deploy", "golem")
assert.deepEqual(first.runs, [{ args: ["-A", join(gen, "golem.yaml"), "-L"], cwd: gen }], "shem-golem's deploy run in .shem/deploy/golem with -A its golem.yaml")
assert.ok(first.err.some((l) => l.startsWith("shem: generating the component fresh-app:main from ")), "the step said")
writeFileSync(join(fresh, "golem.yaml"), written + "# edited\n")
const again = await deploy(["-L", "--yes"], { cwd: fresh })
expect(again, 0, "the second deploy")
assert.ok(readFileSync(join(fresh, "golem.yaml"), "utf8").endsWith("# edited\n"), "golem.yaml left as the user has it")
assert.ok(!again.err.some((l) => l.startsWith("shem: wrote ")), "not written again")
assert.equal(again.generated.length, 1, "the component generated again")
const planned = await deploy(["-L", "--plan"], { cwd: fresh })
expect(planned, 0, "--plan of a generated component")
assert.deepEqual(planned.golem, ["--version", `deploy --plan -A ${join(gen, "golem.yaml")} -L`], "golem deploy --plan with -A the generated golem.yaml")
const entry = join(fresh, "my-entry.ts")
writeFileSync(entry, "export {}\n")
const entered = await deploy(["-L", "--yes", "--entry", "my-entry.ts"], { cwd: fresh })
expect(entered, 0, "--entry")
assert.deepEqual(entered.generated.map((g) => [g.module, g.entry, (g.actors ?? []).length]), [[undefined, "my-entry.ts", 0]], "the entry given to the generator, no actors")
assert.ok(entered.err.includes("shem: note: with --entry no permission cards are generated: your entry's agents get Golem's default cards"), "the cards note")
const declared = await deploy(["-L", "--yes", "--app", withoutProvider])
assert.deepEqual([declared.code, declared.generated, declared.runs.map((r) => r.cwd)], [0, [], [project]], "a golem.yaml whose components are the user's: nothing generated, deployed from the project")
ok("GD10 with a module and no golem.yaml, deploy golem writes golem.yaml once (never again, edits kept), generates the component into .shem/deploy/golem (the module's actors for the cards) on every deploy, and deploys it (-A its golem.yaml, in that folder), --plan included; --entry gives the generator the entry; a golem.yaml whose components are the user's generates nothing")

// ---------------------------------------------------------------- GD11 deployments golem (ticket 77, criterion 1)
const listing = (args: ReadonlyArray<string>, options: Parameters<typeof deploy>[1] = {}) => deploy(args, { ...options, command: ["deployments", "golem"] })
const lines = await listing(["-L"])
expect(lines, 0, "deployments golem -L")
assert.deepEqual(lines.out, ["  12  -  current  0.0.2", "  11  2026-12-18T10:00:00Z"], "one line each, newest first, the current one marked, its version label")
assert.deepEqual(lines.runs, [{ args: ["-L"], cwd: project }], "the library asked for -L's environment, in the project")
const listedJson = await listing(["-L", "--json"])
assert.deepEqual(JSON.parse(listedJson.out[0]!), [
  { id: "12", created: null, current: true, message: "0.0.2", revisions: [{ name: "shemapp:main", revision: 7 }] },
  { id: "11", created: "2026-12-18T10:00:00Z", current: false, message: null, revisions: [{ name: "shemapp:main", revision: 6 }] }], "--json: valid against its schema (the capture checks it)")
const generatedRoot = projectOf("listed-generated", { "package.json": JSON.stringify({ name: "g" }), "golem.yaml": GOLEM_YAML.replace('dir: ""', "dir: .shem/deploy/golem") })
mkdirSync(join(generatedRoot, ".shem", "deploy", "golem"), { recursive: true })
writeFileSync(join(generatedRoot, ".shem", "deploy", "golem", "golem.yaml"), "manifestVersion: 1.6.0\n")
assert.deepEqual((await listing(["-L"], { cwd: generatedRoot })).runs, [{ args: ["-A", join(generatedRoot, ".shem", "deploy", "golem", "golem.yaml"), "-L"], cwd: join(generatedRoot, ".shem", "deploy", "golem") }],
  "a generated component: its application, rooted in .shem/deploy/golem, as deploy golem deploys it")
const empty = await listing(["-L", "--json"], { env: { FAKE_HISTORY: "none" } })
assert.deepEqual([empty.code, empty.out, empty.err.some((l) => l.includes("note: nothing is deployed in Golem's local environment yet"))], [0, ["[]"], true], "nothing deployed: [] and a note")
for (const [kind, code] of [["unreachable", 3], ["unauthorized", 4], ["failed", 1]] as const) {
  const got = await listing(["-L"], { env: { FAKE_HISTORY: kind } })
  expect(got, code, `deployments golem, ${kind}`)
  assert.deepEqual(got.out, [], `${kind}: nothing on stdout`)
}
usage(await listing(["-L", "-C"]), /^shem: -L, -C and -E each pick Golem's environment: give one \(-L, -C given\)$/, "deployments golem -L with -C")
usage(await listing(["-L", "--url", "https://x.example"]), /^shem: deployments golem calls no application, so it takes no --url/, "deployments golem --url")
usage(await listing(["-L", "--app", withoutProvider]), /^shem: deployments golem reads no module, so it takes no --app: golem\.yaml names the application$/, "deployments golem --app")
usage(await listing(["-L"], { cwd: bare }), /^shem: deployments golem reads the environment from golem\.yaml, and .* has none \(shem deploy golem writes it\)$/, "no golem.yaml")
usage(await listing(["-L"], { library: "old" }), /^shem: the project's shem-golem is older than this shem and lists no deployments: update it/, "an older shem-golem")
const downListing = await listing(["-L"], { env: { GOLEM_BUILTIN_LOCAL_URL: closedUrl } })
assert.deepEqual([downListing.code, downListing.runs], [3, []], "no local server: exit 3 before anything is asked")
ok("GD11 deployments golem lists the environment's deployments newest first (its revision, when Golem says it, current, its version label; --json with each component's revision, valid against its schema), reads a generated component's application where deploy golem roots it, says when nothing is deployed, exits 3 Golem not reached (or no local server), 4 credentials refused, 1 another failure, and 2 for its usage mistakes")

// ---------------------------------------------------------------- GD13 an unsupported SDK (ticket 108)
const sdk = await deploy(["-L", "--yes", "--json"], { scenario: "sdk" })
expect(sdk, 2, "the build left an SDK this Shem does not support")
assert.deepEqual(sdk.out, [], "nothing on stdout")
assert.ok(sdk.err.some((l) => /^shem: the build left @golemcloud\/effect-golem 9\.9\.9 installed, and this Shem supports 2\.0\.5/.test(l) || l.includes('"the build left @golemcloud/effect-golem 9.9.9 installed')), `named on stderr: ${JSON.stringify(sdk.err)}`)
ok("GD13 deploy golem whose build left a Golem Effect SDK this Shem does not support exits 2, naming the version and the supported one, and prints nothing on stdout")

// ---------------------------------------------------------------- GD14 decision 670's gate: its default, its drain
const noDefault = await deploy(["-L", "--yes"], { scenario: "gate-default" })
expect(noDefault, 2, "an environment with no default for the gate's secret")
assert.ok(noDefault.err.some((l) => l.includes("no default for Shem's deploy gate")), `named on stderr: ${JSON.stringify(noDefault.err)}`)
const drained = await deploy(["-L", "--yes", "--drain-bound", "300"], { scenario: "drain" })
expect(drained, 1, "a drain unfinished at its bound")
assert.equal(drained.runs.at(-1)?.drainBound, 300_000, "--drain-bound passed on, in ms")
assert.ok(drained.err.some((l) => /still in flight: shemapp:main: ShemCounter\("a"\) \(Running\), for at least 120 s/.test(l)) && drained.err.some((l) => l.includes("longer --drain-bound")), `the agent in flight and what to do named: ${JSON.stringify(drained.err)}`)
expect(await deploy(["-L", "--plan", "--drain-bound", "30"]), 2, "--plan with --drain-bound")
expect(await deploy(["-L", "--yes", "--drain-bound", "0"]), 2, "--drain-bound 0")
ok("GD14 deploy golem's gate (decision 670): an environment whose golem.yaml has no default for the gate's secret exits 2, named; --drain-bound goes to the deploy in ms (--plan with it, or 0, a usage mistake); a drain unfinished at its bound exits 1, the agent still in flight and the longer --drain-bound said")

// ---------------------------------------------------------------- GD12 rollback golem (ticket 77, criteria 2, 4, 5, 7)
const rollingBack = (args: ReadonlyArray<string>, options: Parameters<typeof deploy>[1] = {}) => deploy(args, { ...options, command: ["rollback", "golem"] })
const back = await rollingBack(["-L", "--yes"])
expect(back, 0, "rollback golem -L --yes")
assert.deepEqual(back.rollbacks, [{ args: ["-L"], cwd: project, to: 11, skipAgentUpdates: false }], "the library asked to make 11 current (the one before the current) and move the agents")
assert.deepEqual(JSON.parse(back.out[0]!), { id: "11", created: "2026-12-18T10:00:00Z", current: true, message: null, revisions: [{ name: "shemapp:main", revision: 6 }], agents: { moved: 2, skipped: false, failed: [], undecodable: [] } },
  "stdout: the deployment now current, with the agents moved (valid against its schema: the capture checks it)")
assert.ok(back.err.some((l) => l.startsWith("shem-golem rollback: switching environment E from deployment 12 to 11")), "the library's lines on stderr")
assert.ok(back.err.some((l) => l.includes("state is not rolled back")), "the state note")
const named = await rollingBack(["11", "-L", "--yes", "--skip-agent-updates"])
assert.deepEqual([named.code, named.rollbacks[0]?.to, named.rollbacks[0]?.skipAgentUpdates, JSON.parse(named.out[0]!).agents.skipped], [0, 11, true, true], "<to> named, --skip-agent-updates passed on")
const dry = await rollingBack(["-L", "--dry-run"])
assert.deepEqual([dry.code, dry.rollbacks, JSON.parse(dry.out[0]!)], [0, [], { id: "11", created: "2026-12-18T10:00:00Z", current: false, message: null, revisions: [{ name: "shemapp:main", revision: 6 }], dryRun: true }], "--dry-run: the target with dryRun, nothing rolled back")
const left = await rollingBack(["-L", "--yes"], { env: { FAKE_ROLLBACK: "left" } })
expect(left, 1, "an agent left")
assert.deepEqual(JSON.parse(left.out[0]!).agents.failed, [{ component: "shemapp:main", agent: "ShemCounter(\"a\")", reason: "replay failed: a reason" }], "the agent left, in agents.failed")
assert.ok(left.err.includes('shem: left on its revision: shemapp:main ShemCounter("a"): replay failed: a reason'), "named on stderr")
const undecodable = await rollingBack(["-L", "--yes"], { env: { FAKE_ROLLBACK: "undecodable" } })
expect(undecodable, 1, "an actor whose state the rolled-back code cannot read")
assert.deepEqual(JSON.parse(undecodable.out[0]!).agents.undecodable, [{ component: "shemapp:main", agent: "ShemCounter(\"a\")", actor: "Counter", key: "a", reason: "ShemCounter: its state does not decode: a reason" }], "named in agents.undecodable")
assert.ok(undecodable.err.includes('shem: not hosted: the rolled-back code cannot read Counter "a"\'s state, so its calls answer Unavailable: ShemCounter: its state does not decode: a reason'), "named on stderr")
assert.ok(undecodable.err.includes("shem: deployment 11 is current, but 1 actor's state does not decode under it (above)"), "the summary line")
for (const [kind, code] of [["refused", 1], ["unreachable", 3]] as const) {
  const got = await rollingBack(["-L", "--yes"], { env: { FAKE_ROLLBACK: kind } })
  expect(got, code, `rollback golem, ${kind}`)
  assert.deepEqual(got.out, [], `${kind}: nothing on stdout`)
}
const mistaken = async (args: ReadonlyArray<string>, err: RegExp, what: string, options: Parameters<typeof deploy>[1] = {}) => {
  const got = await rollingBack(args, options)
  expect(got, 2, what)
  assert.deepEqual([got.out, got.rollbacks], [[], []], `${what}: nothing on stdout, nothing rolled back`)
  assert.ok(got.err.some((l) => err.test(l)), `${what}: ${JSON.stringify(got.err)}`)
}
await mistaken(["9", "-L", "--yes"], /^shem: "9" names no deployment of the environment: it has 12, 11/, "<to> names no deployment")
// (the current one named: passed on, shem-golem finishing a move a dead rollback left, else its usage mistake)
const currentNamed = await rollingBack(["12", "-L", "--yes"])
assert.deepEqual([currentNamed.code, currentNamed.out, currentNamed.rollbacks.map((r) => r.to)], [2, [], [12]], "<to> the current one: passed on")
assert.ok(currentNamed.err.includes("shem: deployment 12 is the current one, and its move has finished"), JSON.stringify(currentNamed.err))
const bounded = await rollingBack(["-L", "--yes", "--drain-bound", "300"])
assert.equal(bounded.rollbacks.at(-1)?.drainBound, 300_000, "--drain-bound passed on, in ms")
await mistaken(["-L", "--yes", "--drain-bound", "0"], /^shem: --drain-bound takes a number of seconds, more than 0 \(0 given\)$/, "--drain-bound 0")
await mistaken(["-L"], /^shem: rollback golem changes what serves traffic: give --yes to roll back/, "off a terminal without --yes")
await mistaken(["-L", "--yes", "--url", "https://x.example"], /^shem: rollback golem calls no application, so it takes no --url/, "--url")
await mistaken(["-L", "--yes"], /^shem: nothing is deployed in Golem's local environment, so there is nothing to roll back/, "nothing deployed", { env: { FAKE_HISTORY: "none" } })
await mistaken(["-L", "--yes"], /^shem: the project's shem-golem is older than this shem and cannot roll back/, "an older shem-golem", { library: "old" })
const downBack = await rollingBack(["-L", "--yes"], { env: { GOLEM_BUILTIN_LOCAL_URL: closedUrl } })
assert.deepEqual([downBack.code, downBack.rollbacks], [3, []], "no local server: exit 3 before anything is asked")
ok("GD12 rollback golem makes the deployment before the current (or <to>) current through shem-golem's rollback, prints it with Shem's agents moved (--skip-agent-updates passed on), --dry-run changes nothing and prints it with dryRun, an agent left exits 1 naming it, an actor whose state the rolled-back code cannot read exits 1 naming it on stderr and in agents.undecodable (criterion 3), Golem refusing exits 1 and unreached 3, --drain-bound is passed on in ms (decision 674), the current one named is passed on (shem-golem finishes a move a dead rollback left, else refuses it), and its usage mistakes exit 2")

health.close()
