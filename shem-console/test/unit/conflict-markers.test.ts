// Ticket 335, unit: no merge conflict marker is left in the tracked tree. `git grep` over the whole repository (its
// top level: the full repository here, `code/` alone in jdegoes/shem) for a line that is a marker: `<<<<<<< `,
// `||||||| ` or `>>>>>>> ` at its start, or `=======` alone; the rule of console/mocks/lint-literals.mjs. Prose that
// quotes a marker (in backticks, or indented) is no marker. A marker planted in a temporary repository fires and is
// named by file and line; the quoted forms do not.
import { assert, describe, it } from "@effect/vitest"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** A conflict marker line (lint-literals.mjs's rule). */
export const MARKER = "^(<{7}|>{7}|\\|{7})( |$)|^={7}$"

/** Every marker line tracked in the repository holding `dir`: `file:line: text`. */
export const markersIn = (dir: string): ReadonlyArray<string> => {
  const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8" }).trim()
  const r = spawnSync("git", ["grep", "-n", "-E", MARKER, "--", ".", ":(exclude,glob)**/node_modules/**"], { cwd: top, encoding: "utf8" })
  if (r.status === 1) return []
  if (r.status !== 0) throw new Error(`git grep failed: ${r.stderr}`)
  return r.stdout.trim().split("\n")
}

describe("conflict markers", () => {
  it("none in the tracked tree", () => {
    assert.deepStrictEqual(markersIn(import.meta.dirname), [])
  })

  it("a planted marker fires, named by file and line; quoted ones do not", () => {
    const repo = mkdtempSync(join(tmpdir(), "shem-console-markers-"))
    try {
      const git = (...args: Array<string>) => execFileSync("git", args, { cwd: repo, encoding: "utf8" })
      git("init", "-q")
      const marker = (c: string) => c.repeat(7)
      writeFileSync(join(repo, "prose.md"), [
        "A quoted marker, `" + marker("<") + " HEAD`, in backticks.",
        "    " + marker("="),
        "  " + marker(">") + " theirs",
        "Not alone: " + marker("=") + " here"
      ].join("\n") + "\n")
      writeFileSync(join(repo, "code.ts"), ["const a = 1", marker("<") + " HEAD", "const b = 2", marker("="), "const b = 3", marker(">") + " other", marker("|") + " base"].join("\n") + "\n")
      git("add", ".")
      assert.deepStrictEqual(markersIn(repo), [
        `code.ts:2:${marker("<")} HEAD`, `code.ts:4:${marker("=")}`, `code.ts:6:${marker(">")} other`, `code.ts:7:${marker("|")} base`
      ])
      git("rm", "-q", "--cached", "code.ts")
      assert.deepStrictEqual(markersIn(repo), [], "an untracked file is not checked, and the prose has none")
    } finally { rmSync(repo, { recursive: true, force: true }) }
  })
})
