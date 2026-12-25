/**
 * Ticket 118 (decision 780): the callee's table of calls by key, in `ActorHost`, which every provider hosts its actors
 * through (its snapshot, the table in it, committed with the turn). Driven by hand through a transport that records
 * what the host sends, on `samekey` (`same-key-app.ts`, whose answers show a second run):
 *
 * - CT1 a resend of a call one per key after its end (its own handle, as a restart re-sends it) hears the kept end and
 *   runs nothing; so does one with another handle and the same (method, key, scope).
 * - CT2 the scope is part of the key: the same key from two calling actors (two scopes) is two calls; a key its caller
 *   gave (no scope) is a third.
 * - CT3 an invoke with neither `scope` nor `keyed` (an implementation's own key, passed on) runs every time.
 * - CT4 once evicted, a resend first sent at or below the watermark is `Unconfirmed` and runs nothing; a new key first
 *   sent after it runs; a resend with no first send (an outside caller's) runs again.
 * - CT5 the table survives the snapshot: a host restored from it answers a resend with the kept end.
 * - CT6 a stream's elements are kept with its end and replayed; one whose entry is over `endBytes` is `Unconfirmed`.
 * - CT7 a duplicate while the call runs attaches to it: it hears what it emitted so far, then the end, and nothing more
 *   runs.
 * - CT8 an actor's request to an actor is one per key, scoped by its caller, its first send kept and sent again, the
 *   same, with every resend.
 * - CT9 an actor's request under an invocation whose key is an implementation's own (no scope, no keyed) is not one
 *   per key: two invocations under one key make two calls, each run.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Schema } from "effect"
import { Actor, Call, Method } from "../src/shem/index.js"
import type { TableBounds } from "../src/shem/internal/call-table.js"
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
const transportOf = (bounds: TableBounds = DEFAULT_TABLE_BOUNDS) => {
  const sent: Array<Sent> = []
  const clock = { now: 1_000_000 }
  const t: Transport = { send: (to, wire) => { sent.push({ to, wire }) }, schedule: () => {}, defect: () => {}, now: () => clock.now, tableBounds: () => bounds }
  return { t, sent, clock }
}
const ID = { actor: "samekey", key: "ct" }
const arg = (method: string, v?: unknown) => toJson(methodOf(SameKey, method).schemas.argument, v)
const client = (id: string): Address => ({ kind: "client", id })
/** What client `id` heard: its elements, then its end (`= value`, or the reason of an `Unavailable`, or the tag). */
const heard = (sent: ReadonlyArray<Sent>, id: string): Array<string> => sent.filter((s) => s.to.kind === "client" && s.to.id === id).map(({ wire: w }) =>
  w.t === "element" ? String(w.value) : w.t === "end" ? (w.exit?._tag === "Success" ? `= ${String(w.exit.value)}` : w.exit?._tag === "Unavailable" ? `Unavailable ${(w.exit as { reason: { _tag: string } }).reason._tag}` : String(w.exit?._tag)) : w.t)
const invoke = (method: string, handle: string, key: string, extra: Partial<Extract<Wire, { t: "invoke" }>> = {}, argument?: unknown): Wire =>
  ({ t: "invoke", handle, method, argument: arg(method, argument), key, replyTo: client(handle), ...extra }) as Wire
const fresh = (bounds?: TableBounds) => { const tr = transportOf(bounds); return { ...tr, host: ActorHost.start(sameKey, ID, tr.t, { id: "ct" }) } }

check("CT1 a resend after the end hears the kept end and runs nothing, by its handle or another's", () => {
  const { host, sent } = fresh()
  host.receive(invoke("next", "h1", "k", { scope: "caller/a", sent: 10 }))
  host.receive(invoke("next", "h1", "k", { scope: "caller/a", sent: 10 }))
  host.receive(invoke("next", "h2", "k", { scope: "caller/a", sent: 10 }))
  host.receive(invoke("get", "g", "kg"))
  assert.deepEqual(heard(sent, "h1"), ["= 1", "= 1"], "the resend by its handle: the kept end")
  assert.deepEqual(heard(sent, "h2"), ["= 1"], "another handle: the kept end")
  assert.deepEqual(heard(sent, "g"), ["= 1"], "one run")
})

