// Miniflare, as the tests use it, with its temporary folder inside one of the test's own (test/temp.mjs), deleted
// when the test's process exits.
//
// Miniflare makes `miniflare-<random>` in the temporary folder and removes it at `dispose()` without waiting
// (fire and forget): a test that exits just after `dispose()`, as most do, leaves it behind, more often the more
// loaded the machine. Miniflare takes that folder from `os.tmpdir()` (TMPDIR) when it is made, so here it is made
// with TMPDIR pointing into a folder of the test's own for that moment.
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Miniflare as Unwrapped } from "miniflare"
import { tempDir } from "./temp.mjs"
export * from "miniflare"

export class Miniflare extends Unwrapped {
  constructor(options) {
    const before = process.env.TMPDIR
    process.env.TMPDIR = tempDir(join(tmpdir(), "shem-cf-mf-"))
    try { super(options) }
    finally { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before }
  }
}
