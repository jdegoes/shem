// The deploy-place gate (setup part, static; ticket 318, the coordinator's ruling): no script runs Golem's check, which
// writes its managed files (AGENTS.md, .agents, .claude) into the folder it runs in, in this package. Golem's check runs
// in `golem deploy` (which has no --skip-check), in `golem build` without `--skip-check` (ticket 108), and in `golem
// generate-bridge` (f318b: refused, non-interactive, in a tree without the files; the CLI's agent, component, secret
// and oplog commands do not run it, tried 2026-12-29). Every deploy of
// a run goes through scripts/deploy.mjs, which deploys from a scratch copy (scripts/scratch-app.mjs's deployPlace, in the
// folder scripts/golem-server.mjs gives the run). Rules, over scripts/*.mjs, scripts/**/*.sh and test.sh:
// - D1: a `golem` call (a script's argument list naming "golem" and then "deploy", or "build" without "--skip-check";
//   a shell line's `golem deploy` or `golem build`) is refused unless its file runs it in a folder of its own, each with
//   the text it rests on (PLACES): a deploy check's treeCopy(), a generated app's own folder. (The deploy library,
//   deploy.mjs, runs `golem` in the folder it is given: D2 says which.)
// - D2: scripts/deploy.mjs takes its folder from `deployPlace(process.cwd())` and hands it to the library (`cwd })`).
// - D3: scripts/golem-server.mjs gives its run the scratch folder (`[SCRATCH_ENV]: join(dir, "app")`).
// - D4: a shell line's `golem build`, with --skip-check too, runs in a copy of its own (`cd "$copy/`): Golem's build
//   runs npm install when it finds the dependencies changed, which rewrites package-lock.json and
//   node_modules/.package-lock.json in the folder it runs in (ticket 487: the old part's current-code build in this
//   package, tree-unwritten failing mid-run).
// Mutants (`--mutants`), each refused by its rule: `golem-deploy-added` (a script that runs `golem deploy` itself),
// `build-checked` (test.sh's build without --skip-check), `deploy-in-package` (scripts/deploy.mjs deploying in its own
// folder again), `scratch-unset` (golem-server.mjs without the scratch folder), `place-gone` (a PLACES premise gone),
// `bridge-in-package` (stream-paths.mjs generating its bridge in this package again), and `current-build-in-package`
// (test.sh's old phase building the current code here again, ticket 487: D4).
// - D5 (behaviour, not text; ticket 493): `deployPlace` run in a copy of this package with no .git (as core's
//   runOnCopy makes for a mutant) and a scratch folder answers a fresh copy in that folder, never the package itself.
//   Its mutant `copy-deploys-in-place` is the rule before ticket 493, a package outside a git work tree deployed in
//   place, which D5 must refuse.
//   node scripts/deploy-place-gate.mjs [--mutants]
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("..", import.meta.url))
/** Files that run Golem's check in a folder that is not this package's, each by the text that makes it so. */
const PLACES = [
  { file: "scripts/deploy-check.mjs", premise: "process.chdir(treeCopy())", reason: "PLAIN=1's `golem deploy`, in the deploy check's own copy (scripts/tree-copy.mjs)" },
  { file: "scripts/cli-init.mjs", premise: "{ cwd: local,", reason: "a generated app's build, in that app's own folder outside code/" },
  { file: "scripts/stream-paths.mjs", premise: "const place = deployPlace(here)", reason: "the bridge's generate-bridge, from the run's scratch copy (f318b: refused in a fresh tree)" }
]
const sources = () => {
  const out = new Map([["test.sh", readFileSync(join(ROOT, "test.sh"), "utf8")], ["deploy.mjs", readFileSync(join(ROOT, "deploy.mjs"), "utf8")]])
  const walk = (d) => { for (const e of readdirSync(d)) { const p = join(d, e); if (statSync(p).isDirectory()) walk(p); else if (/\.(mjs|sh)$/.test(e)) out.set(relative(ROOT, p), readFileSync(p, "utf8")) } }
  walk(join(ROOT, "scripts"))
  // (this gate's own mutants name the calls they add)
  out.delete("scripts/deploy-place-gate.mjs")
  return out
}
const comment = (l) => /^\s*(\/\/|\*|\/\*|#)/.test(l)
/** A line's Golem call that runs the check: its words, or undefined. */
const checking = (line, shell) => {
  if (comment(line)) return undefined
  // (a script's: the string "golem", then on the same line "deploy" or "build", a command word, `nice`'s too)
  const m = shell ? /(?:^|[\s;&|(])golem\s+((?:-\S+\s+)*)(deploy|build|generate-bridge)\b([^\n]*)/.exec(line)
    : /["']golem["']\s*,([^\n]*?)["'](deploy|build|generate-bridge)["']([^\n]*)/.exec(line)
  if (m === null) return undefined
  const words = `${m[2]} ${m[3]}`
  const cmd = m[2]
  if (cmd === "deploy") return "golem deploy"
  if (cmd === "build" && !/--skip-check/.test(words)) return "golem build without --skip-check"
  if (cmd === "generate-bridge") return "golem generate-bridge"
  return undefined
}
export const findings = (src) => {
  const wrong = []
  const used = new Set()
  for (const [file, text] of src) {
    const shell = file.endsWith(".sh")
    text.split("\n").forEach((line, i) => {
      const c = checking(line, shell)
      if (c === undefined) return
      const p = PLACES.findIndex((x) => x.file === file && text.includes(x.premise))
      if (p >= 0) { used.add(p); return }
      wrong.push(`D1 ${file}:${i + 1}: ${c} runs Golem's check in the folder it runs in, this package unless PLACES names another: deploy through scripts/deploy.mjs (ticket 318): ${line.trim().slice(0, 120)}`)
    })
  }
  PLACES.forEach((x, k) => { if (!used.has(k)) wrong.push(`PLACES: ${x.file}'s premise (${x.premise}) matches no Golem call: remove it or say where its call runs`) })
  // (D4: every shell `golem build`, checked or not, in a copy's folder: on its line, a `cd "$copy/` before it)
  for (const [file, text] of src) {
    if (!file.endsWith(".sh")) continue
    text.split("\n").forEach((line, i) => {
      if (comment(line)) return
      const at = line.search(/(?:^|[\s;&|(])golem\s+(?:-\S+\s+)*build\b/)
      if (at === -1) return
      if (line.slice(0, at).includes('cd "$copy/')) return
      wrong.push(`D4 ${file}:${i + 1}: golem build runs in the folder it runs in, this package: its npm install rewrites package-lock.json there (ticket 487); build in a copy of its own (cd "$copy/...): ${line.trim().slice(0, 120)}`)
    })
  }
  const d = src.get("scripts/deploy.mjs") ?? ""
  if (!/const cwd = deployPlace\(process\.cwd\(\)\)/.test(d) || !/signal: stop\.signal, cwd \}\)/.test(d)) wrong.push("D2 scripts/deploy.mjs does not deploy from deployPlace(process.cwd()) (ticket 318): a part's deploy would run Golem's check in this package")
  if (!(src.get("scripts/golem-server.mjs") ?? "").includes("[SCRATCH_ENV]: join(dir, \"app\"),")) wrong.push("D3 scripts/golem-server.mjs gives its run no scratch folder ([SCRATCH_ENV]): its deploys would run in this package")
  return wrong
}

/** D5: where `deployPlace` deploys a copy of this package that has no .git, its scratch-app.mjs as given (`scratchApp`,
 *  this package's by default): why that is the package itself, or undefined. The copy holds this package's scripts/
 *  alone, in `<tmp>/code/shem-golem`, with its siblings' folder beside it empty; removed after. */
const d5 = (scratchApp = readFileSync(join(ROOT, "scripts", "scratch-app.mjs"), "utf8")) => {
  const root = mkdtempSync(join(tmpdir(), "deploy-place-d5-"))
  try {
    const pkg = join(root, "code", "shem-golem"), scratch = join(root, "scratch")
    mkdirSync(pkg, { recursive: true })
    cpSync(join(ROOT, "scripts"), join(pkg, "scripts"), { recursive: true })
    writeFileSync(join(pkg, "scripts", "scratch-app.mjs"), scratchApp)
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import { deployPlace } from ${JSON.stringify(join(pkg, "scripts", "scratch-app.mjs"))}; console.log(deployPlace(${JSON.stringify(pkg)}, { SHEM_GOLEM_SCRATCH_APP: ${JSON.stringify(scratch)} }))`], { cwd: pkg, encoding: "utf8", timeout: 60_000 })
    if (r.status !== 0) return `deployPlace exited ${r.status}: ${String(r.stderr).slice(0, 300)}`
    const place = (r.stdout.trim().split("\n").at(-1) ?? "").replace(/\/+$/, "")
    return place.startsWith(`${scratch}/`) ? undefined : `a copy with no .git deploys from ${place}, not a fresh copy in its scratch folder (ticket 493)`
  } finally { rmSync(root, { recursive: true, force: true }) }
}

const src = sources()
const wrong = findings(src)
{ const w = d5(); if (w !== undefined) wrong.push(`D5 ${w}`) }
let failed = wrong.length > 0
for (const w of wrong) console.log(`not ok - deploy-place-gate: ${w}`)
if (!failed) console.log(`ok - deploy-place-gate: no script runs Golem's check in this package (${src.size} files; ${PLACES.length} places elsewhere, each with its premise), and a copy with no .git deploys from a scratch copy (D5)`)
if (process.argv.includes("--mutants")) {
  const edit = (file, f) => { const m = new Map(src); m.set(file, f(src.get(file))); return m }
  const q = "\""
  const mutants = {
    // (the added call's quotes made apart, so that this file's own text runs no CLI: own-server-check's RUNS_CLI)
    "golem-deploy-added": [edit("scripts/deploys.mjs", (t) => `${t}\nspawnSync(${q}golem${q}, [${q}deploy${q}, "-Y", "-L"])\n`), "D1 scripts/deploys.mjs"],
    "build-checked": [edit("test.sh", (t) => `${t}\ngolem build -Y\n`), "D1 test.sh"],
    "deploy-in-package": [edit("scripts/deploy.mjs", (t) => t.replace("const cwd = deployPlace(process.cwd())", "const cwd = process.cwd()")), "D2 "],
    "scratch-unset": [edit("scripts/golem-server.mjs", (t) => t.replace("[SCRATCH_ENV]: join(dir, \"app\"),", "")), "D3 "],
    "place-gone": [edit("scripts/cli-init.mjs", (t) => t.replaceAll("{ cwd: local,", "{ cwd: here,")), "D1 scripts/cli-init.mjs"],
    "bridge-in-package": [edit("scripts/stream-paths.mjs", (t) => t.replace("const place = deployPlace(here)", "const place = here")), "D1 scripts/stream-paths.mjs"],
    // (the build as it stood before ticket 487, in the old phase, in this package)
    "current-build-in-package": [edit("test.sh", (t) => t.replace("  if [[ -z ${SHEM_GOLEM_OLD_APP:-} ]]; then\n    out=$(mktemp", "  if [[ -z ${SHEM_GOLEM_OLD_APP:-} ]]; then\n    bounded_for \"$BUILD_SECONDS\" golem build --force-build --skip-check -Y >/dev/null\n    out=$(mktemp")), "D4 test.sh"]
  }
  for (const [name, [m, want]] of Object.entries(mutants)) {
    const same = [...m].every(([f, t]) => src.get(f) === t)
    const w = findings(m)
    if (!same && w.some((x) => x.startsWith(want))) console.log(`ok - deploy-place-gate mutant ${name} caught: ${w.find((x) => x.startsWith(want)).slice(0, 140)}`)
    else { failed = true; console.log(`not ok - deploy-place-gate mutant ${name}: ${same ? "not applied" : `not caught (${w[0] ?? "no finding"})`}`) }
  }
}
if (process.argv.includes("--mutants")) {
  // (D5's mutant: the rule before ticket 493, a package outside a git work tree deployed in place)
  const text = readFileSync(join(ROOT, "scripts", "scratch-app.mjs"), "utf8")
  const from = "realpathSync(cwd) !== realpathSync(PACKAGE)) return cwd"
  const w = text.includes(from) ? d5(text.replace(from, "realpathSync(cwd) !== realpathSync(PACKAGE) || !inTree(cwd)) return cwd")) : "not applied"
  if (w !== undefined && w !== "not applied") console.log(`ok - deploy-place-gate mutant copy-deploys-in-place caught: D5 ${w.slice(0, 140)}`)
  else { failed = true; console.log(`not ok - deploy-place-gate mutant copy-deploys-in-place: ${w ?? "not caught"}`) }
}
process.exit(failed ? 1 : 0)
