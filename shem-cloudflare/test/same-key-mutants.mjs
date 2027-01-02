// The mutants of the same-key law on Cloudflare (decisions 714 and 780, ticket 118 stage 4), each judged by test/same-key.mjs run on a private copy
// of this package's `src` (core's `privateCopy`, under the temp folder, ticket 329; the package's `node_modules` linked in;
// SHEM_SAME_KEY_SRC), which goes after its run:
// - router-unmarked: the Worker's own `POST /call` route does not pass on that its `Idempotency-Key` header was given (`keyGiven`), so
//   the actor runs a same-key call again: CF-SK1 cloudflare call-route hears a second run after the end.
// - call-unmarked: the object's `call` sends its invoke without its scope: CF-SK1 cloudflare http hears a second run.
// - submit-unmarked: the object's `submit` sends its invoke without its scope: CF-SK5 cloudflare http's submission runs
//   again.
// - trigger-unmarked, timer-unmarked (ticket 141): the object's trigger (an async `call`) and its `triggerAt` keep their
//   invoke without its scope: CF-SK7 and CF-SK8 cloudflare http run a same-key trigger or timer again.
// - router-trigger-unmarked, router-timer-unmarked: the Worker's own `POST /call` route does not pass on that a
//   trigger's `Idempotency-Key` was given: CF-SK7 and CF-SK8 cloudflare call-route.
// - provider-trigger-unmarked, provider-timer-unmarked: the provider's `trigger` (Effect code in the Worker, and
//   Http.handler's routes over it) sends without `keyed`: CF-SK7 and CF-SK8 cloudflare header, and the same judged by
//   cloudflare effect (provider-trigger-unmarked-effect, provider-timer-unmarked-effect).
// - bounds-unread: the object's transport gives its actor no table bounds, so the table holds the default 1024 calls:
//   CF-SK4 cloudflare http's evicted call is answered from the table; and, judged by CF-SK10, nothing is evicted, so no
//   watermark refuses the actor's request first sent before (bounds-unread-watermark).
// - bounds-option-ignored: `host` takes the default bounds, not its `callTableBounds`: CF-SK4 cloudflare header.
// Self-test: submit-unmarked judged by CF-SK1 cloudflare header (no submission) must be reported not caught.
// The control (the copy unmutated) must pass every check. Each edited file gets a first line logging a mark
// (`shem-mutant-mark <label>`) from wherever it runs; a run without its mark is a harness error, as are a crash, a
// timeout and no verdict line. A mutant is caught only when its check fails in its own words (`expect`). Prints
// `ok - ...` or `not ok - ...`; exits 0 every verdict right, 1 a verdict wrong, 2 a harness error.
//   node test/same-key-mutants.mjs
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { applied, checkEdits, exactSetsOrExit, privateCopy } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const HOST = "src/shem-cloudflare.ts"
const SUBMIT = [HOST, 'key, replyTo: { kind: "client", id: handle }, ...(keyed && idempotencyKey !== undefined ? { scope: "" } : {})', 'key, replyTo: { kind: "client", id: handle }, ...({})']
const UNREAD = [[HOST, "now: () => Date.now(),\n      tableBounds: () => tableBounds", "now: () => Date.now()"]]
const mutants = [
  { name: "router-unmarked", check: "CF-SK1 cloudflare call-route:", expect: /the kept end, not a second run/, edits: [[HOST, "...(keyGiven ? { keyed: true } : {})", "...({})"]] },
  { name: "call-unmarked", check: "CF-SK1 cloudflare http:", expect: /the kept end, not a second run/, edits: [[HOST, 'Idempotency.fresh(), replyTo: { kind: "client", id: handle }, ...(keyed && idempotencyKey !== undefined ? { scope: "" } : {})', 'Idempotency.fresh(), replyTo: { kind: "client", id: handle }, ...({})']] },
  { name: "trigger-unmarked", check: "CF-SK7 cloudflare http:", expect: /a call with the triggers' key/, edits: [[HOST, 'handle, method, argument: argument === undefined ? encode(m.schemas.argument, undefined) : argument, key: idempotencyKey ?? Idempotency.fresh(), replyTo: { kind: "void" }, ...(keyed && idempotencyKey !== undefined ? { scope: "" } : {})', 'handle, method, argument: argument === undefined ? encode(m.schemas.argument, undefined) : argument, key: idempotencyKey ?? Idempotency.fresh(), replyTo: { kind: "void" }, ...({})']] },
  { name: "timer-unmarked", check: "CF-SK8 cloudflare http:", expect: /two timed calls with one key: one ran/, edits: [[HOST, 'handle: `ext-${Idempotency.fresh()}`, method, argument: argument === undefined ? encode(m.schemas.argument, undefined) : argument, key: idempotencyKey ?? Idempotency.fresh(), replyTo: { kind: "void" }, ...(keyed && idempotencyKey !== undefined ? { scope: "" } : {})', 'handle: `ext-${Idempotency.fresh()}`, method, argument: argument === undefined ? encode(m.schemas.argument, undefined) : argument, key: idempotencyKey ?? Idempotency.fresh(), replyTo: { kind: "void" }, ...({})']] },
  { name: "router-trigger-unmarked", check: "CF-SK7 cloudflare call-route:", expect: /a call with the triggers' key/, edits: [[HOST, "key: idempotencyKey, keyed: keyGiven, async: true", "key: idempotencyKey, keyed: false, async: true"]] },
  { name: "router-timer-unmarked", check: "CF-SK8 cloudflare call-route:", expect: /two timed calls with one key: one ran/, edits: [[HOST, "key: idempotencyKey, keyed: keyGiven, at: atGiven.getTime()", "key: idempotencyKey, keyed: false, at: atGiven.getTime()"]] },
  { name: "provider-trigger-unmarked", check: "CF-SK7 cloudflare header:", expect: /a call with the triggers' key/, edits: [[HOST, "...(keyed === true ? { keyed: true } : {}), async: true", "...({}), async: true"]] },
  { name: "provider-timer-unmarked", check: "CF-SK8 cloudflare header:", expect: /two timed calls with one key: one ran/, edits: [[HOST, "...(keyed === true ? { keyed: true } : {}), at: at.getTime()", "...({}), at: at.getTime()"]] },
  { name: "provider-trigger-unmarked-effect", check: "CF-SK7 cloudflare effect:", expect: /a call with the triggers' key/, edits: [[HOST, "...(keyed === true ? { keyed: true } : {}), async: true", "...({}), async: true"]] },
  { name: "provider-timer-unmarked-effect", check: "CF-SK8 cloudflare effect:", expect: /two timed calls with one key: one ran/, edits: [[HOST, "...(keyed === true ? { keyed: true } : {}), at: at.getTime()", "...({}), at: at.getTime()"]] },
  { name: "bounds-unread", check: "CF-SK4 cloudflare http:", expect: /evicted, with no first send given: the same key runs again/, edits: UNREAD },
  { name: "bounds-unread-watermark", check: "CF-SK10 cloudflare http:", expect: /is refused unrun/, edits: UNREAD },
  { name: "bounds-option-ignored", check: "CF-SK4 cloudflare header:", expect: /evicted, with no first send given: the same key runs again/, edits: [[HOST, "checkTableBounds({ ...DEFAULT_TABLE_BOUNDS, ...b })", "checkTableBounds({ ...DEFAULT_TABLE_BOUNDS })"]] },
  { name: "submit-unmarked", check: "CF-SK5 cloudflare http:", expect: /a submission with the key hears the kept end/, edits: [SUBMIT] },
  { name: "self-test-wrong-target", check: "CF-SK1 cloudflare header:", expect: /the kept end, not a second run/, edits: [SUBMIT], selfTest: true }
]
// (each mutant's exact set of failing checks, ticket 171, as a run of this batch alone printed it; a batch with a
// mutant without one is refused, the rule runBatch keeps: decision 1075, tickets 479 and 480)
const EXACT = {
  "router-unmarked": ["CF-SK1 cloudflare call-route", "CF-SK4 cloudflare call-route", "CF-SK7 cloudflare call-route", "CF-SK9 cloudflare call-route"],
  "call-unmarked": ["CF-SK1 cloudflare call-route", "CF-SK1 cloudflare header", "CF-SK1 cloudflare http", "CF-SK10 cloudflare http", "CF-SK2 cloudflare http", "CF-SK4 cloudflare call-route", "CF-SK4 cloudflare header", "CF-SK4 cloudflare http", "CF-SK5 cloudflare http", "CF-SK6 cloudflare effect", "CF-SK7 cloudflare call-route", "CF-SK7 cloudflare effect", "CF-SK7 cloudflare header", "CF-SK7 cloudflare http", "CF-SK9 cloudflare call-route", "CF-SK9 cloudflare header", "CF-SK9 cloudflare http"],
  "trigger-unmarked": ["CF-SK7 cloudflare call-route", "CF-SK7 cloudflare effect", "CF-SK7 cloudflare header", "CF-SK7 cloudflare http"],
  "timer-unmarked": ["CF-SK8 cloudflare call-route", "CF-SK8 cloudflare effect", "CF-SK8 cloudflare header", "CF-SK8 cloudflare http"],
  "router-trigger-unmarked": ["CF-SK7 cloudflare call-route"],
  "router-timer-unmarked": ["CF-SK8 cloudflare call-route"],
  "provider-trigger-unmarked": ["CF-SK7 cloudflare effect", "CF-SK7 cloudflare header", "CF-SK7 cloudflare http"],
  "provider-timer-unmarked": ["CF-SK8 cloudflare effect", "CF-SK8 cloudflare header", "CF-SK8 cloudflare http"],
  "provider-trigger-unmarked-effect": ["CF-SK7 cloudflare effect", "CF-SK7 cloudflare header", "CF-SK7 cloudflare http"],
  "provider-timer-unmarked-effect": ["CF-SK8 cloudflare effect", "CF-SK8 cloudflare header", "CF-SK8 cloudflare http"],
  "bounds-unread": ["CF-SK10 cloudflare http", "CF-SK4 cloudflare call-route", "CF-SK4 cloudflare header", "CF-SK4 cloudflare http", "CF-SK9 cloudflare call-route", "CF-SK9 cloudflare header", "CF-SK9 cloudflare http"],
  "bounds-unread-watermark": ["CF-SK10 cloudflare http", "CF-SK4 cloudflare call-route", "CF-SK4 cloudflare header", "CF-SK4 cloudflare http", "CF-SK9 cloudflare call-route", "CF-SK9 cloudflare header", "CF-SK9 cloudflare http"],
  "bounds-option-ignored": ["CF-SK10 cloudflare http", "CF-SK11 cloudflare host", "CF-SK4 cloudflare call-route", "CF-SK4 cloudflare header", "CF-SK4 cloudflare http", "CF-SK9 cloudflare call-route", "CF-SK9 cloudflare header", "CF-SK9 cloudflare http"],
  "submit-unmarked": ["CF-SK5 cloudflare http"]
}
const sets = exactSetsOrExit({ title: "cloudflare same-key mutants", mutants, exact: EXACT })
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (process.argv.includes("--check")) process.exit(checkEdits({ title: "cloudflare same-key mutants", root, mutants }))

let wrong = false, harness = false
const say = (line) => console.log(line)
const runOn = (label, edits) => {
  // (a copy of its own under the temp folder, removed alone: ticket 329)
  const own = privateCopy(root, `same-key-${label}`, ["src"])
  const copy = own.copy
  try {
    // (each file's edits in order, the core's `applied`, as `--check` checks them: ticket 315)
    const files = new Map()
    for (const file of new Set(edits.map(([f]) => f))) {
      const made = applied(readFileSync(join(copy, file), "utf8"), edits.filter(([f]) => f === file).map(([, from, to]) => [from, to]))
      if (made.why !== undefined) return { harness: `the edit of ${file} does not apply once: ${made.why}` }
      files.set(file, made.text)
    }
    for (const f of edits.length === 0 ? [HOST] : [...files.keys()]) {
      const text = files.get(f) ?? readFileSync(join(copy, f), "utf8")
      writeFileSync(join(copy, f), `console.log("shem-mutant-mark ${label}");\n${text}`)
    }
    const r = spawnSync(process.execPath, [join(root, "test", "same-key.mjs")], { cwd: root, encoding: "utf8", env: { ...process.env, SHEM_SAME_KEY_SRC: join(copy, "src") }, timeout: 300_000, maxBuffer: 256 * 1024 * 1024 })
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`
    if (r.error !== undefined) return { harness: r.error.message }
    if (!out.includes(`shem-mutant-mark ${label}`)) return { harness: "its edited source was not loaded (no mark)" }
    return { out }
  } finally { own.remove() }
}
/** The `not ok` block of check `name` (its line and the indented lines under it), or undefined when it passed. */
const failure = (out, name) => {
  const lines = out.split("\n"), at = lines.findIndex((l) => l.startsWith(`not ok - ${name} `))
  if (at < 0) return lines.some((l) => l.startsWith(`ok - ${name} `)) ? undefined : null
  const block = [lines[at]]
  for (let i = at + 1; i < lines.length && lines[i].startsWith("  "); i++) block.push(lines[i])
  return block.join("\n")
}
let controlPassed = false
const control = runOn("control", [])
if (control.harness !== undefined) { say(`not ok - same-key-mutants: control: harness error: ${control.harness}`); harness = true }
else if (/^not ok - /m.test(control.out) || !/^ok - CF-SK6 /m.test(control.out)) { say(`not ok - same-key-mutants: control: same-key.mjs unmutated did not pass\n${control.out.split("\n").filter((l) => /^(not )?ok - |^  /.test(l)).join("\n")}`); wrong = true }
else { controlPassed = true; say("ok - same-key-mutants: control passes") }
for (const m of mutants) {
  const r = runOn(m.name, m.edits)
  if (r.harness !== undefined) { say(`not ok - same-key-mutant ${m.name}: harness error: ${r.harness}`); harness = true; continue }
  const f = failure(r.out, m.check)
  const caught = f !== null && f !== undefined && m.expect.test(f)
  if (m.selfTest === true) {
    if (f === null) { say(`not ok - same-key-mutant ${m.name}: harness error: no verdict of ${m.check}`); harness = true }
    else if (caught) { say(`not ok - same-key-mutant ${m.name}: the self-test was reported caught by ${m.check}`); wrong = true }
    else say(`ok - same-key-mutant ${m.name}: self-test, not caught by ${m.check}, as it must not be`)
  }
  else if (f === null) { say(`not ok - same-key-mutant ${m.name}: harness error: no verdict of ${m.check}`); harness = true }
  else if (f === undefined) { say(`not ok - same-key-mutant ${m.name}: not caught (${m.check} passed)`); wrong = true }
  else if (!caught) { say(`not ok - same-key-mutant ${m.name}: ${m.check} failed, not in its own words:\n${f}`); wrong = true }
  else {
    const j = sets.judge(m, control.out, r.out, undefined, controlPassed)
    if (j.wrong) wrong = true
    say(`${j.wrong ? "not ok" : "ok"} - same-key-mutant ${m.name}: caught by ${m.check}${j.note}`)
    if (j.paste !== undefined) say(j.paste)
  }
}
// (--record-sets: a batch that printed sets to paste does not pass)
const unset = sets.end()
if (unset !== undefined) { say(unset); wrong = true }
process.exit(harness ? 2 : wrong ? 1 : 0)
