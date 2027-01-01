// Miniflare, as the tests use it, with its temporary folder inside one of the test's own (test/temp.mjs), deleted
// when the test's process exits.
//
// Miniflare makes `miniflare-<random>` in the temporary folder and removes it at `dispose()` without waiting
// (fire and forget): a test that exits just after `dispose()`, as most do, leaves it behind, more often the more
// loaded the machine. Miniflare takes that folder from `os.tmpdir()` (TMPDIR) when it is made, so here it is made
// with TMPDIR pointing into a folder of the test's own for that moment.
//
// The Workers runtime (workerd) is given a TMPDIR of the test's own too (`unsafeRuntimeEnv`, ticket 518): its SQLite
// makes its temporary files there (`etilqs_<random>`), unlinking each as it opens it, and a runtime killed in between
// (`dispose()` kills it) left one in the runner's TMPDIR, which fails the file. test/miniflare-temp-check.mjs checks it.
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Miniflare as Unwrapped } from "miniflare"
import { tempDir } from "./temp.mjs"
export * from "miniflare"

export class Miniflare extends Unwrapped {
  constructor(options) {
    const before = process.env.TMPDIR
    process.env.TMPDIR = tempDir(join(tmpdir(), "shem-cf-mf-"))
    try { super({ ...options, unsafeRuntimeEnv: { TMPDIR: tempDir(join(before ?? tmpdir(), "shem-cf-mf-rt-")), ...options?.unsafeRuntimeEnv } }) }
    finally { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before }
  }
}
