// Ticket 416: a play over real I/O is made through `overIo` (test/fixture/settled.ts), which settles its reads and
// guards every check against reading a screen drawn before Shem answered. Tickets 410 and 416 were each a check that
// read straight after a make; this keeps the next one from being written. A file that reads mid-flight on purpose is
// listed, with its reason.
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { assert, describe, it } from "@effect/vitest"

const root = join(import.meta.dirname, "..", "..")
/** The tiers whose plays run over a real Shem. */
const tiers = ["test/integration", "test/golem"]
const exempt: Readonly<Record<string, string>> = {
  "test/integration/settled.test.ts": "it reads mid-flight on purpose, to show what `settledIo` waits for"
}

const files = (dir: string): ReadonlyArray<string> => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [])

describe("plays over real I/O are made through overIo (#416)", () => {
  it("every Play.make and Play.fromCase in the I/O tiers is inside overIo", () => {
    const bare = tiers.flatMap(files).filter((f) => exempt[relative(root, join(root, f))] === undefined).flatMap((f) =>
      readFileSync(join(root, f), "utf8").split("\n").flatMap((line, i) =>
        /Play\.(make|fromCase)\(/.test(line) && !/overIo\([^)]*Play\.(make|fromCase)\(/.test(line) ? [`${f}:${i + 1}: ${line.trim()}`] : []))
    assert.deepStrictEqual(bare, [], "make these through overIo (test/fixture/settled.ts)")
  })

  it("the files it exempts still exist", () => {
    for (const f of Object.keys(exempt)) assert.doesNotThrow(() => readFileSync(join(root, f)), f)
  })
})
