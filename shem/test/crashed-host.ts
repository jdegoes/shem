/**
 * Ticket 489 part 2a (decision 1086): `ActorHost.receiveCrashed`, a wire whose turn crashed in its provider's own code
 * (Golem's glue around the host, `crashedTurn`), received with what a crashed turn means in the host (`crashed`).
 * Driven by hand on `samekey` (`same-key-app.ts`), through a transport that records what the host sends:
 *
 * - CR1 an invoke received as crashed: its caller hears the call's end, interrupted, with no value; the defect is
 *   reported once, naming it; nothing of the turn is kept (a later `get` answers 0).
 * - CR2 the crash is for that wire's first turn alone: the host goes on, and a later invoke runs as any does.
 * - CR3 a wire that opens no turn (a resent invocation the host already serves) is received as it is, with no crash
 *   and no report, and the crash does not wait for a later turn.
 * - CR4 a resend of the crashed call one per key hears its kept end, interrupted, and runs nothing: a crashed call's
 *   end is kept with its key as any end is (`crashed` answers it through `answer`, decision 780).
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { DEFAULT_TABLE_BOUNDS } from "../src/shem/internal/call-table.js"
import { ActorHost, methodOf } from "../src/shem/internal/host.js"
import type { Address, Transport, Wire } from "../src/shem/internal/host.js"
import { toJson } from "../src/shem/internal/json.js"
import { SameKey, sameKey } from "./same-key-app.js"

let failed = false
const check = (name: string, body: () => void) => {
  try { body(); console.log(`ok - ${name}`) } catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e instanceof Error ? e.stack ?? e.message : e).split("\n").slice(0, 10).join("\n  ")}`) }
}

interface Sent { readonly to: Address; readonly wire: Wire }
const fresh = () => {
  const sent: Array<Sent> = [], defects: Array<string> = []
  const t: Transport = { send: (to, wire) => { sent.push({ to, wire }) }, schedule: () => {}, defect: (m) => { defects.push(m) }, now: () => 1_000_000, tableBounds: () => DEFAULT_TABLE_BOUNDS }
  return { sent, defects, host: ActorHost.start(sameKey, { actor: "samekey", key: "cr" }, t, { id: "cr" }) }
}
const arg = (method: string) => toJson(methodOf(SameKey, method).schemas.argument, undefined)
const client = (id: string): Address => ({ kind: "client", id })
const invoke = (method: string, handle: string, extra: Partial<Extract<Wire, { t: "invoke" }>> = {}): Wire =>
  ({ t: "invoke", handle, method, argument: arg(method), key: `k-${handle}`, replyTo: client(handle), ...extra }) as Wire
/** What client `id` heard: each end, as `= <value>` or its exit's tag. */
const heard = (sent: ReadonlyArray<Sent>, id: string): Array<string> => sent.filter((s) => s.to.kind === "client" && s.to.id === id).map(({ wire: w }) =>
  w.t === "end" ? (w.exit?._tag === "Success" ? `= ${String(w.exit.value)}` : String(w.exit?._tag)) : w.t)

check("CR1 an invoke received as crashed ends interrupted, reported once, nothing kept", () => {
  const { host, sent, defects } = fresh()
  host.receiveCrashed(invoke("next", "a"), new Error("the glue died"))
  assert.deepEqual(heard(sent, "a"), ["Interrupt"], "the crashed call's end")
  assert.equal(defects.length, 1, `one defect report: ${JSON.stringify(defects)}`)
  assert.ok(defects[0]!.includes("the glue died") && defects[0]!.includes("next"), `the report names the method and the defect: ${defects[0]}`)
  host.receive(invoke("get", "g"))
  assert.deepEqual(heard(sent, "g"), ["= 0"], "the crashed turn's state not kept")
})

check("CR2 the crash is for the first turn alone: the host goes on", () => {
  const { host, sent, defects } = fresh()
  host.receiveCrashed(invoke("next", "a"), new Error("x"))
  host.receive(invoke("next", "b"))
  host.receive(invoke("get", "g"))
  assert.deepEqual([heard(sent, "b"), heard(sent, "g")], [["= 1"], ["= 1"]], "a later invoke runs, and its state is kept")
  assert.equal(defects.length, 1, "no other report")
})

check("CR3 a wire that opens no turn is received as it is, and the crash waits for nothing", () => {
  const { host, sent, defects } = fresh()
  host.receive(invoke("next", "a", { scope: "caller/a", sent: 10 }))
  host.receiveCrashed(invoke("next", "a", { scope: "caller/a", sent: 10 }), new Error("x"))
  host.receive(invoke("next", "b"))
  assert.deepEqual(heard(sent, "a"), ["= 1", "= 1"], "the resend hears the kept end, as `receive` answers it")
  assert.deepEqual(heard(sent, "b"), ["= 2"], "the next turn runs, not crashed")
  assert.equal(defects.length, 0, "no report")
})

check("CR4 a resend of the crashed call one per key hears its kept end, interrupted, and runs nothing", () => {
  const { host, sent } = fresh()
  host.receiveCrashed(invoke("next", "a", { scope: "caller/a", sent: 10 }), new Error("x"))
  host.receive(invoke("next", "a2", { key: "k-a", scope: "caller/a", sent: 10 }))
  assert.deepEqual(heard(sent, "a"), ["Interrupt"], "the crashed call")
  assert.deepEqual(heard(sent, "a2"), ["Interrupt"], "its resend: the kept end")
  host.receive(invoke("get", "g"))
  assert.deepEqual(heard(sent, "g"), ["= 0"], "nothing ran")
})

process.exit(failed ? 1 : 0)
