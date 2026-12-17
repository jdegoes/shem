/**
 * Decision 462 on Effect Cluster: a function run's send given up abandons the rest of that run's answers. A run's sends
 * to its caller go through one chain (`ordered`), each tried again until handed to the message storage, and given up
 * once the provider stops or on an interruption; given up, the chain went on, so the run's end could be saved without
 * an element it counts, and its receiver, holding the end for that element (462), waited for ever. Now the rest of
 * the run's answers are abandoned, its `Run` stays unanswered, and is run again (decision 411): its receiver hears the
 * later run as the run it heard lost, interruption.
 *
 * Made deterministically: ticket 27's forwarder (`Fwd`, `ticket27-app.ts`) relays the function's stream to a receipt;
 * the `Sharding` service the provider sends through is wrapped so the forwarder's delivery of element 2 fails once with
 * an interruption (as a send cut off), and given up. Once the run has ended (its own record, `T27_RUNS_DB`), the runner
 * restarts over the same SQLite file; the `Run`, unanswered, runs again; the receipt, attached after the restart, hears
 * element 1 of the first run, then interruption. (Kept going, the forwarder held the first run's end for element 2,
 * and the attach never ended.)
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Effect, Exit, Layer, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Sharding } from "effect/cluster"
import { Actor, Invocation, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { endOf } from "./gates.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-stream-gave-up-"))
const runsDb = join(dir, "runs.db")
// (the function's elements 50 ms apart, and its runs recorded, read as ticket27-app.ts is loaded)
process.env.T27_GAP ??= "50"
process.env.T27_RUNS_DB = runsDb
const { Fwd, fwd, stream } = await import("./ticket27-app.js")

// ---------------------------------------------------------------- the send given up (a wrapped Sharding)

type Send = (payload: unknown, options?: unknown) => Effect.Effect<unknown, unknown>
const hold = { armed: true, failed: 0 }
const wireOf = (payload: unknown): { readonly t?: string; readonly value?: unknown } | undefined => {
  const json = (payload as { wire?: unknown }).wire
  try { return typeof json === "string" ? JSON.parse(json) : undefined } catch { return undefined }
}
const wrapClient = (type: string, client: Record<string, Send>): Record<string, Send> => new Proxy(client, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (type !== "Shem/t27fwd" || k !== "Deliver" || typeof v !== "function") return v
    return (payload: unknown, options?: unknown) => {
      const w = wireOf(payload)
      // (element 2 of the first run, once: its send fails with an interruption, and is given up)
      if (hold.armed && w?.t === "element" && typeof w.value === "string" && w.value.endsWith(":2")) {
        hold.armed = false
        hold.failed++
        return Effect.failCause(Cause.interrupt())
      }
      return (v as Send).call(t, payload, options)
    }
  }
})
const wrapped = Layer.effect(Sharding.Sharding, Effect.map(Effect.service(Sharding.Sharding), (s) => new Proxy(s, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (k !== "makeClient" || typeof v !== "function") return typeof v === "function" ? (v as (...a: Array<unknown>) => unknown).bind(t) : v
    return (entity: { readonly type: string }) => Effect.map((v as (e: unknown) => Effect.Effect<(id: string) => Record<string, Send>>).call(t, entity),
      (make) => (id: string) => wrapClient(entity.type, make(id)))
  }
})))

// ---------------------------------------------------------------- the case

const runs = (): Array<{ run: string; again: number; state: string }> => {
  try {
    const db = new DatabaseSync(runsDb, { readOnly: true })
    try { return db.prepare("select run, again, state from t27_runs").all() as Array<{ run: string; again: number; state: string }> } finally { db.close() }
  } catch { return [] }
}
const port = await portBlock(2)
const sqlite = join(dir, "cluster.db")
const layer = (p: number) => (ShemProvider.host(fwd) as Layer.Layer<never, never, any>).pipe(Layer.provide(stream as Layer.Layer<never, never, any>),
  Layer.provideMerge(ShemCluster.provider), Layer.provideMerge(wrapped), Layer.provideMerge(ShemCluster.runner({ sqlite, runner: { port: p } }) as Layer.Layer<any, unknown>))
const until = (ok: () => boolean, ms: number) => Effect.gen(function* () { for (let t = 0; t < ms && !ok(); t += 20) yield* Effect.sleep(20) })

const body = Effect.gen(function* () {
  const wrong: Array<string> = []
  let scope = yield* Scope.make()
  let ctx = yield* Layer.buildWithScope(layer(port) as unknown as Layer.Layer<never>, scope)
  const receipt = yield* Effect.provide(Actor.client(Fwd)({ k: "g" }).relay.submit({ call: "g" }), ctx)
  // (the first run has given its end: what it sends after the send given up is abandoned)
  yield* until(() => runs().some((r) => r.again === 0 && r.state === "ended"), 20_000)
  if (hold.failed !== 1) wrong.push(`the control: element 2's send failed ${hold.failed} times, not once`)
  if (!runs().some((r) => r.again === 0 && r.state === "ended")) wrong.push(`the control: the first run never ended: ${JSON.stringify(runs())}`)
  yield* Scope.close(scope, Exit.void)
  scope = yield* Scope.make()
  ctx = yield* Layer.buildWithScope(layer(port + 1) as unknown as Layer.Layer<never>, scope)
  const heard: Array<string> = []
  const exit = yield* Effect.exit(Effect.timeout(Effect.provide(Effect.flatMap(Invocation.attach(Fwd)(receipt), (call) =>
    Ch.runForEach(call as never, (e: string) => Effect.sync(() => { heard.push(e) }))), ctx), "60 seconds"))
  const first = runs().find((r) => r.again === 0)?.run
  if (first === undefined) wrong.push("the control: no first run recorded")
  else if (JSON.stringify(heard) !== JSON.stringify([`${first}:1`])) wrong.push(`the receipt heard ${heard.join(" ") || "nothing"}, not ${first}:1 alone`)
  if (endOf(exit) !== "interrupted") wrong.push(`the receipt ended ${endOf(exit)}, not interrupted (the first run lost, decision 411)`)
  if (!runs().some((r) => r.again === 1)) wrong.push(`the call never ran again: ${JSON.stringify(runs())}`)
  yield* Scope.close(scope, Exit.void)
  return wrong
})

const wrong = await Effect.runPromise(body as unknown as Effect.Effect<Array<string>>).catch((e: unknown) => [`the case failed: ${String(e)}`])
const name = "stream gave up: a function run's send given up abandons the rest of its answers, so no end is saved without an element it counts; the run runs again, and its receiver hears interruption (decisions 462, 411)"
if (wrong.length === 0) console.log(`ok - ${name}`)
else console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}`)
process.exit(wrong.length === 0 ? 0 : 1)
