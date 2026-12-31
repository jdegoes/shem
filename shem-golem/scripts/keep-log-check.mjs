// keep-log (ticket 403, decision 1034): golem-server.mjs refuses a SHEM_GOLEM_KEEP_LOG that is not an absolute file
// path outside the repository, before its server starts, quoting the value. Each case runs golem-server.mjs with the
// value and the command `true`: it must exit 2 with the value (JSON-quoted) in its message, start no server (no new
// /private/tmp/shem-golem-server-* folder) and write nothing at the path. Cases: `1`, a relative path, a path in the
// repository, a path through a symlink into the repository, a path out of a temporary folder back into the
// repository by `..`, a missing parent folder, and a directory. An absolute file in a temporary folder is accepted
// (`keepLogRefusal` gives nothing; the full suite's runs keep their logs that way).
// --mutants: `check-removed`, golem-server.mjs without the check (a copy beside it, removed after), run with `1`:
// its server starts and its log is copied to `1` in the tree, which the check names; the file is then removed.
//   node scripts/keep-log-check.mjs [--mutants]
// Prints `ok - keep-log ...` or `not ok - keep-log ...`; exits 1 on a failure.
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { keepLogRefusal, repoTop } from "./keep-log.mjs"

const HERE = fileURLToPath(new URL(".", import.meta.url))
const PKG = join(HERE, "..")
const SERVER = join(HERE, "golem-server.mjs")
const top = repoTop()
let failed = false
const ok = (name) => console.log(`ok - ${name}`)
const notOk = (name, why) => { failed = true; console.log(`not ok - ${name}: ${why}`) }
const servers = () => readdirSync("/private/tmp").filter((n) => n.startsWith("shem-golem-server-")).sort()
const tmp = mkdtempSync("/private/tmp/shem-keep-log-")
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

  if (process.argv.includes("--mutants")) {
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
