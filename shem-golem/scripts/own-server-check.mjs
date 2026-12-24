// Only ever a throwaway server (the coordinator's ruling on ticket 32's merge, 2026-12-17: John's other sessions run
// their own Golem server on the default ports, 9881, 9006 and 9007, and a check that fell back to them would deploy
// into it, or make and delete agents there). Checked without a server (test.sh's setup part):
//   1. every script that runs the Golem CLI imports scripts/env.mjs, which on import refuses a server variable naming
//      a default port and gives an unset GOLEM_BUILTIN_LOCAL_URL (the CLI's `-L` profile) NO_SERVER, a dead URL, so
//      no CLI it runs falls back to 9881. Exempt, each for its reason: golem-server.mjs (it starts the server and
//      sets the variables), parallel.mjs (it runs golem-server.mjs), deploy.mjs and update-agents.mjs (a developer's
//      `npm run deploy` to their own localhost:9881 is supported: deploy-server.mjs rules there, 4);
//   2. every child given an environment of its own (an `env: {` literal without `...process.env`) is given
//      GOLEM_BUILTIN_LOCAL_URL, so a Golem CLI under it has no default to fall back to;
//   3. env.mjs itself, run: a default port refused (exit 2), and NO_SERVER given when none is named;
//   4. deploy-server.mjs: with none of its variables, the developer's localhost:9881 (direct use, kept working); all
//      of them, those; a mix, refused; under the harness (SHEM_GOLEM_HARNESS=1) a missing one or a default port,
//      refused, and all of them pointing at 9881 directly (no harness) allowed;
//   5. test.sh, run: a server part without the harness refuses in its first second, one line; one with the harness's
//      variables but nothing deployed (its server a dead URL) refuses at once, "nothing deployed", not as every
//      check's failure; a server variable naming 9881 refuses.
// Mutants (`--mutants`): `import-dropped` (bounded.mjs without env.mjs), `env-unnamed` (cli-init's child without
// GOLEM_BUILTIN_LOCAL_URL), `mix-allowed` (deploy-server without its mix refusal), `harness-unguarded` (test.sh
// without its harness check), `deployed-unchecked` (test.sh without its nothing-deployed check).
//   node scripts/own-server-check.mjs [--mutants]
import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const here = new URL(".", import.meta.url).pathname
const root = join(here, "..")
const EXEMPT = new Set(["golem-server.mjs", "parallel.mjs", "deploy.mjs", "update-agents.mjs", "own-server-check.mjs"])
const RUNS_CLI = /(?:spawn|spawnSync|execFileSync|execFile|execSync|exec)\(\s*["'`]golem["'` ]|\[\s*["'`]golem["'`]\s*,|run\(\s*["'`]golem["'`]|cli\(\s*\[/
let failed = false
const report = (name, wrong) => {
  if (wrong.length === 0) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}: ${wrong.join("; ")}`) }
}
const scriptFiles = () => Object.fromEntries(readdirSync(here).filter((f) => /\.(mjs|ts)$/.test(f)).map((f) => [f, readFileSync(join(here, f), "utf8")]))

/** 1 and 2 over the scripts' texts. */
const statics = (files) => {
  const wrong = []
  for (const [f, text] of Object.entries(files)) {
    if (EXEMPT.has(f)) continue
    const code = text.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join("\n")
    if (RUNS_CLI.test(code) && !/^import (?:\{[^}]*\} from )?"\.\/env\.mjs"/m.test(text)) wrong.push(`${f} runs the Golem CLI without importing ./env.mjs`)
    code.split("\n").forEach((l, i) => {
      for (const m of l.matchAll(/\benv: \{(?!\s*\.\.\.)([^}]*)\}/g))
        if (/\bPATH\b/.test(m[1]) && !/\.\.\.process\.env|\.\.\.env\b/.test(m[1]) && !/GOLEM_BUILTIN_LOCAL_URL/.test(m[1])) wrong.push(`${f}:${i + 1}: a child's environment of its own without GOLEM_BUILTIN_LOCAL_URL: ${l.trim().slice(0, 100)}`)
    })
  }
  return wrong
}