check("CT2 the scope is part of the key: two callers' same key are two calls, a given key a third", () => {
  const { host, sent } = fresh()
  host.receive(invoke("next", "a", "k", { scope: "caller/a", sent: 10 }))
  host.receive(invoke("next", "b", "k", { scope: "caller/b", sent: 10 }))
  host.receive(invoke("next", "c", "k", { keyed: 1 }))
  host.receive(invoke("next", "c2", "k", { keyed: 1 }))
  assert.deepEqual([heard(sent, "a"), heard(sent, "b"), heard(sent, "c"), heard(sent, "c2")], [["= 1"], ["= 2"], ["= 3"], ["= 3"]], "two scopes and a given key: three calls")
})

check("CT3 an invoke with neither scope nor keyed (an implementation's own key) runs every time", () => {
  const { host, sent } = fresh()
  host.receive(invoke("next", "a", "k"))
  host.receive(invoke("next", "b", "k"))
  assert.deepEqual([heard(sent, "a"), heard(sent, "b")], [["= 1"], ["= 2"]], "an implementation's own key: each call runs")
})

check("CT4 evicted: a resend first sent at or below the watermark is Unconfirmed; a later key runs; one with no first send runs again", () => {
  const { host, sent } = fresh({ ...DEFAULT_TABLE_BOUNDS, count: 1 })
  host.receive(invoke("next", "a", "ka", { scope: "caller/a", sent: 10 }))
  host.receive(invoke("next", "b", "kb", { scope: "caller/a", sent: 20 }))
  host.receive(invoke("next", "a2", "ka", { scope: "caller/a", sent: 10 }))
  host.receive(invoke("next", "x", "kx", { scope: "caller/a", sent: 5 }))
  host.receive(invoke("next", "c", "kc", { scope: "caller/a", sent: 30 }))
  host.receive(invoke("next", "o", "ko", { keyed: 1 }))
  host.receive(invoke("next", "p", "kp", { keyed: 1 }))
  host.receive(invoke("next", "o2", "ko", { keyed: 1 }))
  assert.deepEqual(heard(sent, "a2"), ["Unavailable Unconfirmed"], "the evicted key's resend")
  assert.deepEqual(heard(sent, "x"), ["Unavailable Unconfirmed"], "a key never seen, first sent below the watermark")
  assert.deepEqual(heard(sent, "c"), ["= 3"], "a key first sent after the watermark runs")
  assert.deepEqual([heard(sent, "o"), heard(sent, "p"), heard(sent, "o2")], [["= 4"], ["= 5"], ["= 6"]], "no first send: evicted, it runs again")
})

check("CT5 the table survives the snapshot: a restored host answers a resend with the kept end", () => {
  const { host, sent, t } = fresh()
  host.receive(invoke("next", "a", "k", { scope: "caller/a", sent: 10 }))
  const snap = JSON.parse(JSON.stringify(host.snapshot()))
  const again = ActorHost.restore(sameKey, ID, t, snap)
  again.receive(invoke("next", "a", "k", { scope: "caller/a", sent: 10 }))
  again.receive(invoke("get", "g", "kg"))
  assert.deepEqual([heard(sent, "a"), heard(sent, "g")], [["= 1", "= 1"], ["= 1"]], "restored: the kept end, one run")
})

check("CT6 a stream's elements are kept with its end and replayed; one over endBytes is Unconfirmed", () => {
  for (const [bounds, want] of [[DEFAULT_TABLE_BOUNDS, ["0", "= 1"]], [{ ...DEFAULT_TABLE_BOUNDS, endBytes: 8 }, ["Unavailable Unconfirmed"]]] as const) {
    const { host, sent } = fresh(bounds)
    host.receive(invoke("watch", "w", "k", { scope: "caller/a", sent: 10 }))
    host.receive(invoke("release", "r", "kr"))
    host.receive(invoke("watch", "w2", "k", { scope: "caller/a", sent: 10 }))
    host.receive(invoke("release", "r2", "kr2"))
    assert.deepEqual(heard(sent, "w"), ["0", "= 1"])
    assert.deepEqual(heard(sent, "w2"), want, `with endBytes ${bounds.endBytes}`)
    assert.deepEqual(heard(sent, "r2"), ["= 0"], "nothing ran again")
  }
})

