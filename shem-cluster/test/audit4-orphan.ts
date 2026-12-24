/**
 * The fourth audit's finding 16: an element that reaches a function call's entity before its `Run` was answered within
 * a minute if no run had begun (the orphan rule, for a call long over), so a `Run` arriving later than that, on another
 * runner, found none of its input, and waited for it for ever. The input is now kept in the store whenever its `Run`
 * is still to be answered.
 *
 * In-process (`audit4-world.ts`): a call's `Run` is saved in the message storage due 70 s from now (Cluster's
 * `DeliverAt`), and two elements ("w1", ".") are sent to its entity at once; 63 s on (past the minute), the provider
 * stops and another is built over the same storage, which runs the call at its time. The run must get both elements.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { DateTime, Effect, Exit, PrimaryKey, Schema, Scope } from "effect"
import { ClusterSchema, DeliverAt, Entity } from "effect/cluster"
import { Rpc } from "effect/rpc"
import { log } from "./audit4-app.js"
import { until, world } from "./audit4-world.js"
import { PROTOCOL } from "../src/shem-cluster.js"

/** The provider's own messages to a `ShemFn` entity, as the cluster saves them (a `Run` due later), sent at this
 *  protocol (`p`: one of another is dropped, decision 570). */
class Envelope extends Schema.Class<Envelope>("shem/cluster/Envelope")({ id: Schema.String, wire: Schema.String, p: Schema.Number }) {
  [PrimaryKey.symbol]() { return this.id }
}
class LaterRun extends Schema.Class<LaterRun>("audit4/LaterRun")({ id: Schema.String, wire: Schema.String, at: Schema.DateTimeUtc, p: Schema.Number }) {
  [DeliverAt.symbol]() { return this.at }
  [PrimaryKey.symbol]() { return this.id }
}
const Fn = Entity.make("ShemFn", [
  Rpc.make("Run", { payload: LaterRun }).annotate(ClusterSchema.Persisted, true),
  Rpc.make("Input", { payload: Envelope }).annotate(ClusterSchema.Persisted, true)
])

let failed = false
/** When the `Run` is due (ms from now); the restart is 7 s before. (`A4_ORPHAN_DUE` shortens it, to look at the run: the
 *  finding needs over a minute.) */
const DUE = Number(process.env.A4_ORPHAN_DUE ?? 70_000)
const body = Effect.gen(function* () {
  const w = yield* world
  const wrong: Array<string> = []
  log.recv.clear()
  let scope = yield* Scope.make()
  yield* w.start(scope)
  const client = (yield* w.sharding().makeClient(Fn as never)) as unknown as (id: string) => Record<string, (p: unknown, o?: unknown) => Effect.Effect<void, unknown>>
  const entity = "-|a4orphan"
  const call = { t: "call", handle: "a4orphan", name: "a4recv", argument: null, key: "k", replyTo: { kind: "void" }, by: "a4sender" }
  yield* client(entity)["Run"]!(new LaterRun({ p: PROTOCOL, id: `call:${entity}`, wire: JSON.stringify(call), at: DateTime.makeUnsafe(Date.now() + DUE) }), { discard: true })
  for (const [i, word] of ["w1", "."].entries())
    yield* client(entity)["Input"]!(new Envelope({ p: PROTOCOL, id: `a4orphan-${i}`, wire: JSON.stringify({ t: "element", handle: "a4orphan", value: word, toCaller: false }) }), { discard: true })
  yield* Effect.sleep(DUE - 7_000)
  console.log(`# entity ${entity}: store ${JSON.stringify(w.keys("~in/", "~fnend/", "~fnrun/"))}`)
  if (log.recv.size > 0) wrong.push("the control: the call ran before its time")
  yield* Scope.close(scope, Exit.void)
  scope = yield* Scope.make()
  yield* w.start(scope)
  const ended = () => [...log.recv.values()].find((r) => r.end !== undefined)
  if (!(yield* until(() => ended() !== undefined, 20_000))) {
    wrong.push(`the run never ended: it took ${[...log.recv.values()].map((r) => r.got.join(",") || "nothing").join("; ") || "nothing (it never began)"}`)
    // (where its `Run` stands in the message storage)
    const address = { entityType: "ShemFn", entityId: entity } as never
    const rid = yield* Effect.orDie(w.messages.requestIdForPrimaryKey({ address, tag: "Run", id: `call:${entity}` }))
    const replies = rid._tag === "Some" ? yield* Effect.orDie(w.messages.repliesForUnfiltered([rid.value])) : []
    wrong.push(`its Run: ${rid._tag === "Some" ? `saved, replies ${JSON.stringify(replies).slice(0, 400)}` : "not in the message storage"}`)
  }
  else if (!/\|1\|w1\|w1$/.test(ended()!.end!)) wrong.push(`the run answered ${ended()!.end}`)
  if (!(yield* until(() => w.keys("~in/", "~fnend/", "~fnrun/").length === 0, 10_000))) wrong.push(`the store keeps ${w.keys("~in/", "~fnend/", "~fnrun/").join(", ")}`)
  yield* Effect.ignore(Effect.timeout(Scope.close(scope, Exit.void), "10 seconds"))
  yield* w.close
  return wrong
})

const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "120 seconds")))
const wrong = Exit.isSuccess(exit) ? exit.value : [`did not end well: ${String(exit.cause).split("\n").slice(0, 6).join(" | ")}`]
const name = "audit 4 (Cluster): an element that reaches a call's entity over a minute before its Run, across a restart, still reaches the run"
if (wrong.length === 0) console.log(`ok - ${name}`)
else { failed = true; console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}`) }
process.exit(failed ? 1 : 0)
