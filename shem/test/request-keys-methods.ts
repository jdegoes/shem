/**
 * Ticket 166: a key its caller gives is one per (actor, method, key) (decision 714), so two methods of one actor
 * invoked with the same given key are two calls, and the requests each makes are its own. Driven by hand through
 * `ActorHost`, as test/call-table-host.ts is: a caller with methods `a` and `b`, each asking `samekey`'s `next` once
 * (in one turn, and in a multi-turn method), both invoked with one given key; their requests are then delivered to
 * one `samekey` host.
 *
 * - RK1 one-turn methods: the two requests' keys differ, and `samekey` runs each (answers 1 and 2), each caller
 *   hearing its own.
 * - RK2 multi-turn methods: the same.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Schema } from "effect"
import { Actor, Call, Method } from "../src/shem/index.js"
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
const transportOf = () => {
  const sent: Array<Sent> = []
  const t: Transport = { send: (to, wire) => { sent.push({ to, wire }) }, schedule: () => {}, defect: () => {}, now: () => 1_000_000, tableBounds: () => DEFAULT_TABLE_BOUNDS }
  return { t, sent }
}
const client = (id: string): Address => ({ kind: "client", id })
const CALLEE = { id: "rk" }
const toActor = (sent: ReadonlyArray<Sent>) => sent.filter((s) => s.to.kind === "actor" && s.wire.t === "invoke").map((s) => s.wire as Extract<Wire, { t: "invoke" }>)
const endOf = (sent: ReadonlyArray<Sent>, handle: string): string => {
  const w = sent.find((s) => s.wire.t === "end" && s.wire.handle === handle)?.wire as Extract<Wire, { t: "end" }> | undefined
  return w === undefined ? "none" : w.exit?._tag === "Success" ? `= ${String(w.exit.value)}` : String(w.exit?._tag)
}

// one-turn methods: each asks `next` in the turn it is invoked in
const OneTurn = Actor.define("rkcaller", { methods: { a: { result: Schema.Number }, b: { result: Schema.Number } } })
const oneTurn = Actor.implement(OneTurn)({
  calls: { n: Call.one(SameKey.methods.next) },
  methods: {
    a: ({ request }: any) => [request.n(undefined, Actor.idFor(SameKey)(CALLEE))],
    b: ({ request }: any) => [request.n(undefined, Actor.idFor(SameKey)(CALLEE))]
  },
  on: { response: { n: ({ response, succeedFor, handle }: any) => [succeedFor(handle, response._tag === "Success" ? response.value : -1)] } }
} as never)
// multi-turn methods: each asks `next` as it starts, and answers what it heard
const MultiTurn = Actor.define("rkcaller2", { methods: { a: { result: Schema.Number }, b: { result: Schema.Number } } })
const asking = (m: unknown) => Method.implement(m as never)({
  calls: { n: Call.one(SameKey.methods.next) },
  on: { start: ({ request }: any) => [request.n(undefined, Actor.idFor(SameKey)(CALLEE))], response: { n: ({ response, succeed }: any) => [succeed(response._tag === "Success" ? response.value : -1)] } }
} as never)
const multiTurn = Actor.implement(MultiTurn)({ methods: { a: asking(MultiTurn.methods.a), b: asking(MultiTurn.methods.b) } } as never)

const both = (impl: unknown, def: typeof OneTurn | typeof MultiTurn, actor: string) => {
  const caller = transportOf()
  const host = ActorHost.start(impl as never, { actor, key: "c" }, caller.t)
  for (const m of ["a", "b"] as const)
    host.receive({ t: "invoke", handle: `g${m}`, method: m, argument: toJson(methodOf(def, m).schemas.argument, undefined), key: "K", replyTo: client(`g${m}`), scope: "" } as Wire)
  const requests = toActor(caller.sent)
  assert.equal(requests.length, 2, "each method made one request")
  // (both delivered to one callee, each answered to the caller)
  const callee = transportOf()
  const target = ActorHost.start(sameKey, { actor: "samekey", key: "rk" }, callee.t, CALLEE)
  for (const r of requests) target.receive({ ...r, replyTo: client(r.handle) })
  assert.deepEqual(requests.map((r) => endOf(callee.sent, r.handle)), ["= 1", "= 2"], "samekey ran each request: a's and b's are two calls")
  assert.notEqual(requests[0]!.key, requests[1]!.key, `a's and b's requests have their own keys (both ${requests[0]!.key}, scope ${requests[0]!.scope})`)
}

check("RK1 one-turn methods invoked with one given key make requests of their own keys, each run", () => both(oneTurn, OneTurn, "rkcaller"))
check("RK2 multi-turn methods invoked with one given key make requests of their own keys, each run", () => both(multiTurn, MultiTurn, "rkcaller2"))

process.exit(failed ? 1 : 0)
