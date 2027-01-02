// The Node tiers as vitest projects (decision 916): unit (no DOM, no FFI), integration (a throwaway `shem dev`) and
// the web system tier (Playwright's library and Chromium), and parity. The TUI's frames run on Bun (test/system/tui/run.mjs).
// `SHEM_CONSOLE_FULL=1` (npm run properties) gives the full property budgets and adds the timing files.
//
// Files in parallel (ticket 438): integration and web run their files side by side. Each file starts its own servers
// (test/fixture/shem-dev.ts: its own folder, its own free port, its own store; the console's own saved-views file) and
// its own browser, so files share nothing but the machine, which the runner's lock gives one run at a time. Up to `workers(n)` at a
// time: n, measured on a 32-core machine (the ticket's Log), and never more than half the machine's cores (a CI
// runner's 3 or 4 give 1 or 2). `$SHEM_CONSOLE_WORKERS` sets it, to measure. What stays one file at a time, and why:
// - web under SHEM_CONSOLE_FULL (the web timing tier, whose budgets assume an idle machine);
// - parity, golem and acceptance: not measured in parallel (ticket 438 covers integration and web). Parity has one
//   file beside its planted one, acceptance none beside its planted one, and golem's run on a throwaway Golem
//   server (the overview's past 10 000 agents, under test/golem/run.mjs's memory guard).
//
// No pooled connections (ticket 508): every project that talks to a server runs test/fixture/no-keep-alive.ts first,
// so each fetch in its process closes its connection after the answer, and none can go stale while a test blocks
// its event loop (the sync `dev.shem`). Unit starts no server and fetches nothing that could.
//
// The browser tiers' timeouts (web, parity) are scaled by the runner's factor (ticket 591, test/system/web/bounds.ts):
// 1 locally, calibrated on CI.
import { availableParallelism } from "node:os"
import { defineConfig } from "vitest/config"
import { scaled } from "./test/system/web/bounds.ts"

const full = process.env.SHEM_CONSOLE_FULL === "1"
const workers = (n: number) =>
  process.env.SHEM_CONSOLE_WORKERS !== undefined ? Number(process.env.SHEM_CONSOLE_WORKERS) : Math.max(1, Math.min(n, Math.floor(availableParallelism() / 2)))
const setupFiles = ["test/fixture/no-keep-alive.ts"]
// One install of each provider's copy of Shem per run (ticket 525): the run's folder of claims, for the projects whose
// files start provider servers (test/fixture/providers.ts)
const globalSetup = ["test/fixture/providers-setup.ts"]

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["test/unit/**/*.test.ts", "test/unit/tui/**/*.play.ts"], testTimeout: full ? 600_000 : 60_000 } },
      { test: { name: "integration", include: ["test/integration/**/*.test.ts"], testTimeout: 120_000, hookTimeout: 120_000, maxWorkers: workers(8), setupFiles, globalSetup } },
      {
        test: {
          name: "web",
          include: ["test/system/web/**/*.walk.ts"],
          exclude: full ? [] : ["test/system/web/**/*-timing.walk.ts"],
          testTimeout: scaled(180_000), hookTimeout: scaled(120_000), setupFiles, globalSetup,
          ...(full ? { fileParallelism: false } : { maxWorkers: workers(6) })
        }
      },
      // parity between the hosts (ticket 334): the web in Playwright, the terminal on Bun (test/system/parity-tui.ts)
      { test: { name: "parity", include: ["test/system/parity.test.ts", "test/system/planted-parity.test.ts"], testTimeout: scaled(180_000), hookTimeout: scaled(180_000), fileParallelism: false, setupFiles } },
      // Overview on a real Golem server past 10 000 agents (ticket 198): only under code/shem-golem's harness, which
      // npm run golem starts (test/golem/run.mjs; decision 1021)
      { test: { name: "golem", include: ["test/golem/**/*.test.ts"], testTimeout: 3_600_000, hookTimeout: 180_000, fileParallelism: false, setupFiles } },
      // the acceptance tests that are ready (#269, #380): none yet, beside the tier's planted failure (ticket 335)
      { test: { name: "acceptance", include: ["test/acceptance/**/*.test.ts"], testTimeout: 600_000, hookTimeout: 180_000, fileParallelism: false, setupFiles } }
    ]
  }
})
