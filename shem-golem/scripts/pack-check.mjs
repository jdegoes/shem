// shem-golem as a user installs it (the coordinator's ruling, ticket 32): a published library never imports TypeScript
// at runtime, since Node strips no types in a package under node_modules (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING).
// No server. In test.sh's setup part.
// - pack-built-current: dist/wire-bodies.js (the protocol the deploy library reads, wire-envelope.mjs) is
//   src/wire-bodies.ts built as it is now (`npm run build`, tsconfig.build.json), byte for byte: a source changed
//   without its build would deploy with another protocol than the agents speak; and dist/deploy-gate.js is
//   src/deploy-gate.ts so built (decision 670's gate, which the deploy writes and the agents read), and dist/actor-tag.js
//   src/actor-tag.ts (decision 672's actor tag, which an actor's agent writes and the deploy's move reads).
// - pack-installed-deploy: `npm pack`'s tarball, unpacked into node_modules/shem-golem of a project of its own (its
//   dependencies linked from this package's node_modules: nothing fetched), imports from there: `shem-golem/deploy`
//   (its step 4's envelope, wire-envelope.mjs, loaded with it), `shem-golem/local` and `shem-golem/generate`, and
//   wire-envelope.mjs, whose protocol is the source's.
// - pack-contents: the tarball holds only what the library runs (package.json's `files`): no evidence/ (16 MB of
//   recorded runs), golem-temp/ or node_modules/.
// - pack-mutant-stale-build: dist/wire-bodies.js's protocol one behind the source's: must fail pack-built-current.
// - pack-mutant-ts-import: the same install, its deploy.mjs taking the envelope from scripts/envelope.mjs again (which
//   imports src/wire-bodies.ts): must fail pack-installed-deploy by Node's refusal to strip types under node_modules.
//   After a control (the unmutated install passes); a mutant caught otherwise does not count. Its stand-in for the
//   old scripts/envelope.mjs is that file copied into the install, since the tarball no longer carries it.
// - pack-mutant-files-dropped: a package whose package.json has no `files` (this one's, with an evidence/ file of its
//   own), packed the same way: must fail pack-contents by naming evidence/.
//   node scripts/pack-check.mjs [--mutants]
// Prints `ok - <name>`, `not ok - <name>: ...` or `harness error - <name>: ...`; exits 1 on a failure, 2 on a harness
// error.
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const here = fileURLToPath(new URL("..", import.meta.url))
const mutants = process.argv.includes("--mutants")
const scratch = mkdtempSync(join(tmpdir(), "shem-golem-pack-"))
let failed = false, harness = false
const ok = (name) => console.log(`ok - ${name}`)
const notOk = (name, why) => { failed = true; console.log(`not ok - ${name}: ${why}`) }
const harnessError = (name, why) => { harness = true; console.log(`harness error - ${name}: ${why}`) }

