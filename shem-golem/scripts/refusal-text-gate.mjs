// Ticket 489 part 2b's refusal-text gate (test.sh's setup part). An enveloped method's declared error is `Refused`,
// frozen; a callee whose turn crashed answers it with its text `DEFECT_MARKER` and the defect (src/wire-bodies.ts), so
// that the method's type stays what peers of other protocols decode. That is sound only if a refusal is never read as a
// defect, nor a defect heard by a caller of another protocol, for whom a refusal is `ran: false`, safe to make again
// (core's retry law, shem/src/shem/internal/unavailable.ts). Checks, over src/shem-golem.ts and src/wire-bodies.ts:
// - RT1: a `Refused` is built only by `refuse` (its text `refusedText(reason)`) and `calleeDefect` (`defectText`):
//   no other `fail({ refused: ... })` in src/*.ts.
// - RT2: every reason given `refuse` or `refuseTold` is one of ours, a template that begins with `${agent}.`, or, in
//   refuseTold's own body, `${reason}` (what its callers gave it); never a callee's or a user's text alone.
// - RT3: in `unwrapped`, the check of the caller's `p` comes before the handler runs (`f(x.value)`) and before the
//   crashed turn's answer (`calleeDefect(`): a defect is only ever answered to a caller at this protocol.
// - RT4: `DEFECT_MARKER` begins with "!", which no agent type's name (an identifier) begins with; read back through
//   `readRefused`, a reason that looks like the marker is still a refusal (`refusedText` prefixes it), a marked defect
//   is a defect, and an ordinary reason a refusal, unchanged.
// Mutants (`--mutants`), each failing its rule: `marker-unguarded` (refusedText returns the reason as given: RT4),
// `raw-refused-built` (a refusal built outside the helpers: RT1), `reason-from-callee` (a callee's message given
// `refuse` alone: RT2), `defect-before-gate` (the crashed turn's answer before the check of `p`: RT3).
//   node scripts/refusal-text-gate.mjs [--mutants]
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const SRC = new URL("../src/", import.meta.url).pathname
const WIRE = join(SRC, "wire-bodies.ts")
const MAIN = join(SRC, "shem-golem.ts")
let failed = false
const report = (name, wrong) => {
  if (wrong.length === 0) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}: ${wrong.join("; ")}`) }
}
const lineOf = (text, at) => text.slice(0, at).split("\n").length

/** RT1 over `files` ({ name: text }). */
const rt1 = (files) => {
  const wrong = []
  for (const [f, text] of Object.entries(files))
    for (const m of text.matchAll(/\bfail\(\s*\{\s*refused\s*:\s*([^}]*)\}/g)) {
      const arg = m[1].trim()
      if (f === "shem-golem.ts" && (arg === "refusedText(reason)" || arg === "defectText(defect)")) continue
      wrong.push(`RT1 ${f}:${lineOf(text, m.index)}: a Refused built outside refuse and calleeDefect: ${m[0].slice(0, 100)}`)
    }
  return wrong
}

/** RT2 over shem-golem.ts's text. */
const rt2 = (text) => {
  const wrong = []
  const told = text.indexOf("const refuseTold = ")
  const toldEnd = told < 0 ? -1 : text.indexOf("\n/**", told)
  let n = 0
  for (const m of text.matchAll(/(?<![\w.])(refuse|refuseTold)\(/g)) {
    const before = text.slice(Math.max(0, m.index - 6), m.index)
    if (before.endsWith("const ")) continue
    n++
    let arg = text.slice(m.index + m[0].length, m.index + m[0].length + 200)
    if (m[1] === "refuseTold") { const comma = arg.indexOf(", "); arg = comma < 0 ? "" : arg.slice(comma + 2) }
    const inTold = told >= 0 && m.index > told && m.index < toldEnd
    if (arg.startsWith("`${agent}.") || (inTold && arg.startsWith("`${reason}"))) continue
    wrong.push(`RT2 shem-golem.ts:${lineOf(text, m.index)}: ${m[1]}'s reason is not one of ours (a template beginning \`\${agent}.\`): ${arg.slice(0, 80)}`)
  }
  if (n === 0) wrong.push("RT2: no refuse or refuseTold call found: the gate reads nothing")
  return wrong
}

