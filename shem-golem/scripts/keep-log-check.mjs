// keep-log (ticket 403, decision 1034): golem-server.mjs refuses a SHEM_GOLEM_KEEP_LOG that is not an absolute file
// path outside the repository, before its server starts, quoting the value. Each case runs golem-server.mjs with the
// value and the command `true`: it must exit 2 with the value (JSON-quoted) in its message, start no server (no new
// shem-golem-server-* folder under the harness's root, scripts/temp-root.mjs) and write nothing at the path. Cases: `1`, a relative path, a path in the
// repository, a path through a symlink into the repository, a path out of a temporary folder back into the
// repository by `..`, a missing parent folder, and a directory. An absolute file in a temporary folder is accepted
// (`keepLogRefusal` gives nothing; the full suite's runs keep their logs that way).
// One log per part (ticket 466): per-part.mjs --keep-logs, for the parts setup,shared,deploy and an accepted path,
// gives shared and deploy each a path of its own, the part's name before the extension; for latency alone, the path
// as given; and per-part.mjs starts each server part with that environment (`partEnv(part)`).
// Outside a checkout (ticket 481): a copy of keep-log.mjs at `<tmp>/code/shem-golem/scripts` finds `<tmp>` its top,
// accepts a file outside it and refuses one inside. --mutants: `git-only-top` (the top from git alone: it throws there,
// which the check names); `one-path-for-all`, per-part.mjs giving every part the path as given (a copy beside it, removed after):
// its parts share one path, which the check names. `check-removed`, golem-server.mjs without the check (a copy beside it, removed after), run with `1`:
// its server starts and its log is copied to `1` in the tree, which the check names; the file is then removed.
//   node scripts/keep-log-check.mjs [--mutants]
// Prints `ok - keep-log ...` or `not ok - keep-log ...`; exits 1 on a failure.
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { keepLogRefusal, repoTop } from "./keep-log.mjs"
import { tempRoot } from "./temp-root.mjs"

