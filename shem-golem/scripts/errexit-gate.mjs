// The errexit gate (setup part; the coordinator's ruling): test.sh runs under `set -e`, which bash does not apply
// inside a function called in an `||` or `&&` list, in an `if`, `elif`, `while` or `until` condition, after `!`, or in a
// `$(...)`: there a failed command in its body goes on, and the function answers its last command's status, as
// earlier_deploy did (7c5a8fda: its build failed and it answered its rmdir's 0). Each function of test.sh called so
// must answer an explicit status: its body one command (whose status it is), or its last statement a `return` or an
// `exit`. A function the gate cannot tell is listed in ALLOWED, with its reason; an entry no longer needed fails too.
// Mutant `implicit-return` (`--mutants`): earlier_deploy's `return $rc` taken out, which this must refuse.
//   node scripts/errexit-gate.mjs [--mutants]
import { readFileSync } from "node:fs"

/** Functions called in a conditional context whose status the gate cannot read, each with why it is sound. */
const ALLOWED = {}

/** test.sh's functions: name, whether its body is one line, and its last statement. */
const functionsOf = (text) => {
  const lines = text.split("\n"), out = new Map()
  for (let i = 0; i < lines.length; i++) {
    const one = /^([A-Za-z_][\w]*)\(\)\s*\{(.*)\}\s*(#.*)?$/.exec(lines[i])
    if (one) { out.set(one[1], { line: i + 1, oneLine: true, last: one[2].trim() }); continue }
    const open = /^([A-Za-z_][\w]*)\(\)\s*\{\s*(#.*)?$/.exec(lines[i])
    if (!open) continue
    let j = i + 1
    while (j < lines.length && !/^\}\s*$/.test(lines[j])) j++
    const body = lines.slice(i + 1, j).map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"))
    out.set(open[1], { line: i + 1, oneLine: false, last: body.at(-1) ?? "", end: j + 1 })
    i = j
  }
  return out
}
/** Whether a function answers an explicit status: one line, or its last statement a return or an exit. */
const explicit = (f) => f.oneLine || /^(return|exit)\b/.test(f.last)
/** The places a function is called where `set -e` does not reach into it: by line. */
const conditionalCalls = (text, names) => {
  const calls = []
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/(^|\s)#.*$/, "")
    if (/^[A-Za-z_][\w]*\(\)\s*\{/.test(line)) return
    for (const name of names) {
      // (in a command's place: a line's start, or after a separator, an opening, `!`, `$(` or a keyword)
      const word = new RegExp(`(^\\s*|[;&|({!]\\s*|\\$\\(\\s*|\\b(?:if|elif|while|until|then|do|else)\\s+)${name}(?=\\s|$|;|\\))`, "g")
      for (const m of line.matchAll(word)) {
        const before = line.slice(0, m.index + m[1].length), after = line.slice(m.index + m[0].length)
        const tested = /(\|\||&&)\s*$/.test(before) || /^[^;#]*?(\|\||&&)/.test(after) || /(^|[\s;])(if|elif|while|until)\s+(!\s*)?$/.test(before)
          || /!\s*$/.test(before) || /\$\(\s*$/.test(before) || /(^|[\s;])(if|elif|while|until)\s+(!\s*)?$/.test(before.replace(/\s+$/, " "))
        if (tested) calls.push({ name, line: i + 1, text: raw.trim().slice(0, 120) })
      }
    }
  })
  return calls
}
const problems = (text) => {
  const fs = functionsOf(text), wrong = []
  const calls = conditionalCalls(text, [...fs.keys()])
  const flagged = new Set()
  for (const c of calls) {
    const f = fs.get(c.name)
    if (explicit(f) || ALLOWED[c.name] !== undefined || flagged.has(c.name)) continue
    flagged.add(c.name)
    wrong.push(`${c.name} (test.sh:${f.line}) is called where set -e does not stop it (line ${c.line}: ${c.text}) and answers its last command's status (${f.last.slice(0, 80)}): end it with an explicit return`)
  }
  for (const name of Object.keys(ALLOWED)) if (!calls.some((c) => c.name === name) || explicit(fs.get(name) ?? { oneLine: true })) wrong.push(`${name} is listed in ALLOWED and needs no exception`)
  return { wrong, functions: fs.size, calls: calls.length }
}
const text = readFileSync(new URL("../test.sh", import.meta.url), "utf8")
const r = problems(text)
for (const w of r.wrong) console.log(`not ok - errexit-gate: ${w}`)
if (r.wrong.length > 0) process.exit(1)
console.log(`ok - errexit-gate: ${r.calls} conditional calls of test.sh's ${r.functions} functions, each answering an explicit status`)
if (process.argv[2] === "--mutants") {
  const from = "  return $rc\n}"
  if (text.split(from).length !== 2) { console.log("not ok - errexit-gate mutant implicit-return: earlier_deploy's return not found once"); process.exit(1) }
  const m = problems(text.replace(from, "}"))
  if (m.wrong.some((w) => w.startsWith("earlier_deploy"))) console.log(`ok - errexit-gate mutant implicit-return caught: ${m.wrong.find((w) => w.startsWith("earlier_deploy")).slice(0, 120)}`)
  else { console.log("not ok - errexit-gate mutant implicit-return not caught"); process.exit(1) }
}
