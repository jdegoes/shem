// Ticket 198, decision 1021: `npm run golem`'s memory guard (test/golem/run.mjs), on its planted load and no Golem.
// With a threshold of 0.1 GiB, the planted parent and its child holding about 256 MiB (test/golem/hog.mjs, neither
// ending on its own) pass it: the guard says so, stops both by PID (the child too, orphaned once its parent is gone)
// and exits 4.
import { assert, describe, it } from "@effect/vitest"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const PACKAGE = join(import.meta.dirname, "..", "..")
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

describe("npm run golem's memory guard", () => {
  it("stops the run's processes past its threshold, by PID, and exits 4", async () => {
    const dir = mkdtempSync(join(tmpdir(), "shem-console-guard-"))
    const pids = join(dir, "pids")
    try {
      const child = spawn(process.execPath, [join(PACKAGE, "test", "golem", "run.mjs"), "--planted-guard"], {
        cwd: PACKAGE, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, SHEM_CONSOLE_GOLEM_OK: "1", SHEM_CONSOLE_GOLEM_RSS_GB: "0.1", SHEM_CONSOLE_PLANT_PIDS: pids }
      })
      let out = ""
      child.stdout.on("data", (b) => { out += b })
      child.stderr.on("data", (b) => { out += b })
      const code = await new Promise<number | null>((done) => child.on("exit", (c) => done(c)))
      assert.strictEqual(code, 4, out)
      assert.match(out, /not ok - golem-memory-guard: the run's processes reached [\d.]+ GiB of RSS, past 0\.1 GiB/)
      const planted = readFileSync(pids, "utf8").trim().split(/\s+/).map(Number)
      assert.strictEqual(planted.length, 2, "the parent and its child both started")
      for (const p of planted) assert.isFalse(alive(p), `planted process ${p} stopped`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)
})