try {
  // pack-built-current
  const built = join(scratch, "built")
  const tsc = spawnSync(join(here, "node_modules", ".bin", "tsc"), ["-p", join(here, "tsconfig.build.json"), "--outDir", built], { cwd: here, encoding: "utf8" })
  if (tsc.status !== 0) harnessError("pack-built-current", `tsc failed: ${(tsc.stdout + tsc.stderr).slice(0, 600)}`)
  else {
    const now = readFileSync(join(built, "wire-bodies.js"), "utf8")
    /** What pack-built-current finds wrong with a dist/wire-bodies.js: undefined if nothing. */
    const stale = (dist) => dist === now ? undefined : "dist/wire-bodies.js is not src/wire-bodies.ts as built now: run npm run build"
    const dist = readFileSync(join(here, "dist", "wire-bodies.js"), "utf8")
    // (and dist/deploy-gate.js, the gate the deploy writes and reads, decision 670, built as src/deploy-gate.ts is now)
    const gateNow = readFileSync(join(built, "deploy-gate.js"), "utf8"), gateDist = readFileSync(join(here, "dist", "deploy-gate.js"), "utf8")
    // (and dist/actor-tag.js, the actor's tag its agent writes and the deploy's move reads, decision 672)
    const tagNow = readFileSync(join(built, "actor-tag.js"), "utf8"), tagDist = readFileSync(join(here, "dist", "actor-tag.js"), "utf8")
    const wrong = stale(dist) ?? (gateDist === gateNow ? undefined : "dist/deploy-gate.js is not src/deploy-gate.ts as built now: run npm run build") ??
      (tagDist === tagNow ? undefined : "dist/actor-tag.js is not src/actor-tag.ts as built now: run npm run build")
    if (wrong === undefined) ok("pack-built-current"); else notOk("pack-built-current", wrong)
    // (its mutant: the built protocol one behind the source's, as a source bumped without its build)
    if (mutants && wrong === undefined) {
      const from = "export const PROTOCOL = 6 - TEST_ONLY_PROTOCOL_SKEW;".replace("6", /export const PROTOCOL = (\d+)/.exec(dist)?.[1] ?? "?")
      if (dist.split(from).length !== 2) harnessError("pack-mutant-stale-build", "dist/wire-bodies.js's PROTOCOL line is not found once")
      else stale(dist.replace(from, from.replace(/= (\d+)/, (_, n) => `= ${Number(n) - 1}`))) !== undefined ? ok("pack-mutant-stale-build caught by pack-built-current") : notOk("pack-mutant-stale-build", "not caught")
    }
  }

  // the tarball, unpacked into a project's node_modules, its dependencies linked
  const packed = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", scratch], { cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }))
  const tarball = join(scratch, packed[0].filename)
  /** What pack-contents finds wrong with a tarball's file list (npm pack --json's `files`): undefined if nothing. */
  const NEVER = ["evidence/", "golem-temp/", "node_modules/"]
  const contents = (files) => {
    const shipped = files.map((f) => f.path).filter((f) => NEVER.some((n) => f.startsWith(n)))
    return shipped.length === 0 ? undefined : `the tarball ships ${shipped.length} files it must not (${[...new Set(shipped.map((f) => f.split("/")[0] + "/"))].join(", ")}; e.g. ${shipped[0]}): package.json's files`
  }
  const wrongContents = contents(packed[0].files)
  if (wrongContents === undefined) ok(`pack-contents (${packed[0].files.length} files, ${packed[0].size} bytes packed)`); else notOk("pack-contents", wrongContents)
  if (mutants && wrongContents === undefined) {
    // (its mutant: this package.json without `files`, beside an evidence/ file, packed as the package is)
    const m = join(scratch, "no-files")
    mkdirSync(join(m, "evidence"), { recursive: true })
    const manifest = JSON.parse(readFileSync(join(here, "package.json"), "utf8"))
    if (!Array.isArray(manifest.files)) harnessError("pack-mutant-files-dropped", "package.json has no files to drop")
    else {
      delete manifest.files
      writeFileSync(join(m, "package.json"), JSON.stringify(manifest))
      writeFileSync(join(m, "evidence", "run.log"), "a recorded run\n")
      const list = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: m, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }))[0].files
      const caught = contents(list)
      caught !== undefined && caught.includes("evidence/") ? ok("pack-mutant-files-dropped caught by pack-contents") : notOk("pack-mutant-files-dropped", `not caught: ${JSON.stringify(list.map((f) => f.path))}`)
    }
  }
  const install = (name) => {
    const project = join(scratch, name), at = join(project, "node_modules", "shem-golem")
    mkdirSync(at, { recursive: true })
    writeFileSync(join(project, "package.json"), JSON.stringify({ name, private: true, type: "module" }))
    execFileSync("tar", ["-xzf", tarball, "-C", at, "--strip-components=1"])
    const deps = JSON.parse(readFileSync(join(here, "package.json"), "utf8")).dependencies ?? {}
    for (const d of Object.keys(deps)) {
      const to = join(project, "node_modules", d)
      mkdirSync(join(to, ".."), { recursive: true })
      symlinkSync(join(here, "node_modules", d), to)
    }
    return { project, at }
  }
  const source = Number(/export const PROTOCOL: number = (\d+) - TEST_ONLY_PROTOCOL_SKEW/.exec(readFileSync(join(here, "src", "wire-bodies.ts"), "utf8"))?.[1])
  /** What pack-installed-deploy finds wrong in an install: undefined if nothing. */
  const judge = ({ project, at }) => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `
      const deploy = await import("shem-golem/deploy")
      // (the package's other exports too: none may load TypeScript at runtime either)
      await import("shem-golem/local"); await import("shem-golem/generate")
      const wire = await import(${JSON.stringify(join(at, "wire-envelope.mjs"))})
      console.log(JSON.stringify({ deploy: typeof deploy.deploy, protocol: wire.PROTOCOL, args: wire.envelope({}) }))`], { cwd: project, encoding: "utf8" })
    if (r.status !== 0) return `importing it from node_modules failed: ${(r.stderr || r.stdout).split("\n").filter((l) => /Error|ERR_/.test(l)).slice(0, 3).join(" | ") || r.stderr.slice(0, 400)}`
    const got = JSON.parse(r.stdout.trim().split("\n").pop())
    if (got.deploy !== "function") return `shem-golem/deploy has no deploy function (${got.deploy})`
    if (got.protocol !== source || got.args[0] !== String(source)) return `its envelope speaks protocol ${got.protocol} (${JSON.stringify(got.args)}), the source ${source}`
    return undefined
  }
  const control = judge(install("control"))
  if (control === undefined) ok("pack-installed-deploy")
  else notOk("pack-installed-deploy", control)

  if (mutants) {
    if (control !== undefined) harnessError("pack-mutant-ts-import", "the control failed: no mutant verdict counts")
    else {
      const m = install("mutant")
      const file = join(m.at, "deploy.mjs"), text = readFileSync(file, "utf8")
      const from = 'import { answerOf, envelope, PROTOCOL } from "./wire-envelope.mjs"'
      if (text.split(from).length !== 2) harnessError("pack-mutant-ts-import", "deploy.mjs's envelope import is not found once")
      else {
        writeFileSync(file, text.replace(from, 'import { answerOf, envelope, PROTOCOL } from "./scripts/envelope.mjs"'))
        writeFileSync(join(m.at, "scripts", "envelope.mjs"), readFileSync(join(here, "scripts", "envelope.mjs"), "utf8"))
        const wrong = judge(m)
        if (wrong !== undefined && wrong.includes("ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING")) ok(`pack-mutant-ts-import caught by pack-installed-deploy (${wrong.slice(0, 200)})`)
        else notOk("pack-mutant-ts-import", wrong === undefined ? "not caught: the install imported it" : `caught, but not by Node's refusal to strip types: ${wrong}`)
      }
    }
  }
} catch (e) {
  harnessError("pack-check", String(e?.stack ?? e))
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
process.exit(harness ? 2 : failed ? 1 : 0)
