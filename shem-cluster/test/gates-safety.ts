/**
 * The streaming checks' safety judges (`runsSafety`, `wordsSafety` in `gates.ts`) judge an honest `Unavailable` as
 * liveness, never as a breach of safety (ticket 123, folding ticket 28's safety line): a call answered `Unavailable`
 * at a stated bound (its mid-call bound, no runner holding its shard) was not served, and said so; what it heard is
 * still judged, each element once, from one run. A failure that is no `Unavailable` stays a breach.
 *
 * - GS1 `endOf` records an `Unavailable` end as `unavailable <reason>`, which `unanswered` counts as not answered;
 * - GS2 `runsSafety` and `wordsSafety` find no breach in an `Unavailable` end, but still find one in the elements it
 *   heard (two runs spliced) and in a failure that is no `Unavailable`.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Exit } from "effect"
import { Unavailable } from "shem/provider"
import { endOf, runsSafety, unanswered, wordsSafety } from "./gates.js"

let failed = false
const check = (name: string, body: () => string) => {
  try { console.log(`ok - ${name} (${body()})`) } catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e).split("\n").slice(0, 8).join("\n  ")}`) }
}
const unavailable = Exit.die(new Unavailable({ kind: "actor", name: "t28sender", reason: { _tag: "Unconfirmed", detail: "no runner answered the call for 47 s, its mid-call bound (47 s): no runner holds its shard" }, ran: true } as never))
const failure = Exit.die(new Error("boom"))

check("GS1 an Unavailable end is recorded as unavailable, and counted not answered", () => {
  const end = endOf(unavailable)
  assert.ok(end.startsWith("unavailable Unconfirmed"), `an Unavailable end recorded as ${end}`)
  assert.ok(unanswered(end), "an Unavailable end counted as answered")
  assert.ok(endOf(failure).startsWith("failed "), `the control: a failure recorded as ${endOf(failure)}`)
  return end.slice(0, 40)
})

check("GS2 the safety judges find no breach in an Unavailable end, and still find one in its elements and in another failure", () => {
  const u = endOf(unavailable), f = endOf(failure)
  assert.deepEqual(runsSafety([{ what: "a", elements: ["r1:x:1", "r1:x:2"], end: u }], 3), [], "runsSafety judged an Unavailable end a breach")
  assert.deepEqual(wordsSafety([{ what: "a", elements: [], end: u }], ["w1", "w2"]), [], "wordsSafety judged an Unavailable end a breach")
  assert.equal(runsSafety([{ what: "a", elements: ["r1:x:1", "r2:y:2"], end: u }], 3).length, 1, "runsSafety did not find two runs spliced before an Unavailable end")
  assert.equal(runsSafety([{ what: "a", elements: [], end: f }], 3).length, 1, "runsSafety did not find a failure that is no Unavailable")
  assert.equal(wordsSafety([{ what: "a", elements: [], end: f }], ["w1"]).length, 1, "wordsSafety did not find a failure that is no Unavailable")
  return "Unavailable: liveness; splice and other failures: breaches"
})

process.exit(failed ? 1 : 0)
