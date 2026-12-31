// `shem console` with no shem-console package to run (ticket 400). `$SHEM_CONSOLE` set to a folder that holds none: the
// command fails (exit 2, a mistake) naming the variable, the folder and the file it looked for, quoted, and runs nothing
// else (no fallback). Unset, the words say how to install it (`consoleMissing`, checked directly: in a checkout the
// sibling `code/shem-console` is found, so the command itself would start the console).
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { consoleMissing, consolePackage } from "../src/shem/cli/console.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const dir = tempDir(join(root, ".cli-console-test-"))

{
  const name = "cli-console: $SHEM_CONSOLE naming a folder with no package fails naming the variable, the folder and its package.json, quoted"
  const missing = join(dir, "no-shem-console")
  const empty = join(dir, "empty")
  mkdirSync(empty)
  for (const given of [missing, empty]) {
    assert.equal(consolePackage({ SHEM_CONSOLE: given }, dir), undefined, `${given}: a package was found`)
    const r = spawnSync(process.execPath, [bin, "console"], { cwd: dir, env: { ...process.env, SHEM_CONSOLE: given }, encoding: "utf8", timeout: 60_000 })
    assert.equal(r.status, 2, `${given}: exit ${r.status}, stderr ${r.stderr}`)
    const want = `$SHEM_CONSOLE names ${JSON.stringify(given)}, which holds no shem-console package (no ${JSON.stringify(join(given, "package.json"))})`
    assert.ok(r.stderr.includes(want), `${given}: ${JSON.stringify(r.stderr)} does not say ${JSON.stringify(want)}`)
    assert.ok(!r.stderr.includes("npm install"), `${given}: the words read as a missing install: ${r.stderr}`)
  }
  // (a relative folder is named resolved, as it was looked in)
  assert.equal(consoleMissing({ SHEM_CONSOLE: "rel/x" }), `$SHEM_CONSOLE names ${JSON.stringify(resolve("rel/x"))}, which holds no shem-console package (no ${JSON.stringify(resolve("rel/x", "package.json"))})`)
  ok(name)
}
{
  const name = "cli-console: with $SHEM_CONSOLE unset or empty, the words say how to install shem-console"
  const install = "shem-console is not installed: npm install shem-console (or give its folder in $SHEM_CONSOLE)"
  assert.equal(consoleMissing({}), install)
  assert.equal(consoleMissing({ SHEM_CONSOLE: "" }), install)
  ok(name)
}
