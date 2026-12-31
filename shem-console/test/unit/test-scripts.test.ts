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
import { BUILD, PROPERTIES, TEST } from "../tiers.mjs"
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

  it("CI runs npm test and npm run properties as jobs of their own; only the Intel properties job gets 150 min (decision 1023)", () => {
    const text = readFileSync(join(PACKAGE, "..", ".github", "workflows", "console.yml"), "utf8")
    assert.match(text, /^\s*suite: \[test, properties\]$/m)
    assert.match(text, /^\s*timeout-minutes: \$\{\{ matrix\.timeout \|\| 90 \}\}$/m)
    const timeouts = [...text.matchAll(/^\s*- os: (\S+)\n\s*suite: (\S+)\n\s*timeout: (\d+)$/gm)].map((m) => [m[1], m[2], m[3]])
    assert.deepStrictEqual(timeouts, [["macos-15-intel", "properties", "150"]])
    // (each script's step, and properties' own dependencies, run in their own job only)
    const gated = (step: string) => new RegExp(`- name: ${step}\\n\\s*if: matrix\\.suite == '(\\w+)'`).exec(text)?.[1]
    assert.strictEqual(gated("npm test"), "test")
    assert.strictEqual(gated("npm run properties"), "properties")
    assert.strictEqual(gated("shem-cloudflare's dependencies \\(Miniflare\\)"), "properties")
    assert.strictEqual(gated("shem-cluster's dependencies"), "properties")
    assert.strictEqual(text.match(/run: npm (test|run properties)$/gm)!.length, 2, "each script run once")
  })

  it("npm test and npm run properties run the tier runner", () => {
    assert.strictEqual(scripts.test, "node test/run.mjs")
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
