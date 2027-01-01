// The no-calibration gate (ticket 405): fails on a turn or wait sized by a timing calibration in any package's checks.
//
// A calibrated spin times a few rounds from the caller, divides, and asks for the rounds that should take a target time:
// a guess at how fast the machine will be later, which under load comes out short or long (ticket 392's two failures).
// Every such turn ends by the clock at an absolute deadline instead (test/by-the-clock.ts, `shem/test-clock`), and the
// old sizing lives on only there, as the mutant `calibrated`. Refused, in code (comments and strings are not code):
//   - a name `CALIBRATION` (the calibrating run's rounds);
//   - a name `perRound` (the pace measured);
//   - an elapsed time divided by something, `(Date.now() - t0) / n` or `(performance.now() - t0) / n`: a pace per unit,
//     the step from a timing to a size (a rate, something divided by an elapsed time, is not refused).
// A measure that sizes nothing (a pace reported or compared, not turned into rounds) may stay if its line, or the line
// above it, carries `// no-calibration: <reason>`, a reason a reviewer can read.
//
//   node test/no-calibration-gate.mjs [file ...]   the checks (default: every .ts/.mjs file under the packages' test
//                                                   folders, test apps and scripts, `ROOTS`, less test/by-the-clock.ts);
//                                                   names each site; exits 1 if any
//   node test/no-calibration-gate.mjs --mutants    the gate's own checks: each refused shape is refused, by name, in a
//                                                   planted file; a deadline, a rate and a comment are not
// Prints `ok - <name>` or `not ok - <name>: ...`.
import { readFileSync, readdirSync, existsSync } from "node:fs"
import { createRequire } from "node:module"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const ts = (() => {
  try { return createRequire(join(process.cwd(), "package.json"))("typescript") } catch { return createRequire(import.meta.url)("typescript") }
})()
const code = fileURLToPath(new URL("../..", import.meta.url))
export const ROOTS = ["shem/test", "shem-cluster/test", "shem-cloudflare/test", "shem-cloudflare/src", "shem-golem/src", "shem-golem/other/src", "shem-golem/scripts"]
const HOME = "shem/test/by-the-clock.ts"
const walk = (d) => !existsSync(d) ? [] : readdirSync(d, { withFileTypes: true }).flatMap((e) => e.name === "node_modules" || e.name === "dist" ? [] : e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])
const checks = () => ROOTS.flatMap((r) => walk(join(code, r))).filter((f) => /\.(ts|mts|mjs|js)$/.test(f) && relative(code, f) !== HOME && relative(code, f) !== "shem/test/no-calibration-gate.mjs")

const SHAPES = {
  calibration: "a calibrating run's rounds (CALIBRATION)",
  pace: "a measured pace (perRound)",
  divided: "an elapsed time divided into a pace"
}
const unwrap = (n) => ts.isParenthesizedExpression(n) ? unwrap(n.expression) : n
/** `Date.now() - x` or `performance.now() - x`. */
const isElapsed = (n) => {
  n = unwrap(n)
  if (!ts.isBinaryExpression(n) || n.operatorToken.kind !== ts.SyntaxKind.MinusToken) return false
  const l = unwrap(n.left)
  return ts.isCallExpression(l) && /^(Date|performance)\.now$/.test(l.expression.getText())
}
/** A unit's divisor (ms to s, to tenths, to minutes): a power of ten, or 60 000. */
const isUnit = (n) => { n = unwrap(n); return ts.isNumericLiteral(n) && (Number(n.text) === 60_000 || /^10*$/.test(String(Number(n.text)))) }

const JUSTIFIED = /\/\/\s*no-calibration:\s*\S/
/** The sites in `text`, each `{ line, what }`, less those justified on their line or the line above. */
export const sitesOf = (text, file = "check.ts") => {
  const lines = text.split("\n")
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const out = []
  const at = (n, what) => out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, what })
  const visit = (n) => {
    if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)) {
      if (n.text === "CALIBRATION") at(n, SHAPES.calibration)
      if (n.text === "perRound") at(n, SHAPES.pace)
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.SlashToken && isElapsed(n.left) && !isUnit(n.right)) at(n, SHAPES.divided)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  // (one site a line and shape; a justified one dropped)
  return out.filter((s, i) => out.findIndex((o) => o.line === s.line && o.what === s.what) === i)
    .filter((s) => !JUSTIFIED.test(lines[s.line - 1] ?? "") && !JUSTIFIED.test(lines[s.line - 2] ?? ""))
}

if (process.argv[2] === "--mutants") {
  let failed = false
  const expect = (name, text, want) => {
    const got = sitesOf(text).map((s) => s.what)
    const ok = JSON.stringify(got) === JSON.stringify(want)
    if (!ok) failed = true
    console.log(`${ok ? "ok" : "not ok"} - no-calibration-gate ${name}${ok ? "" : `: found ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`}`)
  }
  expect("refuses a CALIBRATION constant", "const LONG_TURN = 200, CALIBRATION = 50\n", [SHAPES.calibration])
  expect("refuses a measured pace", "const per = 1\nlet perRound = per\n", [SHAPES.pace])
  expect("refuses an elapsed time divided into a pace", "const t0 = Date.now()\nconst p = Math.max((Date.now() - t0) / 16, 1)\n", [SHAPES.divided])
  expect("refuses the same with performance.now", "const p = (performance.now() - start) / rounds\n", [SHAPES.divided])
  expect("passes a deadline", "const turn = c.spinTo({ until: deadlineIn(LONG_TURN) })\n", [])
  expect("passes a rate (something over an elapsed time)", "const rate = n * size / ((performance.now() - t0) / 1000)\n", [])
  expect("passes a comment and a string naming the shapes", "// sized by CALIBRATION rounds, perRound = (Date.now() - t0) / 4\nconst s = \"CALIBRATION perRound\"\n", [])
  expect("passes a justified measure", "// no-calibration: a pace reported, sizing nothing\nconst per = (performance.now() - began) / commits\n", [])
  expect("refuses an unjustified one beside a justified one", "// no-calibration: reported\nconst a = (Date.now() - t0) / n\n\nconst b = (Date.now() - t0) / n\n", [SHAPES.divided])
  expect("passes a property of the same name", "const x = cal.perRound()\nconst y = o.CALIBRATION\n", [])
  process.exit(failed ? 1 : 0)
}

const files = process.argv.length > 2 ? process.argv.slice(2) : checks()
let bad = 0
for (const f of files) for (const s of sitesOf(readFileSync(f, "utf8"))) { bad++; console.log(`not ok - no-calibration-gate: ${relative(code, f)}:${s.line}: ${s.what}`) }
console.log(bad === 0 ? `ok - no-calibration-gate: no check sizes a turn by calibration (${files.length} files)` : `# ${bad} site(s): end each turn by the clock at a deadline (shem/test-clock's deadlineIn and a spinTo handler), ticket 405`)
process.exit(bad === 0 ? 0 : 1)