check("CT7 a duplicate while the call runs attaches to it: what it emitted, then its end; nothing more runs", () => {
  const { host, sent } = fresh()
  host.receive(invoke("watch", "w", "k", { scope: "caller/a", sent: 10 }))
  host.receive(invoke("watch", "w2", "k", { scope: "caller/a", sent: 10 }))
  host.receive(invoke("release", "r", "kr"))
  assert.deepEqual([heard(sent, "w"), heard(sent, "w2"), heard(sent, "r")], [["0", "= 1"], ["0", "= 1"], ["= 1"]], "attached: one watch open, both hear its end")
})

// a caller: `go` asks `samekey`'s `next` and answers it
const Asker = Actor.define("asker118", { methods: { go: { result: Schema.Number } } })
const asker = Actor.implement(Asker)({
  calls: { n: Call.one(SameKey.methods.next) },
  methods: { go: ({ request }: any) => [request.n(undefined, Actor.idFor(SameKey)({ id: "ct" }))] },
  on: { response: { n: ({ response, succeedFor, handle }: any) => [succeedFor(handle, response._tag === "Success" ? response.value : -1)] } }
} as never)
const ASKER = { actor: "asker118", key: "a" }
const Asker2 = Actor.define("asker118b", { methods: { go: { result: Schema.Number } } })
const asker2 = Actor.implement(Asker2)({
  methods: {
    go: Method.implement(Asker2.methods.go)({
      calls: { n: Call.one(SameKey.methods.next) },
      on: { start: ({ request }: any) => [request.n(undefined, Actor.idFor(SameKey)({ id: "ct" }))], response: { n: ({ response, succeed }: any) => [succeed(response._tag === "Success" ? response.value : -1)] } }
    } as never)
  }
} as never)
const ASKER2 = { actor: "asker118b", key: "a" }
const toActor = (sent: ReadonlyArray<Sent>) => sent.filter((s) => s.to.kind === "actor" && s.wire.t === "invoke").map((s) => s.wire as Extract<Wire, { t: "invoke" }>)

check("CT8 an actor's request is one per key, scoped by its caller, its first send kept and sent again with every resend", () => {
  const tr = transportOf()
  const host = ActorHost.start(asker as never, ASKER, tr.t)
  host.receive({ t: "invoke", handle: "g1", method: "go", argument: toJson(methodOf(Asker, "go").schemas.argument, undefined), key: "kg", replyTo: client("g1"), keyed: 1 } as Wire)
  const [first] = toActor(tr.sent)
  assert.ok(first !== undefined, "a request sent")
  assert.equal(first.scope, "asker118/a", "scoped by its caller")
  assert.equal(first.sent, 1_000_000, "its first send, now")
  tr.clock.now += 60_000
  for (const [h] of host.pendingCalls()) host.resend(h)
  const resent = toActor(tr.sent).at(-1)!
  assert.deepEqual({ handle: resent.handle, key: resent.key, scope: resent.scope, sent: resent.sent }, { handle: first.handle, key: first.key, scope: first.scope, sent: 1_000_000 }, "the resend: the same key, scope and first send")
})

check("CT9 a request under an implementation's own key is not one per key: two invocations under it make two calls", () => {
  for (const [impl, def, id, how] of [[asker, Asker, ASKER, "one-turn"], [asker2, Asker2, ASKER2, "multi-turn"]] as const) {
    const tr = transportOf()
    const host = ActorHost.start(impl as never, id, tr.t)
    for (const h of ["g1", "g2"]) host.receive({ t: "invoke", handle: h, method: "go", argument: toJson(methodOf(def, "go").schemas.argument, undefined), key: "kimpl", replyTo: client(h) } as Wire)
    const sentNow = toActor(tr.sent)
    assert.equal(sentNow.length, 2, `${how}: two requests`)
    assert.deepEqual(sentNow.map((w) => [w.scope, w.keyed]), [[undefined, undefined], [undefined, undefined]], `${how}: neither is one per key`)
    // (and under a key its caller gave, both are, scoped by the caller)
    const tr2 = transportOf()
    const host2 = ActorHost.start(impl as never, id, tr2.t)
    host2.receive({ t: "invoke", handle: "g", method: "go", argument: toJson(methodOf(def, "go").schemas.argument, undefined), key: "kgiven", replyTo: client("g"), keyed: 1 } as Wire)
    assert.deepEqual(toActor(tr2.sent).map((w) => w.scope), [`${id.actor}/a`], `${how}: under a given key, it is`)
  }
})

process.exit(failed ? 1 : 0)
