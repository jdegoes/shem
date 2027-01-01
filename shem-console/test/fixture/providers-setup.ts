// The globalSetup of the projects whose files start provider servers (ticket 525, test/fixture/providers.ts): one
// folder of claims per run, so each provider's reinstall and build runs once in it, removed at the run's end. The
// teardown prints each step's time ("[providers] npm run build in …: 8.4 s"), the measure of providers.ts's `WAIT`.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TestProject } from "vitest/node"

export default (project: TestProject) => {
  const run = mkdtempSync(join(tmpdir(), "shem-console-providers-"))
  project.provide("shemProviderRun", run)
  return () => {
    for (const f of readdirSync(run).filter((f) => f.endsWith(".done")).sort()) {
      const { what, ms } = JSON.parse(readFileSync(join(run, f), "utf8")) as { what: string; ms: number }
      console.log(`[providers] ${what}: ${(ms / 1000).toFixed(1)} s`)
    }
    rmSync(run, { recursive: true, force: true })
  }
}
