// The console package's tiers (ticket 335): what `npm test` and `npm run properties` run, in order, each a shell
// command run in the package. test/run.mjs runs them; test/unit/test-scripts.test.ts checks the order.
//
// `planted`: the tier's planted file, which fails (or hangs) only when `$SHEM_CONSOLE_PLANT` (or
// `$SHEM_CONSOLE_PLANT_HANG`) names the tier; `node test/run.mjs --planted` runs each tier on that file alone, so
// test/integration/test-run.test.ts proves the runner on the real tiers' commands in seconds.
//
// For `--changed <base>` (ticket 437, test/changed.mjs): `extends`, the plain tier a properties tier runs beside
// (it runs only where that one does, on its files); `filter`, the command's own file filter, which the chosen files
// must match.
//
// `browser`: the browser a tier walks in (ticket 591): test/run.mjs calibrates its factor for that browser's timeouts
// before the build (test/calibrate.mjs) and gives it to the tier as `$SHEM_CONSOLE_FACTOR`.

/** The build before the tiers: ../shem rebuilt when stale (test/shem-build.mjs, ticket 409), the copy of it, and the
 *  type check. Not run with --planted. */
export const BUILD = { name: "build", command: "node test/shem-build.mjs && npm run reinstall && tsc -p ." }

/** `npm test`'s tiers, in order. */
export const TEST = [
  { name: "unit", command: "vitest run --project unit", planted: "test/unit/planted.test.ts" },
  { name: "integration", command: "vitest run --project integration", planted: "test/integration/planted.test.ts" },
  { name: "web", browser: "chromium", command: "vitest run --project web", planted: "test/system/web/planted.walk.ts" },
  { name: "tui", command: "node test/system/tui/run.mjs", planted: "--only planted.frames.ts" },
  { name: "parity", browser: "chromium", command: "vitest run --project parity", planted: "test/system/planted-parity.test.ts" },
  { name: "acceptance", command: "vitest run --project acceptance", planted: "test/acceptance/planted.test.ts" }
]

/** `npm run properties`' tiers, in order: the full Story.check and Story.explore budgets, the timing budgets
 *  (medians), the walks on Firefox and WebKit, the full integration, the actor detail on a throwaway Golem
 *  server (ticket 202), and the Events screen on a throwaway Cluster server (ticket 221). (Overview on a Golem server past 10 000 agents is `npm run golem`,
 *  test/golem/run.mjs: not a tier, as it is expected to fail until tickets 106 and 109; decision 1021.) */
export const PROPERTIES = [
  { name: "unit (full budgets)", command: "SHEM_CONSOLE_FULL=1 vitest run --project unit", planted: "test/unit/planted.test.ts", extends: "unit" },
  { name: "web timing", browser: "chromium", command: "SHEM_CONSOLE_FULL=1 vitest run --project web timing --silent=false", planted: "test/system/web/planted.walk.ts", extends: "web", filter: "timing" },
  { name: "web on Firefox", browser: "firefox", command: "SHEM_CONSOLE_BROWSER=firefox vitest run --project web", planted: "test/system/web/planted.walk.ts", extends: "web" },
  { name: "web on WebKit", browser: "webkit", command: "SHEM_CONSOLE_BROWSER=webkit vitest run --project web", planted: "test/system/web/planted.walk.ts", extends: "web" },
  { name: "tui timing", command: "node test/system/tui/run.mjs --timing", planted: "--only planted.frames.ts", extends: "tui" },
  // (ticket 200: the integration tier's full cases, the cost notice on a Miniflare through shem-cloudflare's harness;
  //  ticket 197: the capability map against each provider's own throwaway server, capabilities-providers.test.ts)
  { name: "integration (full)", command: "SHEM_CONSOLE_FULL=1 vitest run --project integration", planted: "test/integration/planted.test.ts", extends: "integration" },
  // (ticket 202: the actor detail's Golem ask on a real Golem server, a throwaway one of shem-golem's harness, its
  //  log kept gzipped; test/golem/detail.mjs)
  { name: "golem actor detail", command: "node test/golem/detail.mjs", planted: "test/golem/planted.test.ts", extends: "golem" },
  // (ticket 221: the Events screen's polling fallback on a throwaway Cluster server of shem-cluster's harness,
  //  test/fixture/cluster.ts; the events walk only)
  { name: "web on Cluster", browser: "chromium", command: "SHEM_CONSOLE_CLUSTER=1 vitest run --project web events.walk", planted: "test/system/web/planted.walk.ts", extends: "web", filter: "events.walk" }
]

/** `--tiers <names>` (ticket 510, decision 1264): the tiers of `all` that `spec` names, a comma-separated list of
 *  tier names, in `all`'s order. A name that is none of them, or an empty list, throws, naming the tiers there are. */
export const selectTiers = (all, spec) => {
  const names = spec.split(",").map((n) => n.trim()).filter((n) => n !== "")
  const there = all.map((t) => `"${t.name}"`).join(", ")
  if (names.length === 0) throw new Error(`--tiers <names>: name at least one tier, of ${there}`)
  const unknown = names.filter((n) => !all.some((t) => t.name === n))
  if (unknown.length > 0) throw new Error(`--tiers: no tier ${unknown.map((n) => `"${n}"`).join(", ")}; the tiers are ${there}`)
  return all.filter((t) => names.includes(t.name))
}