const HERE = fileURLToPath(new URL(".", import.meta.url))
const PKG = join(HERE, "..")
const SERVER = join(HERE, "golem-server.mjs")
const top = repoTop()
let failed = false
const ok = (name) => console.log(`ok - ${name}`)
const notOk = (name, why) => { failed = true; console.log(`not ok - ${name}: ${why}`) }
// (golem-server.mjs's root, where a started server's folder would be: temp-root.mjs, ticket 436)
const ROOT = tempRoot()
const servers = () => readdirSync(ROOT).filter((n) => n.startsWith("shem-golem-server-")).sort()
const tmp = mkdtempSync(join(ROOT, "shem-keep-log-"))
try {
  const link = join(tmp, "into-repo")
  symlinkSync(join(PKG, "scripts"), link)
  const depth = tmp.split("/").length - 1
  const cases = [
    ["1", "1", join(PKG, "1")],
    ["a relative path", "kept/server.log", join(PKG, "kept/server.log")],
    ["a path in the repository", join(PKG, "kept-server.log"), join(PKG, "kept-server.log")],
    ["a symlink into the repository", join(link, "kept-server.log"), join(PKG, "scripts", "kept-server.log")],
    ["`..` from a temporary folder back into the repository", `${tmp}/${"../".repeat(depth)}${relative("/", PKG)}/kept-dots.log`, join(PKG, "kept-dots.log")],
    ["a missing parent folder", join(tmp, "missing", "server.log"), join(tmp, "missing")],
    ["a directory", tmp, undefined]
  ]
  for (const [what, value, path] of cases) {
    const name = `keep-log refuses ${what}`
    const before = servers()
    const r = spawnSync(process.execPath, [SERVER, "--", "true"], { cwd: PKG, env: { ...process.env, SHEM_GOLEM_KEEP_LOG: value }, encoding: "utf8", timeout: 60_000 })
    const after = servers().filter((n) => !before.includes(n))
    if (r.status !== 2) notOk(name, `golem-server.mjs exited ${r.status} (${(r.stderr + r.stdout).trim().slice(-200)})`)
    else if (!r.stderr.includes(JSON.stringify(value))) notOk(name, `its message does not quote the value: ${r.stderr.trim().slice(0, 200)}`)
    else if (after.length > 0) notOk(name, `a server folder was made: ${after.join(", ")}`)
    else if (path !== undefined && existsSync(path)) notOk(name, `${path} was written`)
    else ok(`${name}: ${r.stderr.trim().replace(/^golem-server\.mjs: /, "").slice(0, 160)}`)
  }
  const good = join(tmp, "server.log")
  const said = keepLogRefusal(good, top)
  if (said === undefined) ok("keep-log accepts an absolute file in a folder outside the repository")
  else notOk("keep-log accepts an absolute file in a folder outside the repository", said)

  // (outside a checkout, a mutant's private copy `<copy>/code/shem-golem`, as core's runOnCopy makes: keep-log.mjs's
  // top is the folder holding `code/`, and an absolute file outside it is accepted; ticket 481)
  const outsideName = "keep-log outside a checkout: a private copy's top is the folder holding code/, and a file outside it is accepted"
  const outside = (source) => {
    // (under the harness's root, never a fixed macOS path: ticket 436, decision 989)
    const base = mkdtempSync(join(ROOT, "shem-keep-log-copy-"))
    try {
      const at = join(base, "code", "shem-golem", "scripts")
      mkdirSync(at, { recursive: true })
      writeFileSync(join(at, "keep-log.mjs"), source)
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import { keepLogRefusal, repoTop } from ${JSON.stringify(join(at, "keep-log.mjs"))}; const top = repoTop(); console.log(JSON.stringify({ top, said: keepLogRefusal(${JSON.stringify(good)}, top) ?? null, inside: keepLogRefusal(${JSON.stringify(join(at, "x.log"))}, top) ?? null }))`], { cwd: ROOT, encoding: "utf8", timeout: 60_000 })
      if (r.status !== 0) return `it threw: ${(r.stderr || r.stdout).trim().split("\n").find((l) => /Error|fatal/.test(l)) ?? r.status}`
      const got = JSON.parse(r.stdout.trim())
      if (got.top !== realpathSync(base)) return `its top is ${got.top}, not ${realpathSync(base)}`
      if (got.said !== null) return `a file outside it was refused: ${got.said}`
      if (got.inside === null) return "a file inside the copy was accepted"
      return undefined
    } finally { rmSync(base, { recursive: true, force: true }) }
  }
  const keepSrc = readFileSync(join(HERE, "keep-log.mjs"), "utf8")
  const outsideWhy = outside(keepSrc)
  if (outsideWhy === undefined) ok(outsideName)
  else notOk(outsideName, outsideWhy)

  // (one log per part: what per-part.mjs at `file` gives each server part of `parts`, from its `part path` lines)
  const PER_PART = join(HERE, "per-part.mjs")
  const keptOfParts = (file, parts) => {
    const r = spawnSync(process.execPath, [file, "--keep-logs"], { cwd: PKG, env: { ...process.env, SHEM_GOLEM_PARTS: parts, SHEM_GOLEM_KEEP_LOG: good }, encoding: "utf8", timeout: 60_000 })
    return { r, kept: new Map((r.stdout ?? "").split("\n").filter((l) => /^[a-z-]+ \//.test(l)).map((l) => l.split(" "))) }
  }
  const perPartName = "keep-log one per part: a run of several server parts keeps each part's server log apart"
  const judgeParts = (file) => {
    const { r, kept } = keptOfParts(file, "setup,shared,deploy")
    const want = [["shared", join(tmp, "server-shared.log")], ["deploy", join(tmp, "server-deploy.log")]]
    const wrong = want.filter(([p, path]) => kept.get(p) !== path)
    return wrong.length === 0 ? undefined : `${wrong.map(([p, path]) => `${p}: ${kept.get(p) ?? "none"}, not ${path}`).join("; ")} (exit ${r.status}${r.stderr ? `: ${r.stderr.trim().slice(0, 160)}` : ""})`
  }
  // (a per-part.mjs without --keep-logs would run the parts themselves: such a one is refused from its source first)
  const perPartSrc = readFileSync(PER_PART, "utf8")
  if (!perPartSrc.includes(`process.argv.includes("--keep-logs")`)) notOk(perPartName, "per-part.mjs has no --keep-logs: every part is given the one path")
  else {
    const why = judgeParts(PER_PART)
    if (why !== undefined) notOk(perPartName, why)
    else if (!perPartSrc.includes(`"--", "bash", "test.sh"], partEnv(part))`)) notOk(perPartName, "per-part.mjs does not start its server parts with partEnv(part)")
    else ok(`${perPartName}: shared and deploy each their own, the part named before .log`)
    const one = keptOfParts(PER_PART, "latency").kept.get("latency")
    if (one === good) ok("keep-log one part alone: a run of one server part keeps the path as given")
    else notOk("keep-log one part alone: a run of one server part keeps the path as given", `latency: ${one ?? "none"}, not ${good}`)
  }

  if (process.argv.includes("--mutants")) {
    {
      // (`git-only-top`: the top from git alone, as before ticket 481: outside a checkout it throws)
      const name = "keep-log mutant git-only-top"
      const from = 'return realpathSync(r.status === 0 ? r.stdout.trim() : resolve(here, "..", "..", ".."))'
      if (keepSrc.split(from).length !== 2) notOk(name, "it does not apply (keep-log.mjs changed)")
      else {
        const why = outside(keepSrc.replace(from, 'if (r.status !== 0) throw new Error(`fatal: ${r.stderr.trim()}`); return realpathSync(r.stdout.trim())'))
        if (why !== undefined) ok(`${name} caught: ${why.slice(0, 200)}`)
        else notOk(name, "not caught: the copy's top was found")
      }
    }
    {
      const name = "keep-log mutant one-path-for-all"
      const copy = join(HERE, `per-part.mutant-${process.pid}.mjs`)
      const from = "keepLogOfPart(keep, part, serverParts.length > 1)"
      if (perPartSrc.split(from).length !== 2) notOk(name, "it does not apply (per-part.mjs changed)")
      else try {
        writeFileSync(copy, perPartSrc.replace(from, "keep"))
        const why = judgeParts(copy)
        if (why !== undefined) ok(`${name} caught: ${why.slice(0, 200)}`)
        else notOk(name, "not caught: each part was given a path of its own")
      } finally { rmSync(copy, { force: true }) }
    }
    const name = "keep-log mutant check-removed"
    const copy = join(HERE, `golem-server.mutant-${process.pid}.mjs`)
    const kept = join(PKG, "1")
    const src = readFileSync(SERVER, "utf8")
    const from = "  if (refused !== undefined) { console.error(`golem-server.mjs: ${refused}`); process.exit(2) }\n"
    if (src.split(from).length !== 2) notOk(name, "it does not apply (golem-server.mjs changed)")
    else if (existsSync(kept)) notOk(name, `${kept} is there before the run`)
    else {
      try {
        writeFileSync(copy, src.replace(from, ""))
        const r = spawnSync(process.execPath, [copy, "--", "true"], { cwd: PKG, env: { ...process.env, SHEM_GOLEM_KEEP_LOG: "1" }, encoding: "utf8", timeout: 300_000 })
        if (existsSync(kept)) ok(`${name} caught: without the check, SHEM_GOLEM_KEEP_LOG="1" wrote ${kept} in the tree (exit ${r.status})`)
        else notOk(name, `not caught: nothing written at ${kept} (exit ${r.status}: ${(r.stdout + r.stderr).trim().slice(-200)})`)
      } finally {
        rmSync(copy, { force: true })
        rmSync(kept, { force: true })
      }
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