/** 3: env.mjs, run in a child. */
const envRun = () => {
  const wrong = []
  const run = (extra) => spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(join(here, "env.mjs"))}); console.log(process.env.GOLEM_BUILTIN_LOCAL_URL)`],
    { encoding: "utf8", env: { PATH: process.env.PATH, ...extra }, timeout: 20_000 })
  const bad = run({ GOLEM_BUILTIN_LOCAL_URL: "http://127.0.0.1:9881" })
  if (bad.status !== 2) wrong.push(`env.mjs with GOLEM_BUILTIN_LOCAL_URL at 9881 exited ${bad.status}, not 2`)
  const http = run({ SHEM_GOLEM_HTTP: "http://shem.localhost:9006" })
  if (http.status !== 2) wrong.push(`env.mjs with SHEM_GOLEM_HTTP at 9006 exited ${http.status}, not 2`)
  const none = run({})
  if (none.status !== 0 || none.stdout.trim() !== "http://127.0.0.1:1") wrong.push(`env.mjs with no server gave the CLI ${JSON.stringify(none.stdout.trim())} (exit ${none.status}), not NO_SERVER`)
  const own = run({ GOLEM_BUILTIN_LOCAL_URL: "http://127.0.0.1:58413" })
  if (own.status !== 0 || own.stdout.trim() !== "http://127.0.0.1:58413") wrong.push(`env.mjs changed a throwaway server's URL: ${own.stdout.trim()} (exit ${own.status})`)
  return wrong
}

/** 4: deploy-server's rule, given its function. */
const deployRule = (deployServer) => {
  const wrong = []
  const all = (url) => ({ SHEM_GOLEM_API_URL: url, SHEM_GOLEM_AGENT_API_URL: url, GOLEM_BUILTIN_LOCAL_URL: url })
  const d = deployServer({})
  if (d.refused !== undefined || d.api !== "http://localhost:9881" || d.cli !== "http://localhost:9881") wrong.push(`direct use with no variables: ${JSON.stringify(d)}, not the developer's localhost:9881`)
  const dev = deployServer(all("http://localhost:9881"))
  if (dev.refused !== undefined) wrong.push(`direct use at a developer's 9881, all set: refused (${dev.refused})`)
  const own = deployServer({ ...all("http://localhost:58413"), SHEM_GOLEM_HARNESS: "1" })
  if (own.refused !== undefined || own.api !== "http://localhost:58413") wrong.push(`the harness's own server: ${JSON.stringify(own)}`)
  for (const [what, env] of [
    ["a mix (only GOLEM_BUILTIN_LOCAL_URL)", { GOLEM_BUILTIN_LOCAL_URL: "http://127.0.0.1:58413" }],
    ["a mix (no SHEM_GOLEM_AGENT_API_URL)", { SHEM_GOLEM_API_URL: "http://localhost:58413", GOLEM_BUILTIN_LOCAL_URL: "http://127.0.0.1:58413" }],
    ["the harness with none", { SHEM_GOLEM_HARNESS: "1" }],
    ["the harness with one missing", { SHEM_GOLEM_HARNESS: "1", SHEM_GOLEM_API_URL: "http://localhost:58413", GOLEM_BUILTIN_LOCAL_URL: "http://127.0.0.1:58413" }],
    ["the harness at 9881", { ...all("http://localhost:9881"), SHEM_GOLEM_HARNESS: "1" }]
  ]) {
    // (a throw is no refusal: deploy.mjs would die on it with no reason said)
    let r
    try { r = deployServer(env) } catch (e) { r = { threw: String(e) } }
    if (r.refused === undefined) wrong.push(`${what}: not refused${r.threw ? ` (it threw: ${r.threw})` : ""}`)
  }
  return wrong
}

