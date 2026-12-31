// The Node tiers as vitest projects (decision 916): unit (no DOM, no FFI), integration (a throwaway `shem dev`) and
// the web system tier (Playwright's library and Chromium), and parity. The TUI's frames run on Bun (test/system/tui/run.mjs).
// `SHEM_CONSOLE_FULL=1` (npm run properties) gives the full property budgets and adds the timing files.
import { defineConfig } from "vitest/config"

const full = process.env.SHEM_CONSOLE_FULL === "1"

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["test/unit/**/*.test.ts", "test/unit/tui/**/*.play.ts"], testTimeout: full ? 600_000 : 60_000 } },
      { test: { name: "integration", include: ["test/integration/**/*.test.ts"], testTimeout: 120_000, hookTimeout: 120_000, fileParallelism: false } },
      {
        test: {
          name: "web",
          include: ["test/system/web/**/*.walk.ts"],
          exclude: full ? [] : ["test/system/web/**/*-timing.walk.ts"],
          testTimeout: 180_000, hookTimeout: 120_000, fileParallelism: false
        }
      },
      // parity between the hosts (ticket 334): the web in Playwright, the terminal on Bun (test/system/parity-tui.ts)
      { test: { name: "parity", include: ["test/system/parity.test.ts", "test/system/planted-parity.test.ts"], testTimeout: 180_000, hookTimeout: 180_000, fileParallelism: false } },
      // Overview on a real Golem server past 10 000 agents (ticket 198): only under code/shem-golem's harness, which
      // npm run golem starts (test/golem/run.mjs; decision 1021)
      { test: { name: "golem", include: ["test/golem/**/*.test.ts"], testTimeout: 3_600_000, hookTimeout: 180_000, fileParallelism: false } },
      // the acceptance tests that are ready (#269, #380): none yet, beside the tier's planted failure (ticket 335)
      { test: { name: "acceptance", include: ["test/acceptance/**/*.test.ts"], testTimeout: 600_000, hookTimeout: 180_000, fileParallelism: false } }
    ]
  }
})
