// Ticket 591 (decision 1209): the browser tests' timeouts are calibrated to the runner. The factor from planted
// benchmark times, clamped to 1 to 8, and what it scales (the config's browser tiers, a per-test limit, walk.ts's step
// bounds); no browser test setting a timeout past `scaled` (test/system/web/bounds.ts); and each planted case's limit
// covering the bounds of the steps it takes, its walks' as many as it starts (tickets 591 and 615).
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"
import { afterEach, assert, describe, it, vi } from "vitest"
// @ts-expect-error (a plain .mjs module, no types)
import { calibrate, factorOf, median, REFERENCE, RUNS } from "../calibrate.mjs"

const PACKAGE = join(import.meta.dirname, "..", "..")
const WEB = join(PACKAGE, "test", "system", "web")

type Bounds = typeof import("../system/web/bounds.ts")
type Project = { test: { name: string; testTimeout?: number; hookTimeout?: number } }

/** The bounds and the config as a run with `factor` reads them: `$SHEM_CONSOLE_FACTOR` set, the modules loaded anew. */
const under = async (factor: number | undefined): Promise<{ bounds: Bounds; projects: ReadonlyArray<Project> }> => {
  if (factor === undefined) delete process.env.SHEM_CONSOLE_FACTOR
  else process.env.SHEM_CONSOLE_FACTOR = String(factor)
  delete process.env.SHEM_CONSOLE_PLANT_TWO_WALKS_MS
  vi.resetModules()
  const bounds = await import("../system/web/bounds.ts")
  const config = (await import("../../vitest.config.ts")).default as unknown as { test: { projects: ReadonlyArray<Project> } }
  return { bounds, projects: config.test.projects }
}
const saved = { factor: process.env.SHEM_CONSOLE_FACTOR, two: process.env.SHEM_CONSOLE_PLANT_TWO_WALKS_MS }
afterEach(() => {
  for (const [k, v] of [["SHEM_CONSOLE_FACTOR", saved.factor], ["SHEM_CONSOLE_PLANT_TWO_WALKS_MS", saved.two]] as const)
    if (v === undefined) delete process.env[k]; else process.env[k] = v
  vi.resetModules()
})

/** A planted benchmark: every run `times` the reference's median. */
const REFERENCES = REFERENCE as Record<"chromium" | "firefox" | "webkit", number>
const planted = (times: number) => async (browser: keyof typeof REFERENCES, runs: number) => Array.from({ length: runs }, () => REFERENCES[browser] * times)
const calibrated = { SHEM_CONSOLE_CALIBRATE: "1" }

// (a case's limit as its file writes it: the line closing the `it(` of that name, at its indent, `}, <limit>)`)
const limitOf = (file: string, name: string, bounds: Bounds): number => {
  const lines = readFileSync(join(WEB, file), "utf8").split("\n")
  const at = lines.findIndex((l) => l.includes(`it("${name}`))
  assert.isAtLeast(at, 0, `${file} has a case "${name}"`)
  const indent = lines[at]!.match(/^\s*/)![0]
  const end = lines.slice(at + 1).find((l) => l.startsWith(`${indent}}, `) && l.trimEnd().endsWith(")"))
  assert.isDefined(end, `${file} > ${name}: its limit's line`)
  const expr = end!.trim().slice(3, -1).trim()
  const n = /^scaled\(([\d_]+)\)$/.exec(expr) ?? /^([\d_]+)$/.exec(expr)
  if (n !== null) return expr.startsWith("scaled") ? bounds.scaled(Number(n[1]!.replaceAll("_", ""))) : Number(n[1]!.replaceAll("_", ""))
  const named = (bounds as unknown as Record<string, unknown>)[expr]
  assert.isNumber(named, `${file} > ${name}: its limit, ${expr}, is a number or one of bounds.ts's`)
  return named as number
}

