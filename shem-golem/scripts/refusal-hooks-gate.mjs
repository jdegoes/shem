// The refusal-hooks gate (setup part; decision 669, the coordinator's ruling R2): a one-way input of another Shem
// protocol is refused with no caller to hear it, so whoever holds the state behind it recovers it, in its
// `[ON_REFUSED]` hook (src/shem-golem.ts, run by `unwrapped` on refusing). Read statically from the source: each hook
// in HOOKS is found once, in its agent's implementation, and does what its entry says. Live, deploys.mjs's DG13 catches
// the actor's (`deliver-no-rearm`) and the inbox's snapshot (`inbox-moved-empty`). A record's re-armed expiry is checked
// here only: DG13 runs with helper deletion off, where a record's deadline is judged by `keptUntil` and no waker is
// made, and a deletion-on DG13 waits on Golem's G32 and G38 (a schedule into an agent delivered during its deletion;
// see ~/Documents/golem-bug-reports-2026-12-16/).
// Mutants (`--mutants`): `record-no-rearm` (a record's refused `expire` arms nothing), `record-rearm-old-waker` (armed
// again on the old waker's key, which has deleted itself once it triggered), `watch-no-rearm` (a claim agent's refused
// `wWatch` schedules no watch), `timed-no-rearm` (a timer agent's refused `run` schedules nothing); the gate must refuse
// each by its own words.
//   node scripts/refusal-hooks-gate.mjs [--mutants]
import { readFileSync } from "node:fs"

const ROOT = new URL("..", import.meta.url)
/** Each hook: the agent it belongs to (a line that opens its implementation, before it), the refused method it
 *  recovers, and what its body must say, with the words a failure gives. */
const HOOKS = [
  { agent: "the actor's agent", opens: 'yield* send(outbox, local, w.t === "end" && w.toCaller', method: "deliver", premise: 'method !== "deliver" ? Effect.void', does: [["yield* wake(", "an actor's refused deliver arms no wake-up from its timers"]] },
  { agent: "a timer agent", opens: "init: () => Effect.andThen(atStart, Ref.make<TimedState>({})),", method: "run", premise: 'method !== "run" ? Effect.void', does: [["yield* rearmTimed(", "a timer agent's refused run schedules no due call again"]] },
  { agent: "an inbox (a record)", opens: "const ShemInbox: any = inboxOf(helper.inbox).implement(steady({", method: "expire", premise: 'if (method === "expire" && x.kept && x.keptUntil !== undefined && x.expired !== true)', does: [["yield* expireAt(x.keptUntil, true)", "a record's refused expire arms no expiry again"]] },
  { agent: "an inbox (a claim agent)", opens: "const ShemInbox: any = inboxOf(helper.inbox).implement(steady({", method: "wWatch", premise: 'if (method === "wWatch") {', does: [["yield* watchWorkers(x.handle)", "a claim agent's refused wWatch schedules no watch"]] }
]
/** A record's expiry armed again (`rearm`): a waker of its own, keyed by this protocol, not the old waker's. */
const REARM_KEY = "wake: rearm ? `rc:${handle}:p${PROTOCOL}` : `rc:${handle}`"

const findings = (text) => {
  const wrong = []
  for (const h of HOOKS) {
    const from = text.indexOf(h.opens)
    if (text.split(h.opens).length !== 2) { wrong.push(`${h.agent}: its implementation not found once (${h.opens.slice(0, 60)})`); continue }
    const hook = text.indexOf("[ON_REFUSED]:", from)
    if (hook < 0) { wrong.push(`${h.agent}: no [ON_REFUSED] hook after its implementation opens`); continue }
    // (its body: from the hook to the next method at its depth, the line that ends `}),` or `})` at its indent)
    const indent = text.slice(text.lastIndexOf("\n", hook) + 1, hook)
    const close = text.indexOf(`\n${indent}})`, hook)
    const body = text.slice(hook, close < 0 ? undefined : close)
    const at = body.indexOf(h.premise)
    if (at < 0) { wrong.push(`${h.agent}: its hook does not take a refused ${h.method} (${h.premise.slice(0, 60)})`); continue }
    for (const [words, says] of h.does) if (!body.slice(at).includes(words)) wrong.push(`${h.agent}: ${says} (no \`${words}\` in its hook)`)
  }
  if (!text.includes(REARM_KEY)) wrong.push("a record's re-armed expiry is not a waker keyed by this protocol: it reaches the old waker, which has deleted itself")
  return wrong
}
const text = readFileSync(new URL("src/shem-golem.ts", ROOT), "utf8")
const wrong = findings(text)
for (const w of wrong) console.log(`not ok - refusal-hooks-gate: ${w}`)
if (wrong.length > 0) process.exit(1)
console.log(`ok - refusal-hooks-gate: ${HOOKS.length} refused one-way inputs recovered by their holders (${HOOKS.map((h) => h.method).join(", ")}); a record's expiry re-armed on a waker of this protocol`)
if (process.argv.includes("--mutants")) {
  const mutants = {
    "record-no-rearm": [["yield* expireAt(x.keptUntil, true)", "yield* Effect.void"], "a record's refused expire arms no expiry again"],
    "record-rearm-old-waker": [["rearm ? `rc:${handle}:p${PROTOCOL}` : `rc:${handle}`", "`rc:${handle}`"], "a record's re-armed expiry is not a waker keyed by this protocol"],
    "watch-no-rearm": [["            yield* watchWorkers(x.handle)\n          }\n        })", "            yield* Effect.void\n          }\n        })"], "a claim agent's refused wWatch schedules no watch"],
    "timed-no-rearm": [["if (due.length > 0) yield* rearmTimed(", "if (due.length > 0) yield* Effect.void, ("], "a timer agent's refused run schedules no due call again"]
  }
  for (const [name, [[from, to], says]] of Object.entries(mutants)) {
    if (text.split(from).length !== 2) { console.log(`not ok - refusal-hooks-gate mutant ${name}: its line is not found once`); process.exit(1) }
    const w = findings(text.replace(from, to))
    const hit = w.find((x) => x.includes(says))
    if (hit !== undefined) console.log(`ok - refusal-hooks-gate mutant ${name} caught: ${hit.slice(0, 160)}`)
    else { console.log(`not ok - refusal-hooks-gate mutant ${name} not caught by its words: ${w.join(" | ").slice(0, 300) || "the gate passed"}`); process.exit(1) }
  }
}