/** RT3 over shem-golem.ts's text. */
const rt3 = (text) => {
  const at = text.indexOf("const unwrapped = ")
  if (at < 0) return ["RT3: no `unwrapped` found"]
  const end = text.indexOf("\n}\n", at)
  const body = text.slice(at, end < 0 ? undefined : end)
  const gate = body.indexOf("if (input?.p !== PROTOCOL)")
  const run = body.indexOf("f(x.value)")
  const defect = body.indexOf("calleeDefect(")
  const wrong = []
  if (gate < 0) wrong.push("RT3: unwrapped checks no caller's `p` (if (input?.p !== PROTOCOL))")
  if (run < 0) wrong.push("RT3: unwrapped runs no handler (f(x.value))")
  if (defect < 0) wrong.push("RT3: unwrapped answers no crashed turn (calleeDefect()")
  if (gate >= 0 && run >= 0 && run < gate) wrong.push("RT3: unwrapped runs the handler before it checks the caller's `p`")
  if (gate >= 0 && defect >= 0 && defect < gate) wrong.push("RT3: unwrapped answers a crashed turn before it checks the caller's `p`: a caller of another protocol could hear a defect as a refusal")
  return wrong
}

/** RT4 on a wire-bodies module. */
const rt4 = (m) => {
  const wrong = []
  if (typeof m.DEFECT_MARKER !== "string" || !m.DEFECT_MARKER.startsWith("!")) wrong.push(`RT4: DEFECT_MARKER ${JSON.stringify(m.DEFECT_MARKER)} does not begin with "!"`)
  const lookAlike = `${m.DEFECT_MARKER}not a defect, a reason that looks like one`
  const a = m.readRefused(m.refusedText(lookAlike))
  if (!("refused" in a) || !a.refused.includes(lookAlike)) wrong.push(`RT4: a reason that looks like the marker is read as ${JSON.stringify(a)}, not a refusal`)
  const d = m.readRefused(m.defectText("boom"))
  if (!("defect" in d) || d.defect !== "boom") wrong.push(`RT4: a marked defect is read as ${JSON.stringify(d)}, not the defect "boom"`)
  const plain = "ShemCounter.look speaks Shem's Golem protocol 15, and was called at protocol 14"
  const p = m.readRefused(m.refusedText(plain))
  if (!("refused" in p) || p.refused !== plain) wrong.push(`RT4: an ordinary reason is read as ${JSON.stringify(p)}, not itself`)
  return wrong
}

const srcFiles = () => Object.fromEntries(readdirSync(SRC).filter((f) => f.endsWith(".ts")).map((f) => [f, readFileSync(join(SRC, f), "utf8")]))
const files = srcFiles()
const main = files["shem-golem.ts"]
const wireText = readFileSync(WIRE, "utf8")
/** wire-bodies.ts as given, imported from a copy beside node_modules' parent, so that its `effect` import resolves. */
const temp = new URL("../golem-temp/", import.meta.url).pathname
mkdirSync(temp, { recursive: true })
const dir = mkdtempSync(join(temp, "refusal-text-"))
let k = 0
const wireModule = async (text) => { const f = join(dir, `wire-bodies-${k++}.ts`); writeFileSync(f, text); return import(f) }
try {
  report("refusal-text RT1: a Refused is built only by refuse and calleeDefect", rt1(files))
  report("refusal-text RT2: every refusal's reason is one of ours", rt2(main))
  report("refusal-text RT3: a crashed turn is answered only after the caller's protocol is checked", rt3(main))
  report("refusal-text RT4: the marker is no refusal's, and each text reads as what it is", rt4(await wireModule(wireText)))
  if (process.argv.includes("--mutants")) {
    const guard = "reason.startsWith(DEFECT_MARKER) ? `(a refusal) ${reason}` : reason"
    const mutants = {
      "marker-unguarded": [wireText.includes(guard), async () => rt4(await wireModule(wireText.replace(guard, "reason")))],
      "raw-refused-built": [true, async () => rt1({ ...files, "shem-golem.ts": `${main}\nconst raw = (text: string) => Effect.fail({ refused: text })\n` })],
      "reason-from-callee": [main.includes("refuse(`${agent}.${method} could not answer: ${x.message}`)"), async () => rt2(main.replace("refuse(`${agent}.${method} could not answer: ${x.message}`)", "refuse(x.message)"))],
      "defect-before-gate": [main.includes("if (input?.p !== PROTOCOL) {"), async () => rt3(main.replace("if (input?.p !== PROTOCOL) {", "if (input?.crashed) return calleeDefect(\"early\")\n    if (input?.p !== PROTOCOL) {"))],
    }
    for (const [name, [applies, f]] of Object.entries(mutants)) {
      if (!applies) { failed = true; console.log(`not ok - refusal-text mutant ${name}: it does not apply (the source changed)`); continue }
      const w = await f()
      if (w.length > 0) console.log(`ok - refusal-text mutant ${name} caught: ${w[0].slice(0, 160)}`)
      else { failed = true; console.log(`not ok - refusal-text mutant ${name}: not caught`) }
    }
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