describe("the factor (ticket 591)", () => {
  it("a benchmark 4 times the reference's gives a factor of 4, and the config, a per-test limit and STEP_MS are 4 times theirs", async () => {
    const at = await calibrate("firefox", { env: calibrated, time: planted(4) })
    assert.strictEqual(at.factor, 4)
    assert.match(at.line, /^factor 4 for firefox: the benchmark's median \d+ ms \(.*\) against the reference's \d+ ms, clamped to 1 to 8$/)
    const one = await under(undefined), four = await under(at.factor)
    for (const name of ["web", "parity"]) {
      const was = one.projects.find((p) => p.test.name === name)!.test, is = four.projects.find((p) => p.test.name === name)!.test
      assert.strictEqual(is.testTimeout, 4 * was.testTimeout!, `${name}'s test timeout`)
      assert.strictEqual(is.hookTimeout, 4 * was.hookTimeout!, `${name}'s hook timeout`)
    }
    // (the non-browser tiers keep theirs: the factor is the browsers')
    assert.strictEqual(four.projects.find((p) => p.test.name === "integration")!.test.testTimeout, one.projects.find((p) => p.test.name === "integration")!.test.testTimeout)
    assert.strictEqual(four.bounds.STEP_MS, 4 * one.bounds.STEP_MS)
    assert.strictEqual(four.bounds.WAIT_MS, 4 * one.bounds.WAIT_MS)
    assert.strictEqual(four.bounds.PLANT_TWO_WALKS_MS, 4 * one.bounds.PLANT_TWO_WALKS_MS, "a per-test limit: the two-walk plant's")
    const deploys = "planted: a wait that never returns fails at its step"
    assert.strictEqual(limitOf("deploys.walk.ts", deploys, four.bounds), 4 * limitOf("deploys.walk.ts", deploys, one.bounds), "a per-test limit: the deploys plant's")
  })

  it("a benchmark 20 times the reference's is clamped to 8; one faster than the reference's gives 1", async () => {
    assert.strictEqual((await calibrate("webkit", { env: calibrated, time: planted(20) })).factor, 8)
    assert.strictEqual((await calibrate("chromium", { env: calibrated, time: planted(0.5) })).factor, 1)
    assert.strictEqual(factorOf(2.5, 1), 2.5)
    assert.strictEqual(factorOf(1.234, 1), 1.23)
  })

  it("the median of the runs, so one slow run does not set the factor", async () => {
    const times = [3, 100, 3, 0.1, 3].map((t) => t * REFERENCES.chromium)
    assert.strictEqual(RUNS, 5)
    assert.strictEqual((await calibrate("chromium", { env: calibrated, time: async () => times })).factor, 3)
    assert.strictEqual(median([4, 1, 3, 2]), 2.5)
  })

  it("not calibrated (no $SHEM_CONSOLE_CALIBRATE=1, as locally): factor 1, said so, and no benchmark runs", async () => {
    for (const env of [{}, { SHEM_CONSOLE_CALIBRATE: "0" }, { CI: "true" }]) {
      const at = await calibrate("chromium", { env, time: async () => { throw new Error("no benchmark runs uncalibrated") } })
      assert.strictEqual(at.factor, 1)
      assert.match(at.line, /^factor 1 for chromium: not calibrated/)
    }
    assert.strictEqual((await under(undefined)).bounds.FACTOR, 1)
  })

  it("a factor outside 1 to 8 in $SHEM_CONSOLE_FACTOR is refused, not used", async () => {
    for (const bad of ["0.5", "9", "fast"]) {
      const why = await under(bad as unknown as number).then(() => "loaded", (e: Error) => e.message)
      assert.match(why, /^\$SHEM_CONSOLE_FACTOR is /, `${bad}: refused`)
    }
  })

  it("each browser has a reference time", () => {
    for (const b of ["chromium", "firefox", "webkit"] as const) assert.isAbove(REFERENCES[b], 0, b)
  })
})

// (the page's own functions: each function passed to one of these runs in the page, where nothing the test file
//  imports exists. A named one, passed by its name, is the file's top-level function of that name)
const PAGE_CALLS = new Set(["evaluate", "evaluateAll", "evaluateHandle", "waitForFunction", "addInitScript", "$eval", "$$eval"])

/** The imported values `source` references inside a function it gives the page (ticket 591): each as `line: name`.
 *  `scaled`, or any of walk.ts's bounds, there is undefined when the page runs it, so its promise never settles:
 *  ticket 591's rewrite scaled first-slice-timing's in-page `setTimeout(…, 100)` in `watch`, and the web timing
 *  case hung to its 120 s limit. Types, property names and a string script are not references. */
export const importsInPage = (file: string, source: string): ReadonlyArray<string> => pageOf(file, source).imports

/** The page's own functions in `source` (PAGE_CALLS), with the lines they span and the imported values they
 *  reference. */
