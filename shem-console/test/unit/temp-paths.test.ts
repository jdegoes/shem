// Ticket 435, unit: no test file names a fixed temporary directory (the macOS path or the Unix one), so no tier fails
// on another OS before it starts; temporary paths come from os.tmpdir(). The Golem tier keeps its logs under it
// (test/golem/where.mjs), and skips with a reason only on CI when no declared Golem binary is there (decision 1125).
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { assert, describe, it } from "@effect/vitest"
// @ts-expect-error (a plain .mjs module, no types)
import { ciSkip, keptDir } from "../golem/where.mjs"
// (the pattern shared with shem-golem's own guard, ticket 436: one copy, there)
// @ts-expect-error (a plain .mjs module, no types)
import { fixedTemps as fixedIn } from "../../../shem-golem/scripts/temp-paths.mjs"

const root = join(import.meta.dirname, "..", "..")
// (built from parts, so this file does not name them itself)
const TMP = "tmp"

/** The `file:line: text` of each line in `files` (path, text) naming a fixed temporary directory. */
export const fixedTemps = (files: ReadonlyArray<readonly [string, string]>): ReadonlyArray<string> => fixedIn(files)

const files = (dir: string): ReadonlyArray<string> => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === "node_modules" ? [] : files(join(dir, e.name)))
    : /\.(ts|mts|mjs|js|sh)$/.test(e.name) ? [join(dir, e.name)] : [])

describe("temporary paths (#435)", () => {
  it("no test file names a fixed temporary directory", () => {
    const all = files("test").map((f) => [relative(root, join(root, f)), readFileSync(join(root, f), "utf8")] as const)
    assert.deepStrictEqual(fixedTemps(all), [], "take the directory from os.tmpdir() (or a mkdtemp under it)")
  })

  it("planted: the macOS path, a quoted Unix path and a bare one are caught; a tmpdir() path is not", () => {
    const planted: ReadonlyArray<readonly [string, string]> = [
      ["a.mjs", `const KEPT = "/private/${TMP}/shem-console-golem"`],
      ["b.ts", `writeFileSync('/${TMP}/x.log', "")`],
      ["c.sh", `cd "/${TMP}"`],
      ["d.ts", `const dir = join(tmpdir(), "shem-console-golem")`]
    ]
    assert.deepStrictEqual(fixedTemps(planted).map((s) => s.split(":")[0]), ["a.mjs", "b.ts", "c.sh"])
  })

  it("the Golem tier's logs go under the OS's temporary directory, or SHEM_CONSOLE_GOLEM_LOGS", () => {
    assert.strictEqual(keptDir({}, "/base"), join("/base", "shem-console-golem"))
    assert.strictEqual(keptDir({ SHEM_CONSOLE_GOLEM_LOGS: "/elsewhere" }, "/base"), "/elsewhere")
  })

  it("the Golem tier skips only on CI, and only with no declared binary (decision 1125)", () => {
    const refusal = "the Golem binary /x/golem does not exist"
    assert.strictEqual(ciSkip({ CI: "true" }, refusal), `skipped on CI, which has no Golem server: ${refusal}`)
    assert.strictEqual(ciSkip({}, refusal), undefined, "a missing binary off CI stays the harness's failure")
    assert.strictEqual(ciSkip({ CI: "1" }, refusal), undefined, "only CI=true, as GitHub Actions sets it")
    assert.strictEqual(ciSkip({ CI: "true" }, undefined), undefined, "a CI runner with the binary runs the tier")
  })
})
