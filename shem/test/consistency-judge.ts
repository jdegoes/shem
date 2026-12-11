/**
 * The consistency judge (`test/properties/consistency-model.ts`) on runs where the caller's process ended while messages
 * were in flight (`clientEnded`, the "Http client ended" mode): the server never restarted, so none of a restart's
 * loosenings apply, a message whose request never reached the server (`unreached`) applies exactly zero times, and one
 * whose request reached it, its response lost with the process (`responseLost`), at most once.
 * Before, the mode was wired as a restart (`restarted: true`), so a durable message applied twice, or a call applied
 * though its caller heard interruption, passed; and a request that never reached the server was "at most once".
 * Each check also shows the restart's judgement of the same run, which (rightly, for a restart) lets it through.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { judge, type Case, type Observed } from "./properties/consistency-model.js"

let failed = false
const check = (name: string, body: () => void) => {
  try { body(); console.log(`ok - ${name}`) } catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String((e as Error).message).split("\n").join("\n  ")}`) }
}
const run = (log: ReadonlyArray<string>, heard: Observed["heard"], extra: Partial<Observed>): Observed =>
  ({ log, selfReplies: [], heard, relayReplies: [], relayFailed: 0, restarted: false, refused: [], troubles: [], ...extra })

check("CJ-1 the caller ended (no restart): a durable trigger applied twice is a duplicate; after a restart it may be", () => {
  const c: Case = { msgs: [{ id: "m0", kind: "trigger", method: "add", via: "effect", sender: 0 }] }
  const o = run(["m0", "m0"], { m0: { t: "none" } }, {})
  assert.match(judge(c, { ...o, clientEnded: true }) ?? "", /applied 2 times/)
  assert.equal(judge(c, { ...o, restarted: true }), undefined, "the control: a restart's at-least-once lets it through")
})

check("CJ-2 the caller ended: a call applied though its caller heard interruption is refused; after a restart it is not", () => {
  const c: Case = { msgs: [{ id: "m0", kind: "call", method: "add", via: "effect", sender: 0 }] }
  const o = run(["m0"], { m0: { t: "interrupted" } }, {})
  assert.match(judge(c, { ...o, clientEnded: true }) ?? "", /heard interruption/)
  assert.equal(judge(c, { ...o, restarted: true }), undefined, "the control: after a restart a call in flight may be either")
})

check("CJ-3 a request that never reached the server applies exactly zero times (any kind); one that did may fail at most once", () => {
  for (const kind of ["trigger", "triggerAt future", "call", "submit", "timer"] as const) {
    const c: Case = { msgs: [{ id: "m0", kind, method: "add", via: "effect", sender: 0 }] }
    const heard: Observed["heard"] = { m0: { t: kind === "call" || kind === "timer" ? "failed" : "unsent" } }
    assert.match(judge(c, run(["m0"], heard, { clientEnded: true, unreached: ["m0"] })) ?? "", /never reached the server/, kind)
    assert.equal(judge(c, run([], heard, { clientEnded: true, unreached: ["m0"] })), undefined, `${kind}: zero times passes`)
  }
  // (a trigger whose request reached the server but whose send failed, a 500 say: the caller cannot know; at most once)
  const t: Case = { msgs: [{ id: "m0", kind: "trigger", method: "add", via: "effect", sender: 0 }] }
  assert.equal(judge(t, run(["m0"], { m0: { t: "unsent" } }, { clientEnded: true })), undefined)
  assert.equal(judge(t, run([], { m0: { t: "unsent" } }, { clientEnded: true })), undefined)
  assert.match(judge(t, run(["m0", "m0"], { m0: { t: "unsent" } }, { clientEnded: true })) ?? "", /applied 2 times/)
})

check("CJ-4 the caller ended: a trigger whose send returned (kept) and then was lost fails, as on every provider", () => {
  const c: Case = { msgs: [{ id: "m0", kind: "trigger", method: "add", via: "effect", sender: 0 }] }
  assert.match(judge(c, run([], { m0: { t: "none" } }, { clientEnded: true })) ?? "", /was lost/)
})

check("CJ-5 the caller ended: a request that reached the server, its response lost (`responseLost`), applies at most once, whatever its caller heard", () => {
  for (const [kind, t] of [["call", "failed"], ["trigger", "unsent"], ["submit", "unsent"], ["timer", "failed"], ["call", "interrupted"]] as const) {
    const c: Case = { msgs: [{ id: "m0", kind, method: "add", via: "effect", sender: 0 }] }
    const heard: Observed["heard"] = { m0: { t } }
    assert.equal(judge(c, run([], heard, { clientEnded: true, responseLost: ["m0"] })), undefined, `${kind}, heard ${t}: zero times passes`)
    assert.equal(judge(c, run(["m0"], heard, { clientEnded: true, responseLost: ["m0"] })), undefined, `${kind}, heard ${t}: once passes`)
    assert.match(judge(c, run(["m0", "m0"], heard, { clientEnded: true, responseLost: ["m0"] })) ?? "", /applied 2 times/, `${kind}, heard ${t}: twice fails`)
  }
  // (the control: the same call, its caller hearing failure, not excused as a lost response, must have been applied)
  const c: Case = { msgs: [{ id: "m0", kind: "call", method: "add", via: "effect", sender: 0 }] }
  assert.match(judge(c, run([], { m0: { t: "failed" } }, { clientEnded: true })) ?? "", /was lost/)
})

process.exit(failed ? 1 : 0)