const pageOf = (file: string, source: string): { readonly lines: ReadonlySet<number>; readonly imports: ReadonlyArray<string> } => {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const imported = new Set<string>(), named = new Map<string, ts.Node>(), lines = new Set<number>()
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && st.importClause !== undefined && !st.importClause.isTypeOnly) {
      const c = st.importClause
      if (c.name !== undefined) imported.add(c.name.text)
      if (c.namedBindings !== undefined && ts.isNamespaceImport(c.namedBindings)) imported.add(c.namedBindings.name.text)
      if (c.namedBindings !== undefined && ts.isNamedImports(c.namedBindings)) for (const e of c.namedBindings.elements) if (!e.isTypeOnly) imported.add(e.name.text)
    }
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations)
      if (ts.isIdentifier(d.name) && d.initializer !== undefined && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) named.set(d.name.text, d.initializer)
    if (ts.isFunctionDeclaration(st) && st.name !== undefined) named.set(st.name.text, st)
  }
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const found = new Set<string>()
  const inPage = (fn: ts.Node) => {
    for (let l = lineOf(fn); l <= sf.getLineAndCharacterOfPosition(fn.getEnd()).line + 1; l++) lines.add(l)
    const visit = (n: ts.Node): void => {
      if (ts.isTypeNode(n)) return
      const p = n.parent
      if (ts.isIdentifier(n) && imported.has(n.text)
        && !(ts.isPropertyAccessExpression(p) && p.name === n) && !(ts.isPropertyAssignment(p) && p.name === n)) found.add(`${lineOf(n)}: ${n.text}`)
      ts.forEachChild(n, visit)
    }
    visit(fn)
  }
  const calls = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && PAGE_CALLS.has(n.expression.name.text)) {
      const arg = n.arguments[n.expression.name.text.endsWith("$eval") ? 1 : 0]
      const fn = arg === undefined ? undefined : ts.isIdentifier(arg) ? named.get(arg.text) : ts.isArrowFunction(arg) || ts.isFunctionExpression(arg) ? arg : undefined
      if (fn !== undefined) inPage(fn)
    }
    ts.forEachChild(n, calls)
  }
  calls(sf)
  return { lines, imports: [...found].sort((a, b) => Number(a.split(":")[0]) - Number(b.split(":")[0])) }
}

// (the browser tests: every file of the web tier's folder, and the parity tier's)
const BROWSER_TESTS = [
  ...readdirSync(WEB).filter((f) => f.endsWith(".ts")).map((f) => join("test", "system", "web", f)),
  join("test", "system", "parity.test.ts"), join("test", "system", "planted-parity.test.ts")
]

/** The timeouts `source` sets past `scaled`: each as `line: what`. A line of the page's own functions (pageOf), or
 *  of an in-page script's timers in a string (setTimeout, setInterval), is the page's delay, not a test's timeout,
 *  and the page has no `scaled`. */
export const bypasses = (source: string, file = "source.ts"): ReadonlyArray<string> => {
  const page = pageOf(file, source).lines
  return source.split("\n").flatMap((l, i) => page.has(i + 1) ? [] : bypassesOf(l, i))
}
const bypassesOf = (l: string, i: number): ReadonlyArray<string> => {
  const out: Array<string> = []
  if (/\btimeout: *\d/.test(l)) out.push("a timeout option")
  if (/\}, *\d[\d_]*\)/.test(l) && !/set(Timeout|Interval)\(/.test(l)) out.push("a test's or hook's limit")
  if (/\bstep\(.*\b(page|probe), *[1-9][\d_]*\)/.test(l)) out.push("a step's bound")
  if (/\bquiet\([^()]*, *[1-9][\d_]*\)/.test(l)) out.push("a quiet's bound")
  if (/\b(test|hook)Timeout: *\d/.test(l)) out.push("a tier's timeout")
  if (/^export const \w+_MS = /.test(l) && !/scaled\(/.test(l)) out.push("a bound")
  return out.map((what) => `${i + 1}: ${what}: ${l.trim().slice(0, 100)}`)
}

/** The `}, scaled(...)` lines of `source` that close no test, hook or describe: each as `line: opener`. Such a line
 *  closes a function of the page's own (a timer in page.evaluate's callback), where `scaled` does not exist, so the
 *  page's promise never settles: ticket 591's rewrite scaled first-slice-timing's in-page `setTimeout(…, 100)`, and
 *  the web timing case hung to its 120 s limit. */
export const scaledOutsideTests = (source: string): ReadonlyArray<string> => {
  const lines = source.split("\n")
  return lines.flatMap((l, i) => {
    const m = /^(\s*)\}, scaled\(/.exec(l)
    if (m === null) return []
    let j = i - 1
    while (j >= 0 && !(lines[j]!.trim() !== "" && lines[j]!.startsWith(m[1]!) && !lines[j]!.startsWith(`${m[1]!} `))) j--
    const opener = j >= 0 ? lines[j]! : ""
    return /\b(it|test|beforeAll|afterAll|beforeEach|afterEach|describe)(\.\w+)*(\([^)]*\))?\(/.test(opener) ? [] : [`${i + 1}: ${opener.trim().slice(0, 80)}`]
  })
}

