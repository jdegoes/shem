// The conflict gate: fails on a merge's conflict marker left in a tracked text file (twice one reached main unseen).
//
// A line is a marker when it starts `<<<<<<< `, `||||||| ` or `>>>>>>> `, or is `=======` alone, as git writes them.
// Scanned: the files git tracks under code/ and research/, and DECISIONS.md and README.md at the top (those that
// exist: the jdegoes/shem repository holds code/ alone), not node_modules/ or dist/, and not a file that is not text
// (a NUL byte in it).
//
//   node test/conflict-gate.mjs             scans; exits 1 with one line per marker
//   node test/conflict-gate.mjs --mutants   also plants each marker kind in a copy of a scanned file and requires the
//                                           scan to flag it, and lookalikes (`========`, `<<<<<<<x`) not to be flagged
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const MARKER = /^(<<<<<<< |\|\|\|\|\|\|\| |=======$|>>>>>>> )/

/** The markers in one file's text: `line: text` each. */
export const markersIn = (text) => {
  if (text.includes("\0")) return []
  const out = []
  text.split(/\r?\n/).forEach((l, i) => { if (MARKER.test(l)) out.push(`${i + 1}: ${l.slice(0, 60)}`) })
  return out
}

const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim()
const files = execFileSync("git", ["ls-files", "-z", "--", "code", "research", "DECISIONS.md", "README.md"], { cwd: top, encoding: "utf8" })
  .split("\0").filter((f) => f !== "" && !/(^|\/)(node_modules|dist)\//.test(f))
const scan = (path) => { try { return markersIn(readFileSync(path, "utf8")) } catch { return [] } }

const found = files.flatMap((f) => scan(join(top, f)).map((m) => `${f}:${m}`))
for (const f of found) console.log(`not ok - conflict-gate: a conflict marker at ${f}`)
if (found.length > 0) process.exit(1)
console.log(`ok - conflict-gate: no conflict marker in ${files.length} tracked files (code/, research/, DECISIONS.md, README.md)`)

if (process.argv.includes("--mutants")) {
  const dir = mkdtempSync(join(tmpdir(), "shem-conflict-gate-"))
  try {
    const host = files.find((f) => f.endsWith(".md")) ?? files[0]
    const base = readFileSync(join(top, host), "utf8")
    let failed = false
    for (const [name, line, flagged] of [["ours", "<<<<<<< HEAD", true], ["base", "||||||| 7f37c479", true], ["split", "=======", true], ["theirs", ">>>>>>> origin/main", true],
      ["setext-heading", "========", false], ["no-space", "<<<<<<<x", false], ["indented", "  =======", false]]) {
      const copy = join(dir, `${name}.md`)
      writeFileSync(copy, `${base}\n${line}\n`)
      const got = scan(copy).length > 0
      if (got !== flagged) { failed = true; console.log(`not ok - conflict-gate mutant ${name}: ${JSON.stringify(line)} planted in a copy of ${host} was ${got ? "" : "not "}flagged`) }
    }
    if (failed) process.exit(1)
    console.log("ok - conflict-gate mutants: each marker kind planted is flagged (ours, base, split, theirs), and no lookalike")
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