/** 5: test.sh (`text`, written beside the real one so its `cd` and scripts are the same), run. */
const testRun = (text) => {
  const wrong = []
  const file = join(root, `.own-server-check-${process.pid}.sh`)
  writeFileSync(file, text)
  try {
    const run = (env) => {
      const t = Date.now()
      const r = spawnSync("bash", [file], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, timeout: 60_000 })
      return { ...r, ms: Date.now() - t, said: `${r.stdout}${r.stderr}`.trim() }
    }
    // (every server variable set, at a dead URL, but no harness: the harness check itself must refuse it)
    const dead = "http://127.0.0.1:1"
    const vars = { GOLEM_BUILTIN_LOCAL_URL: dead, SHEM_GOLEM_API_URL: dead, SHEM_GOLEM_AGENT_API_URL: dead, SHEM_GOLEM_HTTP: dead }
    const bare = run({ ...vars, SHEM_GOLEM_PARTS: "shared" })
    if (bare.status !== 2 || !/no throwaway server/.test(bare.said) || bare.ms > 5_000 || bare.said.split("\n").length !== 1)
      wrong.push(`a server part without the harness: exit ${bare.status} in ${bare.ms} ms: ${bare.said.slice(0, 200)}`)
    const harness = { SHEM_GOLEM_HARNESS: "1", ...vars }
    const none = run({ ...harness, SHEM_GOLEM_PARTS: "shared" })
    if (none.status !== 2 || !/nothing deployed/.test(none.said) || none.ms > 5_000 || none.said.split("\n").length !== 1)
      wrong.push(`the harness with nothing deployed: exit ${none.status} in ${none.ms} ms: ${none.said.slice(0, 200)}`)
    const main = run({ ...harness, SHEM_GOLEM_API_URL: "http://localhost:9881", SHEM_GOLEM_PARTS: "shared" })
    if (main.status !== 2 || !/main local server's port/.test(main.said)) wrong.push(`a server variable at 9881: exit ${main.status}: ${main.said.slice(0, 200)}`)
  } finally { rmSync(file, { force: true }) }
  return wrong
}

const { deployServer } = await import(join(here, "deploy-server.mjs"))
const testSh = readFileSync(join(root, "test.sh"), "utf8")
report("own-server: every script that runs the Golem CLI imports env.mjs, and every child's own environment names its server", statics(scriptFiles()))
report("own-server: env.mjs refuses the main local server's ports and gives an unnamed CLI no server", envRun())
report("own-server: deploy.mjs's server is the developer's localhost:9881 used directly, the harness's own server under it, never a mix", deployRule(deployServer))
report("own-server: test.sh refuses at once without the harness, with nothing deployed, or at a default port", testRun(testSh))

if (process.argv.includes("--mutants")) {
  const dir = mkdtempSync(join(tmpdir(), "own-server-check-"))
  try {
    const files = scriptFiles()
    const mutateDeploy = () => {
      const src = readFileSync(join(here, "deploy-server.mjs"), "utf8")
      const o = "  if (set.length > 0 && set.length < DEPLOY_VARIABLES.length)\n"
      if (!src.includes(o)) return undefined
      const f = join(dir, "deploy-server.mjs")
      writeFileSync(f, src.replace(o, "  if (false)\n"))
      return f
    }
    const mutants = {
      "import-dropped": () => statics({ ...files, "bounded.mjs": files["bounded.mjs"].replace('import "./env.mjs"\n', "") }),
      "env-unnamed": () => statics({ ...files, "cli-init.mjs": files["cli-init.mjs"].replace(", GOLEM_BUILTIN_LOCAL_URL: NO_SERVER, ...extra }", ", ...extra }") }),
      "mix-allowed": async () => { const f = mutateDeploy(); return f === undefined ? ["(does not apply)"] : deployRule((await import(f)).deployServer) },
      "harness-unguarded": () => testRun(testSh.replace(/  \[\[ \$\{SHEM_GOLEM_HARNESS:-\} == 1 \]\] \|\| \{[^\n]*\n/, "")),
      "deployed-unchecked": () => testRun(testSh.replace("  if ! part old && ! golem component get -L shemgolem:effect-main --format json >/dev/null 2>&1; then\n", "  if false; then\n"))
    }
    const applies = {
      "import-dropped": files["bounded.mjs"].includes('import "./env.mjs"\n'),
      "env-unnamed": files["cli-init.mjs"].includes(", GOLEM_BUILTIN_LOCAL_URL: NO_SERVER, ...extra }"),
      "mix-allowed": true,
      "harness-unguarded": /  \[\[ \$\{SHEM_GOLEM_HARNESS:-\} == 1 \]\] \|\| \{/.test(testSh),
      "deployed-unchecked": testSh.includes("  if ! part old && ! golem component get -L shemgolem:effect-main --format json >/dev/null 2>&1; then\n")
    }
    for (const [name, f] of Object.entries(mutants)) {
      if (!applies[name]) { failed = true; console.log(`not ok - own-server mutant ${name}: it does not apply (the source changed)`); continue }
      const caught = await f()
      if (caught.length > 0 && caught[0] !== "(does not apply)") console.log(`ok - own-server mutant ${name} caught: ${caught[0].slice(0, 200)}`)
      else { failed = true; console.log(`not ok - own-server mutant ${name}: ${caught[0] === "(does not apply)" ? "it does not apply" : "not caught"}`) }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
process.exit(failed ? 1 : 0)