describe("no browser timeout bypasses scaled (ticket 591)", () => {
  it("nothing a browser test imports, scaled or a bound, is referenced in a function it gives the page", () => {
    const planted = [
      'import { launch, scaled } from "./walk.ts"',
      'import type { Page } from "playwright"',
      "const watch = (ms: number) => new Promise<void>((done) => {",
      "  setTimeout(() => {",
      "    done()",
      "  }, scaled(100))",
      "})",
      "const run = async (page: Page) => {",
      "  await page.evaluate(watch, 1000)",
      "  await page.waitForFunction(() => document.title === \"x\", undefined, { timeout: scaled(5_000) })",
      "  await page.locator(\"x\").evaluateAll((ns) => ns.length + STEP)",
      "  await page.locator(\"x\").waitFor({ timeout: scaled(15_000) })",
      "}"
    ].join("\n")
    assert.deepStrictEqual(importsInPage("planted.ts", planted), ["6: scaled"], "the planted watch: scaled in the page")
    assert.deepStrictEqual(importsInPage("planted.ts", planted.replace("}, scaled(100))", "}, 100)")), [], "100 in the page, scaled outside it")
    assert.deepStrictEqual(importsInPage("planted.ts", `import { STEP } from "./walk.ts"\n${planted.replace("}, scaled(100))", "}, 100)")}`), ["12: STEP"], "any import, in an inline function too")
    assert.deepStrictEqual(bypasses(planted.replace("}, scaled(100))", "}, 100)"), "planted.ts"), [], "the page's own 100 ms is no bypass")
    const found = BROWSER_TESTS.flatMap((f) => importsInPage(f, readFileSync(join(PACKAGE, f), "utf8")).map((b) => `${f}:${b}`))
    assert.deepStrictEqual(found, [])
  })

  it("scaled closes only tests, hooks and describes, never a page's own timer", () => {
    assert.deepStrictEqual(scaledOutsideTests([
      "  it(\"a case\", async () => {", "    await x()", "  }, scaled(60_000))",
      "const watch = (ms: number) => new Promise<void>((done) => {", "    else setTimeout(() => {", "      done()", "    }, scaled(100))"
    ].join("\n")), ["7: else setTimeout(() => {"])
    const found = BROWSER_TESTS.flatMap((f) => scaledOutsideTests(readFileSync(join(PACKAGE, f), "utf8")).map((b) => `${f}:${b}`))
    assert.deepStrictEqual(found, [])
  })

  it("the scan finds each form a bypass takes, and none scaled", () => {
    const planted = [
      "  await page.locator(\"x\").waitFor({ timeout: 10_000 })",
      "  }, 60_000)",
      "  await step(\"read\", () => page.title(), walk.page, 20_000)",
      "  await quiet(walk.page, \"section\", 2_000)",
      "  testTimeout: 180_000, hookTimeout: 120_000,",
      "export const STEP_MS = 30_000"
    ].join("\n")
    assert.deepStrictEqual(bypasses(planted).map((b) => b.split(": ").slice(0, 2).join(": ")), [
      "1: a timeout option", "2: a test's or hook's limit", "3: a step's bound", "4: a quiet's bound",
      "5: a tier's timeout", "6: a bound"
    ])
    const clean = [
      "  await page.locator(\"x\").waitFor({ timeout: scaled(10_000) })", "  }, scaled(60_000))", "  }, PLANT_TWO_WALKS_MS)",
      "  await step(\"state\", walk.state, page, 0)", "  await rows(page, 5)", "  await quiet(walk.page, \"section\", PLANTED_STEP_MS)",
      "  testTimeout: scaled(180_000), hookTimeout: scaled(120_000),", "export const STEP_MS = scaled(30_000)",
      "  b.onclick = () => setTimeout(() => { d.append(p) }, 1000)"
    ].join("\n")
    assert.deepStrictEqual(bypasses(clean), [])
  })

  it("every browser test's timeouts, bounds.ts's bounds and the browser tiers' timeouts go through scaled", () => {
    const found = BROWSER_TESTS.flatMap((f) => bypasses(readFileSync(join(PACKAGE, f), "utf8"), f).map((b) => `${f}:${b}`))
    // (the config: only its browser tiers' lines, web's and parity's, are browser timeouts)
    const config = readFileSync(join(PACKAGE, "vitest.config.ts"), "utf8").split("\n")
    const web = config.findIndex((l) => l.includes('name: "web"')), parity = config.findIndex((l) => l.includes('name: "parity"'))
    assert.isAtLeast(web, 0); assert.isAtLeast(parity, 0)
    const browserLines = [...config.slice(web, config.findIndex((l, i) => i > web && /^\s*\}\s*,?$/.test(l)) + 1), config[parity]!]
    for (const l of browserLines) if (/\b(test|hook)Timeout: *\d/.test(l)) found.push(`vitest.config.ts: a browser tier's timeout: ${l.trim().slice(0, 100)}`)
    assert.isTrue(browserLines.some((l) => /testTimeout: scaled\(/.test(l)), "web's test timeout is scaled")
    assert.deepStrictEqual(found, [], `${found.length} timeouts bypass scaled (test/system/web/bounds.ts)`)
  })
})

