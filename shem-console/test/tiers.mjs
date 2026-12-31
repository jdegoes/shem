// The console package's tiers (ticket 335): what `npm test` and `npm run properties` run, in order, each a shell
// command run in the package. test/run.mjs runs them; test/unit/test-scripts.test.ts checks the order.
//
// `planted`: the tier's planted file, which fails (or hangs) only when `$SHEM_CONSOLE_PLANT` (or
// `$SHEM_CONSOLE_PLANT_HANG`) names the tier; `node test/run.mjs --planted` runs each tier on that file alone, so
// test/integration/test-run.test.ts proves the runner on the real tiers' commands in seconds.

/** The build before the tiers: ../shem rebuilt when stale (test/shem-build.mjs, ticket 409), the copy of it, and the
 *  type check. Not run with --planted. */
export const BUILD = { name: "build", command: "node test/shem-build.mjs && npm run reinstall && tsc -p ." }

/** `npm test`'s tiers, in order. */
export const TEST = [
  { name: "unit", command: "vitest run --project unit", planted: "test/unit/planted.test.ts" },
  { name: "integration", command: "vitest run --project integration", planted: "test/integration/planted.test.ts" },
  { name: "web", command: "vitest run --project web", planted: "test/system/web/planted.walk.ts" },
  { name: "tui", command: "node test/system/tui/run.mjs", planted: "--only planted.frames.ts" },
  { name: "parity", command: "vitest run --project parity", planted: "test/system/planted-parity.test.ts" },
  { name: "acceptance", command: "vitest run --project acceptance", planted: "test/acceptance/planted.test.ts" }
]

/** `npm run properties`' tiers, in order: the full Story.check and Story.explore budgets, the timing budgets
 *  (medians), and the walks on Firefox and WebKit. (Overview on a Golem server past 10 000 agents is `npm run golem`,
 *  test/golem/run.mjs: not a tier, as it is expected to fail until tickets 106 and 109; decision 1021.) */
export const PROPERTIES = [
  { name: "unit (full budgets)", command: "SHEM_CONSOLE_FULL=1 vitest run --project unit", planted: "test/unit/planted.test.ts" },
  { name: "web timing", command: "SHEM_CONSOLE_FULL=1 vitest run --project web timing --silent=false", planted: "test/system/web/planted.walk.ts" },
  { name: "web on Firefox", command: "SHEM_CONSOLE_BROWSER=firefox vitest run --project web", planted: "test/system/web/planted.walk.ts" },
  { name: "web on WebKit", command: "SHEM_CONSOLE_BROWSER=webkit vitest run --project web", planted: "test/system/web/planted.walk.ts" },
  { name: "tui timing", command: "node test/system/tui/run.mjs --timing", planted: "--only planted.frames.ts" },
  // (ticket 200: the integration tier's full cases, the cost notice on a Miniflare through shem-cloudflare's harness)
  { name: "integration (full)", command: "SHEM_CONSOLE_FULL=1 vitest run --project integration", planted: "test/integration/planted.test.ts" }
]
