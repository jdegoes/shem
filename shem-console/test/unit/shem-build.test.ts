// Ticket 409, unit: the build tier rebuilds ../shem when its dist/ is missing or older than a file under its src/.
// Planted: a fake shem package in a temporary folder, whose `build` script writes dist/ and counts its runs; touching a
// src file makes the next run rebuild it, and a current dist/ is left alone.
import { assert, describe, it } from "@effect/vitest"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
// @ts-expect-error (a plain .mjs module, no types)
import { staleness } from "../shem-build.mjs"
// @ts-expect-error (a plain .mjs module, no types)
import { BUILD } from "../tiers.mjs"

const SCRIPT = join(import.meta.dirname, "..", "shem-build.mjs")

/** A fake shem package: src/a.ts, and a build that writes dist/a.js and appends to builds.txt. */
const fake = () => {
  const dir = mkdtempSync(join(tmpdir(), "shem-console-shem-build-"))
  mkdirSync(join(dir, "src", "shem"), { recursive: true })
  writeFileSync(join(dir, "src", "shem", "a.ts"), "export const a = 1\n")
  writeFileSync(join(dir, "build.mjs"), [
    `import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs"`,
    `rmSync("dist", { recursive: true, force: true }); mkdirSync("dist"); writeFileSync("dist/a.js", "export const a = 1\\n")`,
    `appendFileSync("builds.txt", "built\\n")`
  ].join("\n"))
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fake-shem", private: true, scripts: { build: "node build.mjs" } }))
  return dir
}
const builds = (dir: string) => { try { return readFileSync(join(dir, "builds.txt"), "utf8").split("\n").filter(Boolean).length } catch { return 0 } }
const run = (dir: string) => execFileSync("node", [SCRIPT, dir], { encoding: "utf8" })

describe("the build tier rebuilds a stale shem (ticket 409)", () => {
  it("runs before the copy of ../shem", () => {
    assert.match(BUILD.command, /^node test\/shem-build\.mjs && npm run reinstall && tsc -p \.$/)
  })

  it("rebuilds a missing dist/, then leaves a current one; a touched src file rebuilds it again", () => {
    const dir = fake()
    try {
      assert.strictEqual(staleness(dir), "dist/ is missing")
      assert.match(run(dir), /dist\/ is missing; rebuilding it/)
      assert.strictEqual(builds(dir), 1)

      assert.strictEqual(staleness(dir), undefined)
      assert.match(run(dir), /dist\/ is current/)
      assert.strictEqual(builds(dir), 1, "a current dist/ is not rebuilt")

      // (an hour-old build, then a src file touched now, as a merge does)
      const hourAgo = new Date(Date.now() - 3_600_000), now = new Date()
      utimesSync(join(dir, "dist", "a.js"), hourAgo, hourAgo)
      utimesSync(join(dir, "src", "shem", "a.ts"), now, now)
      assert.strictEqual(staleness(dir), "src/shem/a.ts newer than dist/")
      assert.match(run(dir), /src\/shem\/a\.ts newer than dist\/; rebuilding it \(npm run build\)/)
      assert.strictEqual(builds(dir), 2)
      assert.strictEqual(staleness(dir), undefined, "the rebuild leaves dist/ current")
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
