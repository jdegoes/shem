// No script calls an enveloped method raw (decision 566; the coordinator's ruling after ticket 32's full runs). Every
// Shem-to-Shem method of an enveloped role (src/wire-bodies.ts's BODIES) takes `{ p, body, refuseTo }`; a script or
// test.sh that invokes one by name (`golem agent invoke`, Golem's REST `invoke-agent`, a helper of its own) with the
// body's own fields is refused by Golem's type checker, or by the callee, only when the run reaches it. Twice a script
// did so (deploy.mjs's `revision` through envelope.mjs's two arguments, old part run 3; receipt-retention.mjs's
// `attach` and `leave`, full run 2), found tens of minutes into a run. Here, in seconds:
// - envelope-gate: every call in scripts/*.mjs and test.sh that invokes something, by one of the forms an invocation
//   takes (`invocationForm`, ticket 586): the CLI's (an argv's `"invoke"`, or `agent invoke` in shell text), Golem's
//   REST invoke-agent (its path, or a body naming both `agentTypeName` and `methodName`, the key read within
//   `BODY` lines of it), or a helper of a script's own (a call of a function named for invoke); read with the rest of
//   its call (on until its parentheses close, at most `WINDOW` lines, so a method name on a later line of its
//   arguments is read too). In shell text (`agent invoke`, in test.sh or a script's command string) the method is
//   the word after the agent, past the CLI's flags, quoted or bare (`shellMethod`, ticket 587: test.sh names its
//   methods bare, and a bare one was never read). A line's words alone are not a call: a modelled oplog entry,
//   `{ invocation: { methodName: "deliver" } }` (turn-running-check.mjs), names a method and invokes nothing. One
//   that names an enveloped method in a string
//   literal goes through the envelope within that call (`envelope(`, `enveloped(`, test.sh's `$ENV`), or is on
//   `EXCEPTIONS`, each with its reason; comments, JSON keys (`"run":`) and a value's
//   kind (`kind: "record"`) are not calls. An exception that matches no
//   call is refused too, so none outlives its line. Its limit: a method name kept in a variable, or built, is not
//   read; a name past `WINDOW` lines from its invoke is not either.
// Mutants (`--mutants`): `raw-attach`, receipt-retention.mjs's `attach` called with the body's own fields again, as
// before 67d6231f; `raw-attach-split`, the same with its method on a line below the invoke; and
// `raw-inspect-beside-fake`, a raw `inspect` call added to deploy-lib.mjs, beside its fake golem's excepted answers;
// `raw-deliver-bare`, test.sh's bare-word `deliver` with its envelope dropped (ticket 587: read bare);
// `words-not-forms`, the gate's trigger a line's words again (`invoke` or `methodName` anywhere, as before ticket
// 586), which its modelled-entry case must refuse; and `raw-complete-beside-probe`, a raw `complete` of the ShemSender's added to complete-trap.mjs, beside its excepted probe of
// CompleteProbe's own `complete` (ticket 145); the gate must name each. Its own cases (`CASES`, run every time): a modelled oplog entry passes, and each form of
// a raw invocation of an enveloped method is named.
//   node scripts/envelope-gate.mjs [--mutants]
import { readdirSync, readFileSync } from "node:fs"

const ROOT = new URL("..", import.meta.url)
const { BODIES } = await import(new URL("src/wire-bodies.ts", ROOT).href)
const ENVELOPED = new Set(Object.values(BODIES).flatMap((ms) => Object.keys(ms)))

/** Calls in an invocation's form that name an enveloped method's name but call no enveloped method of Shem's. (Six
 *  that matched only a line's words, oplog reads and a fake CLI's output, went with ticket 586: no form, no call.) */
const EXCEPTIONS = [
  { file: "scripts/complete-trap.mjs", name: "complete", premise: "agent(name), \"complete\"", reason: "the test app's CompleteProbe agent's own method (ticket 138's probe: that file's `agent` names CompleteProbe), not the ShemSender's enveloped `complete` (ticket 145); scoped to this file and this call, `raw-complete-beside-probe` checks a raw call of the ShemSender's beside it is still named" },
  { file: "scripts/deletion-replay.mjs", name: "inClose", premise: "(await invoked(pool, \"inClose\", input, since))", reason: "reads the pool inbox's oplog for the invocations its input slot had, calls nothing" },
  { file: "scripts/deletion-replay.mjs", name: "inRelease", premise: "(await invoked(pool, \"inRelease\", input, since))", reason: "reads the pool inbox's oplog for the invocations its input slot had, calls nothing" },
  { file: "scripts/router-checks.mjs", name: "read", premise: "\"invoke\", \"region\"", reason: "ShemCall's invoke of the test app's region actor's own method `read` (a user method, not Shem's)" },
  { file: "scripts/rpc-redo.mjs", name: "open", premise: "invoke(\"RedoGate\"", reason: "the test app's RedoGate agent, not a Shem agent" },
]

