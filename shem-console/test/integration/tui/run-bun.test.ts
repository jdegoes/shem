// Ticket 333, integration: the TUI tier's runner (test/system/tui/run.mjs) fails clearly when Bun 1.3.14 or later is
// missing: an older Bun, or none at all, stops it before any frames file runs, naming the version it needs.
import { assert, describe, it } from "vitest"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PACKAGE } from "../../fixture/shem-dev.ts"

const runner = (bun: string) => spawnSync(process.execPath, [join(PACKAGE, "test", "system", "tui", "run.mjs")], { encoding: "utf8", env: { ...process.env, SHEM_CONSOLE_BUN: bun } })

describe("the TUI tier's runner", () => {
  it("refuses an older Bun, and a missing one, naming the version it needs", () => {
    const dir = mkdtempSync(join(tmpdir(), "shem-console-bun-"))
    try {
      for (const [v, ok] of [["1.2.20", false], ["1.3.13", false], ["0.9.0", false]] as const) {
        const fake = join(dir, `bun-${v}`)
        writeFileSync(fake, `#!/bin/sh\n[ "$1" = --version ] && { echo ${v}; exit 0; }\nexit 9\n`)
        chmodSync(fake, 0o755)
        const r = runner(fake)
        assert.strictEqual(r.status === 0, ok, v)
        assert.match(r.stderr, /the frames need Bun 1\.3\.14 or later/, v)
        assert.include(r.stderr, v)
      }
      const r = runner(join(dir, "no-bun-here"))
      assert.strictEqual(r.status, 1)
      assert.match(r.stderr, /the frames need Bun 1\.3\.14 or later .*not found/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
