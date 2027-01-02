// Ticket 335, unit: the package's `test` and `properties` scripts run the tier runner (test/run.mjs), whose tiers
// (test/tiers.mjs) are in the order the ticket gives; every tier has its planted file; and the TUI tier's runner lists
// every `*.frames.ts` file under test/system/tui/.
import { assert, describe, it } from "@effect/vitest"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
// @ts-expect-error (a plain .mjs module, no types)
import { framesFiles } from "../system/tui/run.mjs"
// @ts-expect-error (a plain .mjs module, no types)
import { BUILD, PROPERTIES, selectTiers, TEST } from "../tiers.mjs"
import { START_BUDGET_MS, startBudgetOf } from "../system/tui/start-budget.ts"

const PACKAGE = join(import.meta.dirname, "..", "..")
const scripts = (JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts
type Tier = { name: string; command: string; planted: string }

describe("the test scripts", () => {
  it("the TUI's start budget is 1 500 ms; CI overrides it to 2 500 on macos-15-intel only (decision 1022)", () => {
    assert.strictEqual(START_BUDGET_MS, 1500)
    assert.strictEqual(startBudgetOf({}), 1500)
    assert.strictEqual(startBudgetOf({ SHEM_CONSOLE_START_BUDGET_MS: "" }), 1500, "a job with no override")
    assert.strictEqual(startBudgetOf({ SHEM_CONSOLE_START_BUDGET_MS: "2500" }), 2500)
    assert.throws(() => startBudgetOf({ SHEM_CONSOLE_START_BUDGET_MS: "fast" }), /not a positive whole number/)
    // (the workflow: one matrix include sets it, for macos-15-intel, and the job's env passes the matrix's value)
    const yml = join(PACKAGE, "..", ".github", "workflows", "console.yml")
    const text = readFileSync(yml, "utf8")
    const includes = [...text.matchAll(/^\s*- os: (\S+)\n\s*start_budget_ms: "(\d+)"$/gm)].map((m) => [m[1], m[2]])
    assert.deepStrictEqual(includes, [["macos-15-intel", "2500"]])
    assert.strictEqual(text.match(/start_budget_ms/g)!.length, 2, "set once, read once")
    assert.match(text, /^\s*SHEM_CONSOLE_START_BUDGET_MS: \$\{\{ matrix\.start_budget_ms \}\}$/m)
    assert.notMatch(text, /SHEM_CONSOLE_START_BUDGET_MS: "?\d/, "never a fixed value for every job")
  })

  it("CI runs npm test and npm run properties as jobs of their own, properties as three; only the Intel Firefox job gets 100 min (decisions 1023, 1264)", () => {
    const text = readFileSync(join(PACKAGE, "..", ".github", "workflows", "console.yml"), "utf8")
    assert.match(text, /^\s*suite: \[test, properties-firefox, properties-webkit, properties-rest\]$/m)
    assert.match(text, /^\s*timeout-minutes: \$\{\{ matrix\.timeout \|\| 90 \}\}$/m)
    const timeouts = [...text.matchAll(/^\s*- os: (\S+)\n\s*suite: (\S+)\n\s*timeout: (\d+)$/gm)].map((m) => [m[1], m[2], m[3]])
    assert.deepStrictEqual(timeouts, [["macos-15-intel", "properties-firefox", "100"]])
    // (each suite's tiers and browsers: the three properties jobs name every properties tier once between them, in
    //  each job's own in the tiers' order, and each walks in its own browsers only)
    const suites = new Map([...text.matchAll(/^\s*- suite: (\S+)\n(?:\s*tiers: "([^"]*)"\n)?\s*browsers: (.+)$/gm)]
      .map((m) => [m[1]!, { tiers: m[2]?.split(",") ?? [], browsers: m[3]! }]))
    assert.deepStrictEqual([...suites.keys()], ["test", "properties-firefox", "properties-webkit", "properties-rest"])
    assert.deepStrictEqual([...suites.values()].map((s) => s.browsers), ["chromium", "firefox", "webkit", "chromium"])
    const named = [...suites.values()].flatMap((s) => s.tiers)
    assert.deepStrictEqual([...named].sort(), (PROPERTIES as Array<Tier>).map((t) => t.name).sort(), "every properties tier, in some job")
    assert.strictEqual(new Set(named).size, named.length, "no tier in two jobs")
    for (const [suite, { tiers }] of suites) if (suite !== "test") assert.deepStrictEqual(selectTiers(PROPERTIES, tiers.join(",")).map((t: Tier) => t.name), tiers)
    assert.match(text, /^\s*run: npx playwright install --with-deps \$\{\{ matrix\.browsers \}\}$/m)
    // (each script's step, and properties' own dependencies, run in their own jobs only)
    const gated = (step: string) => new RegExp(`- name: ${step}\\n\\s*if: matrix\\.suite (==|!=) '([\\w-]+)'`).exec(text)?.slice(1, 3).join(" ")
    assert.strictEqual(gated("npm test"), "== test")
    assert.strictEqual(gated("npm run properties, these tiers"), "!= test")
    assert.strictEqual(gated("shem-cloudflare's dependencies \\(Miniflare\\)"), "== properties-rest")
    assert.strictEqual(gated("shem-cluster's dependencies"), "== properties-rest")
    assert.match(text, /^\s*run: npm run properties -- --tiers "\$\{\{ matrix\.tiers \}\}"$/m)
    assert.strictEqual(text.match(/run: npm (test|run properties)\b/gm)!.length, 2, "each script's step once")
  })

  it("every tier that walks names its browser, each job installs its tiers' browsers, and every job calibrates (ticket 591)", () => {
    const text = readFileSync(join(PACKAGE, "..", ".github", "workflows", "console.yml"), "utf8")
    const walks = (t: Tier) => /vitest run --project (web|parity)\b/.test(t.command)
    for (const t of [...TEST, ...PROPERTIES] as Array<Tier & { browser?: string }>) assert.strictEqual(t.browser !== undefined, walks(t), `${t.name}: a browser exactly when it walks`)
    for (const t of PROPERTIES as Array<Tier & { browser?: string }>) {
      const named = /SHEM_CONSOLE_BROWSER=(\w+)/.exec(t.command)?.[1]
      if (t.browser !== undefined) assert.strictEqual(t.browser, named ?? "chromium", `${t.name}: the browser its command walks in`)
    }
    const suites = [...text.matchAll(/^\s*- suite: (\S+)\n(?:\s*tiers: "([^"]*)"\n)?\s*browsers: (.+)$/gm)]
    for (const [, suite, tiers, browsers] of suites) {
      const run = (suite === "test" ? TEST : selectTiers(PROPERTIES, tiers!)) as Array<Tier & { browser?: string }>
      for (const t of run) if (t.browser !== undefined) assert.include(browsers!.split(" "), t.browser, `${suite}: ${t.name}'s browser is installed`)
    }
    // (set once, for every job, in the job's own env: CI is told apart by it, not guessed)
    assert.strictEqual(text.match(/SHEM_CONSOLE_CALIBRATE/g)!.length, 1)
    assert.match(text, /^ {6}SHEM_CONSOLE_CALIBRATE: "1"$/m)
  })

  it("--tiers picks the named tiers in the run's order; an unknown name, or none, is an error naming the tiers (ticket 510)", () => {
    const names = (spec: string) => selectTiers(PROPERTIES, spec).map((t: Tier) => t.name)
    assert.deepStrictEqual(names("web on WebKit"), ["web on WebKit"])
    assert.deepStrictEqual(names("web on Cluster, unit (full budgets)"), ["unit (full budgets)", "web on Cluster"], "the run's order, spaces trimmed")
    assert.deepStrictEqual(selectTiers(TEST, "tui,unit").map((t: Tier) => t.name), ["unit", "tui"])
    assert.throws(() => selectTiers(PROPERTIES, "web on Safari"), /--tiers: no tier "web on Safari"; the tiers are "unit \(full budgets\)"/)
    assert.throws(() => selectTiers(TEST, "web on Firefox"), /no tier "web on Firefox"/, "a properties tier is no tier of npm test")
    assert.throws(() => selectTiers(PROPERTIES, " , "), /name at least one tier/)
  })

  it("npm test runs the gen-try gate, then the tier runner; npm run properties runs the tier runner (decision 1430)", () => {
    assert.strictEqual(scripts.test, "node ../shem/test/gen-try-gate.mjs && node test/run.mjs")
    assert.strictEqual(scripts.properties, "node test/run.mjs --properties")
  })

  it("npm test's tiers, in order: unit, integration, web, TUI on Bun, parity, acceptance; after the build", () => {
    assert.deepStrictEqual((TEST as Array<Tier>).map((t) => t.name), ["unit", "integration", "web", "tui", "parity", "acceptance"])
    assert.match(BUILD.command, /node test\/shem-build\.mjs && npm run reinstall && tsc -p \./)
    assert.match((TEST as Array<Tier>)[3]!.command, /^node test\/system\/tui\/run\.mjs$/)
  })

  it("npm run properties' tiers: the full budgets, the timing budgets, Firefox and WebKit, the full integration", () => {
    const tiers = PROPERTIES as Array<Tier>
    assert.deepStrictEqual(tiers.map((t) => t.name), ["unit (full budgets)", "web timing", "web on Firefox", "web on WebKit", "tui timing", "integration (full)", "golem actor detail", "web on Cluster"])
    // (ticket 221: the events walk alone, with its Cluster server)
    assert.strictEqual(tiers[7]!.command, "SHEM_CONSOLE_CLUSTER=1 vitest run --project web events.walk")
    // (ticket 202: the detail's Golem ask on a throwaway server of shem-golem's harness, test/golem/detail.mjs)
    assert.strictEqual(tiers[6]!.command, "node test/golem/detail.mjs")
    assert.match(tiers[5]!.command, /SHEM_CONSOLE_FULL=1 vitest run --project integration/)
    assert.match(tiers[0]!.command, /SHEM_CONSOLE_FULL=1 vitest run --project unit/)
    assert.match(tiers[2]!.command, /SHEM_CONSOLE_BROWSER=firefox/)
    assert.match(tiers[3]!.command, /SHEM_CONSOLE_BROWSER=webkit/)
    assert.match(tiers[4]!.command, /run\.mjs --timing/)
  })

  it("npm run golem refuses to start without SHEM_CONSOLE_GOLEM_OK=1, naming tickets 106 and 109 (decision 1021)", () => {
    assert.strictEqual(scripts.golem, "node test/golem/run.mjs")
    const env = { ...process.env }
    delete env.SHEM_CONSOLE_GOLEM_OK
    const r = spawnSync(process.execPath, [join(PACKAGE, "test", "golem", "run.mjs")], { cwd: PACKAGE, env, encoding: "utf8", timeout: 30_000 })
    assert.strictEqual(r.status, 3, r.stderr)
    assert.match(r.stderr, /refused: set SHEM_CONSOLE_GOLEM_OK=1/)
    assert.match(r.stderr, /tickets 106 and 109/)
    assert.strictEqual(r.stdout, "", "nothing started")
    assert.isFalse((TEST as Array<Tier>).concat(PROPERTIES as Array<Tier>).some((t) => /golem\/run\.mjs|overview/.test(t.command)), "no tier runs it")
    // (the properties' Golem tier runs its own file only: the detail's, never the Overview's)
    assert.match(readFileSync(join(PACKAGE, "test", "golem", "detail.mjs"), "utf8"), /"test\/golem\/actor-detail\.test\.ts"/)
  })

  it("a repeat batch names a tier and a count, or refuses before it runs anything (ticket 221)", () => {
    // (a lock of its own: the suite running this holds the package's)
    const lockDir = mkdtempSync(join(tmpdir(), "shem-console-repeat-lock-"))
    try {
      for (const args of [["--repeat", "no such tier", "3"], ["--repeat", "web on Cluster", "none"]]) {
        const r = spawnSync(process.execPath, [join(PACKAGE, "test", "run.mjs"), ...args], { cwd: PACKAGE, env: { ...process.env, SHEM_CONSOLE_LOCK_DIR: lockDir }, encoding: "utf8", timeout: 30_000 })
        assert.strictEqual(r.status, 2, r.stderr)
        assert.match(r.stderr, /--repeat <tier> <n>/)
        assert.notInclude(r.stdout, "started", "nothing run")
      }
    } finally { rmSync(lockDir, { recursive: true, force: true }) }
  })

  it("every tier has its planted file", () => {
    for (const t of [...TEST, ...PROPERTIES] as Array<Tier>) {
      const file = t.planted.startsWith("--only ") ? join("test", "system", "tui", t.planted.slice(7)) : t.planted
      assert.isTrue(existsSync(join(PACKAGE, file)), `${t.name}: ${file}`)
    }
  })

  it("the TUI runner lists every *.frames.ts under test/system/tui/", () => {
    const all = readdirSync(join(PACKAGE, "test", "system", "tui")).filter((f) => f.endsWith(".frames.ts")).sort()
    assert.deepStrictEqual([...framesFiles(false), ...framesFiles(true)].sort(), all)
    assert.isTrue(framesFiles(true).every((f: string) => f.includes("-timing")))
    assert.isAbove(framesFiles(false).length, 5)
  })

  it("code/test-all.mjs runs the console's npm test", () => {
    const all = readFileSync(join(PACKAGE, "..", "test-all.mjs"), "utf8")
    assert.match(all, /const PLAIN = \{.*"shem-console": \{/)
  })
})