/** The lines of the call that starts on line `i`: on until its parentheses close (or, past `WINDOW` lines, there),
 *  so a method name on a later line of the call's argument list is read with it. */
const WINDOW = 15
const callAt = (lines, i) => {
  let depth = 0, opened = false
  for (let j = i; j < Math.min(lines.length, i + WINDOW); j++) {
    for (const c of lines[j].replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "")) { if (c === "(") { depth++; opened = true } else if (c === ")") depth-- }
    if (opened && depth <= 0) return lines.slice(i, j + 1).map((l, k) => [i + k, l])
    if (!opened && j > i) return lines.slice(i, j).map((l, k) => [i + k, l])
  }
  return lines.slice(i, i + WINDOW).map((l, k) => [i + k, l])
}
/** Whether line `i` begins an invocation, by its form (ticket 586), not by naming `invoke` or `methodName`. */
const BODY = 3
const invocationForm = (lines, i) => {
  const l = lines[i]
  if (/(["'`])invoke\1/.test(l) || /\bagent\s+invoke\b/.test(l) || /invoke-agent/.test(l) || /\b\w*[iI]nvoke\w*\s*\(/.test(l)) return true
  // (a REST body: `methodName` beside `agentTypeName`, within `BODY` lines either side)
  return /\bmethodName\b/.test(l) && lines.slice(Math.max(0, i - BODY), i + BODY + 1).some((x) => /\bagentTypeName\b/.test(x))
}
/** The method a shell invoke names (`golem agent invoke [flags] <agent> <method> ...`), quoted or bare, or undefined:
 *  the word after the agent, past the CLI's flags (those that take a value skip it too). A method in a variable
 *  (`$m`, `${m}`) is not read. */
const VALUE_FLAGS = new Set(["--format", "--idempotency-key", "-i", "--schedule-at", "--profile", "--environment", "-E", "-A", "--app"])
const shellWords = (text) => [...text.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3])
const shellMethod = (line) => {
  const at = line.search(/\bagent\s+invoke\b/)
  if (at < 0) return undefined
  const words = shellWords(line.slice(at).replace(/^agent\s+invoke\b/, ""))
  let k = 0
  for (; k < words.length && words[k].startsWith("-"); k++) if (VALUE_FLAGS.has(words[k])) k++
  const method = words[k + 1]
  return method !== undefined && /^[a-zA-Z]+$/.test(method) ? method : undefined
}
const comment = (l) => { const t = l.trim(); return t.startsWith("//") || t.startsWith("#") || t.startsWith("*") }
/** The gate's findings over `sources` (file → text). */
const findings = (sources, form = invocationForm) => {
  const wrong = new Map(), used = new Set()
  for (const [file, text] of sources) {
    const lines = text.split("\n")
    lines.forEach((line, i) => {
      if (comment(line) || !form(lines, i)) return
      const call = callAt(lines, i).filter(([, l]) => !comment(l))
      const whole = call.map(([, l]) => l).join("\n")
      if (/envelope\(|enveloped\(|\$ENV\b|\$\{ENV\b/.test(whole)) return
      // (a shell invoke's method, quoted or bare, ticket 587)
      const bare = shellMethod(line)
      if (bare !== undefined && ENVELOPED.has(bare)) {
        const e = EXCEPTIONS.findIndex((e) => e.file === file && e.name === bare && whole.includes(e.premise))
        if (e >= 0) used.add(e)
        else wrong.set(`${file}:${i + 1}:${bare}`, `${file}:${i + 1}: \`${bare}\`, an enveloped method, invoked without the envelope (envelope.mjs; a shell invoke): ${line.trim().slice(0, 160)}`)
      }
      // (a value's kind, `kind: "record"`, names a WAVE type, not a method)
      for (const [n, l] of call) for (const x of l.matchAll(/(kind:\s*)?(["'`])([a-zA-Z]+)\2(\s*:)?/g)) {
        const name = x[3]
        if (!ENVELOPED.has(name) || x[1] !== undefined || x[4] !== undefined) continue
        const e = EXCEPTIONS.findIndex((e) => e.file === file && e.name === name && whole.includes(e.premise))
        if (e >= 0) { used.add(e); continue }
        wrong.set(`${file}:${n + 1}:${name}`, `${file}:${n + 1}: \`${name}\`, an enveloped method, invoked without the envelope (envelope.mjs; the call from line ${i + 1}): ${l.trim().slice(0, 160)}`)
      }
    })
  }
  const out = [...wrong.values()]
  EXCEPTIONS.forEach((e, i) => { if (!used.has(i)) out.push(`EXCEPTIONS: ${e.file}'s \`${e.name}\` (${e.reason}) matches no line: remove it`) })
  return out
}
// (its own cases: a file each, the gate's findings over it alone, with no exception in play)
const CASES = [
  { name: "modelled-entry", want: false, text: 'const started = (i) => at(i, "AgentInvocationStarted", { invocation: { methodName: "deliver" } })\nconst done = at(5, "AgentInvocationFinished", { methodName: "deliver" })' },
  { name: "cli-argv", want: true, text: 'golem(["agent", "invoke", "-L", id, "attach", "{}"])' },
  { name: "cli-shell", want: true, text: 'golem agent invoke -L "$id" "attach" \'{}\'' },
  // (ticket 587: a bare method, as test.sh names them; past a flag that takes a value; and each through the envelope)
  { name: "cli-shell-bare", want: true, text: 'bounded - golem agent invoke -L "ShemCounter(\\"$k\\")" deliver \'{"wire":"x"}\' >/dev/null 2>&1 || true' },
  { name: "cli-shell-bare-flag", want: true, text: 'golem agent invoke -L --format json "ShemInbox(\\"$h\\")" attach \'{}\'' },
  { name: "cli-shell-bare-env", want: false, text: 'bounded - golem agent invoke -L "ShemCounter(\\"$k\\")" deliver "${ENV[@]}" >/dev/null 2>&1 || true' },
  { name: "cli-shell-quoted-env", want: false, text: 'golem agent invoke -L "$id" "deliver" $ENV' },
  { name: "cli-shell-user-method", want: false, text: 'golem agent invoke -L "ShemCall(\\"$run-x\\")" invoke spin "$sk" count \'\'' },
  { name: "rest-body", want: true, text: 'rest("agents/invoke-agent", { appName: "shemgolem", envName, agentTypeName: "ShemInbox", mode: "await", methodName: "attach", parameters })' },
  { name: "rest-body-split", want: true, text: 'const body = {\n  appName: "shemgolem", envName, agentTypeName: "ShemInbox",\n  mode: "await",\n  methodName: "attach",\n  parameters }' },
  { name: "own-helper", want: true, text: 'await invoke(handle, "attach", [{ kind: "f64", value: 0 }], "await")' },
  { name: "own-helper-enveloped", want: false, text: 'await invoke(handle, "attach", enveloped({ from: 0 }), "await")' }
]
const caseFindings = (text, form) => findings(new Map([["case.mjs", text]]), form).filter((w) => w.startsWith("case.mjs:"))
const wrongCases = CASES.filter((c) => (caseFindings(c.text).length > 0) !== c.want)
// (this file aside: it names the methods to describe them)
const files = [...readdirSync(new URL("scripts/", ROOT)).filter((f) => f.endsWith(".mjs") && f !== "envelope-gate.mjs").sort().map((f) => `scripts/${f}`), "test.sh"]
const sources = new Map(files.map((f) => [f, readFileSync(new URL(f, ROOT), "utf8")]))
let failed = false
for (const c of wrongCases) { failed = true; console.log(`not ok - envelope-gate case ${c.name}: ${c.want ? "a raw invocation not named" : `named: ${caseFindings(c.text)[0]?.slice(0, 160)}`}`) }
if (wrongCases.length === 0) console.log(`ok - envelope-gate cases: a modelled oplog entry and an enveloped call pass; each raw form named (${CASES.map((c) => c.name).join(", ")})`)
const wrong = findings(sources)
for (const w of wrong) console.log(`not ok - envelope-gate: ${w}`)
if (wrong.length > 0) failed = true
else console.log(`ok - envelope-gate (${files.length} files, ${ENVELOPED.size} enveloped methods, ${EXCEPTIONS.length} exceptions)`)
if (process.argv.includes("--mutants")) {
  const file = "scripts/receipt-retention.mjs"
  const from = `invoke(handle, "attach", enveloped({ from: 0, holder: holderOf(l) }), "await")`
  const to = `invoke(handle, "attach", [{ kind: "f64", value: 0 }, { kind: "string", value: holderOf(l) }], "await")`
  const text = sources.get(file)
  // (`raw-attach-split`: the same call with its method on a line of its own, below the invoke)
  const split = `invoke(handle,\n      "attach",\n      [{ kind: "f64", value: 0 }, { kind: "string", value: holderOf(l) }], "await")`
  for (const [name, into] of [["raw-attach", to], ["raw-attach-split", split]]) {
    if (text.split(from).length !== 2) { failed = true; console.log(`not ok - envelope-gate mutant ${name}: its line is not found once (the source changed)`); continue }
    const caught = findings(new Map([...sources, [file, text.replace(from, into)]])).find((w) => w.startsWith(`${file}:`) && w.includes("`attach`"))
    if (caught !== undefined) console.log(`ok - envelope-gate mutant ${name} caught: ${caught.slice(0, 160)}`)
    else { failed = true; console.log(`not ok - envelope-gate mutant ${name}: not caught`) }
  }
  // (`raw-inspect-beside-fake`: a raw inspect call added to deploy-lib.mjs, beside its fake golem's excepted answers:
  // the exceptions there must not hide a real call)
  const dl = "scripts/deploy-lib.mjs"
  const raw = `\nconst raw = await cliRun(["agent", "invoke", "ShemCounter(\\"a\\")", "inspect"])\n`
  const rawCaught = findings(new Map([...sources, [dl, sources.get(dl) + raw]])).find((w) => w.startsWith(`${dl}:`) && w.includes("`inspect`") && w.includes("const raw"))
  if (rawCaught !== undefined) console.log(`ok - envelope-gate mutant raw-inspect-beside-fake caught: ${rawCaught.slice(0, 160)}`)
  else { failed = true; console.log("not ok - envelope-gate mutant raw-inspect-beside-fake: not caught") }
  // (`raw-complete-beside-probe`: a raw call of the ShemSender's own `complete` added to complete-trap.mjs, beside its excepted
  // probe of CompleteProbe's `complete`: the exception is that call's, not the method's, ticket 145)
  const ct = "scripts/complete-trap.mjs"
  // (the call built from parts: it is a mutant's text, and own-server-check.mjs reads `cli([` as a spawn of the CLI)
  const rawSender = `\nconst rawSender = ${"cli"}(["agent", "invoke", "-L", "ShemSender(\\"s\\")", "complete", "{}"])\n`
  const senderCaught = findings(new Map([...sources, [ct, sources.get(ct) + rawSender]])).find((w) => w.startsWith(`${ct}:`) && w.includes("`complete`") && w.includes("rawSender"))
  if (senderCaught !== undefined) console.log(`ok - envelope-gate mutant raw-complete-beside-probe caught: ${senderCaught.slice(0, 160)}`)
  else { failed = true; console.log("not ok - envelope-gate mutant raw-complete-beside-probe: not caught") }
}
if (process.argv.includes("--mutants")) {
  // (`raw-deliver-bare`: test.sh's deliver, a bare word, its envelope dropped, ticket 587)
  {
    const ts = sources.get("test.sh"), env = `deliver "\${ENV[@]}"`
    const at = ts.indexOf(env)
    if (at < 0) { failed = true; console.log("not ok - envelope-gate mutant raw-deliver-bare: its line is not found (the source changed)") }
    else {
      const caught = findings(new Map([...sources, ["test.sh", ts.slice(0, at) + "deliver '{\"wire\":\"x\"}'" + ts.slice(at + env.length)]])).find((w) => w.startsWith("test.sh:") && w.includes("`deliver`"))
      if (caught !== undefined) console.log(`ok - envelope-gate mutant raw-deliver-bare caught: ${caught.slice(0, 160)}`)
      else { failed = true; console.log("not ok - envelope-gate mutant raw-deliver-bare: not caught") }
    }
  }
  // (`words-not-forms`: ticket 586's cause, the trigger by words)
  const words = (lines, i) => /invoke|methodName/.test(lines[i])
  const wrongUnder = CASES.filter((c) => (caseFindings(c.text, words).length > 0) !== c.want).map((c) => c.name)
  if (wrongUnder.includes("modelled-entry")) console.log(`ok - envelope-gate mutant words-not-forms caught by its cases: ${wrongUnder.join(", ")}`)
  else { failed = true; console.log("not ok - envelope-gate mutant words-not-forms: not caught") }
}
process.exit(failed ? 1 : 0)
