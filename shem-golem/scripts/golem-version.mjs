// The suite runs the Golem this repository declares (env.mjs's GOLEM_VERSION; decision 515, ported from ticket 32's
// gate): on 2026-12-18 full runs ran on whatever Golem was installed as `golem`, not the one the notes were written for.
// The binary is GOLEM_BIN when set, else ~/.tmp/shem-golem-<GOLEM_VERSION>/bin/golem (Shem's own install: the release
// binary behind a wrapper giving it a CLI config directory of its own, never ~/.golem or ~/.local/bin's `golem`);
// `<bin> --version` must say that version, or the run is refused, naming both. golem-server.mjs and test.sh put the binary first on
// PATH as `golem` (a link in shimDir(), made here, under the harness's root: temp-root.mjs, ticket 436), so every script
// and Golem CLI call a run makes uses it.
// - golem-version: the binary found and its version the declared one;
// Mutants (`--mutants`): `version-unchecked`, golem-server.mjs given a binary that says another version (GOLEM_BIN, a
// stand-in answering another version) must refuse before starting a server, naming both versions; `bin-missing`, a
// GOLEM_BIN that does not exist, naming it.
//   node scripts/golem-version.mjs [--path | --mutants]   (--path: the shim directory, for test.sh's PATH)
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { GOLEM_VERSION } from "./env.mjs"
import { tempRoot, tempRootRefusal } from "./temp-root.mjs"

/** The binary the declared version is run from. */
export const golemBin = (env = process.env) => env.GOLEM_BIN || join(homedir(), ".tmp", `shem-golem-${GOLEM_VERSION}`, "bin", "golem")
/** Where the link `golem` to that binary is kept, one per version, under the harness's root (temp-root.mjs). */
export const shimDir = (env = process.env) => join(tempRoot(env), `shem-golem-bin-${GOLEM_VERSION}`)

/** Why `bin` is not the declared Golem, or undefined. */
export const versionRefusal = (bin) => {
  if (!existsSync(bin)) return `the Golem binary ${bin} does not exist (GOLEM_VERSION ${GOLEM_VERSION}: install it there, as shem-golem's README says, or set GOLEM_BIN)`
  let said
  try { said = execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] }).trim() } catch (e) {
    return `${bin} --version failed: ${String(e.stderr ?? e.message).trim().slice(0, 200)}`
  }
  // (the CLI names itself by the file it was run as: `golem-1.6 1.6.4` for golem-1.6.4; the version is the last word)
  return /^golem\S* /.test(said) && said.split(/\s+/).at(-1) === GOLEM_VERSION ? undefined : `${bin} says "${said}", the repository declares golem ${GOLEM_VERSION} (env.mjs's GOLEM_VERSION)`
}

/** The declared Golem, checked, linked as shimDir()/golem; or its refusal. */
export const pinnedGolem = (env = process.env) => {
  const rootWhy = tempRootRefusal(env)
  if (rootWhy !== undefined) return { refusal: rootWhy }
  const bin = golemBin(env)
  const why = versionRefusal(bin)
  if (why !== undefined) return { refusal: why }
  // (the link made anew beside and renamed into place, so a concurrent run never sees it missing)
  const SHIM_DIR = shimDir(env)
  mkdirSync(SHIM_DIR, { recursive: true })
  const link = join(SHIM_DIR, "golem")
  let current
  try { current = readlinkSync(link) } catch {}
  if (current !== bin) {
    const fresh = `${link}.${process.pid}`
    rmSync(fresh, { force: true }); symlinkSync(bin, fresh); renameSync(fresh, link)
  }
  return { bin, dir: SHIM_DIR, version: GOLEM_VERSION }
}

const main = process.argv[1] === fileURLToPath(import.meta.url)
if (main && process.argv[2] === "--path") {
  const p = pinnedGolem()
  if (p.refusal) { console.log(`not ok - golem-version: ${p.refusal}`); process.exit(1) }
  console.log(p.dir)
} else if (main) {
  const p = pinnedGolem()
  let failed = false
  if (p.refusal) { console.log(`not ok - golem-version: ${p.refusal}`); failed = true } else console.log(`ok - golem-version: golem ${p.version} (${p.bin})`)
  if (process.argv[2] === "--mutants") {
    const D = join(dirname(fileURLToPath(import.meta.url)), "..")
    const base = join(homedir(), ".tmp")
    mkdirSync(base, { recursive: true })
    const tmp = mkdtempSync(join(base, "golem-version-"))
    try {
      const fake = join(tmp, "golem")
      const other = GOLEM_VERSION === "1.6.0" ? "1.6.1" : "1.6.0"
      writeFileSync(fake, `#!/bin/sh\necho 'golem ${other}'\n`); chmodSync(fake, 0o755)
      const cases = [
        ["version-unchecked", fake, [`says "golem ${other}"`, `golem ${GOLEM_VERSION}`]],
        ["bin-missing", join(tmp, "missing"), [join(tmp, "missing")]]
      ]
      for (const [name, bin, names] of cases) {
        // (golem-server.mjs itself, as a run starts it: it must refuse before any server, and run nothing)
        const marker = join(tmp, `${name}.ran`)
        const r = spawnSync(process.execPath, [join(D, "scripts", "golem-server.mjs"), "--", "touch", marker], { cwd: D, encoding: "utf8", timeout: 60_000, env: { ...process.env, GOLEM_BIN: bin } })
        const out = `${r.stdout}${r.stderr}`
        const caught = r.status !== 0 && !existsSync(marker) && names.every((n) => out.includes(n))
        console.log(caught ? `ok - golem-version mutant ${name} caught: ${out.trim().split("\n").filter((l) => l.includes("golem-version")).join(" ").slice(0, 300)}`
          : `not ok - golem-version mutant ${name} not caught (exit ${r.status}, ran ${existsSync(marker)}): ${out.trim().slice(-300)}`)
        if (!caught) failed = true
      }
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  }
  process.exit(failed ? 1 : 0)
}