// (the planted cases: each walk file's case named "planted...", and each of the artifacts plant's. For each, the
//  bounds of the steps it takes, walk by walk, before and including the one it plants: a walk's launch (LAUNCH_MS),
//  then its steps. A bound is one of bounds.ts's, by name, or a number the file writes as scaled(n).)
type Bound = keyof Bounds | number
const PLANTED: Record<string, { readonly walks: ReadonlyArray<ReadonlyArray<Bound>> } | { readonly timesOut: string }> = {
  // (the goto's STEP_MS, quiet's WAIT_MS, then the planted quiet's own bound)
  "deploys.walk.ts > planted: a wait that never returns fails at its step": { walks: [["LAUNCH_MS", "STEP_MS", "WAIT_MS", "PLANTED_STEP_MS"]] },
  // (shopProblems over the test app: the sidebar's wait (STEP_MS, the default), the list's 30 s, each of the four
  //  types' 15 s, the goto (STEP_MS, the default) and the rows' 15 s)
  "shop.walk.ts > planted: a console given the test app instead fails the same check": { walks: [["LAUNCH_MS", "STEP_MS", 30_000, 15_000, 15_000, 15_000, 15_000, "STEP_MS", 15_000]] },
  // (two walks, each a launch and a close)
  "artifacts-plant.walk.ts > a case of two walks": { walks: [["LAUNCH_MS"], ["LAUNCH_MS"]] },
  // (this one fails by its limit, by design: its close is held past it)
  "artifacts-plant.walk.ts > a case that times out while its walk closes": { timesOut: "PLANT_CLOSE_HOLD_MS" }
}

describe("a planted case's limit covers the bounds of the steps it takes (ticket 591, with 615's case of two walks)", () => {
  it("every planted case is in the table", () => {
    const cases = readdirSync(WEB).filter((f) => f.endsWith(".walk.ts")).flatMap((f) => [...readFileSync(join(WEB, f), "utf8").matchAll(/\bit\("([^"]+)"/g)]
      .map((m) => m[1]!).filter((n) => f === "artifacts-plant.walk.ts" || n.startsWith("planted")).map((n) => `${f} > ${n}`))
    const unlisted = cases.filter((c) => !Object.keys(PLANTED).some((k) => c.startsWith(k)))
    assert.deepStrictEqual(unlisted, [], "a planted case with no row here: list the bounds of the steps it takes")
    for (const k of Object.keys(PLANTED)) assert.isTrue(cases.some((c) => c.startsWith(k)), `${k} is a case`)
  })

  it("each limit is at least the sum of its walks' bounds; the one that times out by design is held past its limit", async () => {
    const { bounds } = await under(undefined)
    const value = (b: Bound) => typeof b === "number" ? bounds.scaled(b) : bounds[b] as number
    const short: Array<string> = []
    for (const [key, row] of Object.entries(PLANTED)) {
      const [file, name] = key.split(" > ") as [string, string]
      const limit = limitOf(file, name, bounds)
      if ("timesOut" in row) { assert.isAbove(value(row.timesOut as Bound), limit, `${key}: held past its limit`); continue }
      const sum = row.walks.flat().reduce<number>((a, b) => a + value(b), 0)
      if (limit < sum) short.push(`${key}: its limit ${limit} ms is under the bounds of its ${row.walks.length === 1 ? "walk" : `${row.walks.length} walks`}, ${sum} ms`)
    }
    assert.deepStrictEqual(short, [])
  })
})
