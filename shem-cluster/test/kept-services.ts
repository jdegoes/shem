/**
 * Ticket 297 on Effect Cluster: a kept run's services. A run one per key (a call with a key its caller gave, through
 * the function's table, ticket 118 F2) runs with its host's services, its implementation's build context, a client
 * of every function the runner hosts (its own included) and the evidence of every actor it hosts, never its caller's; core's check
 * (code/shem/test/kept-services.ts) is memory's and SQLite's. Before, Cluster's kept run had its caller's services when
 * its function was not registered, and only its build context (no hosted client) when it was.
 *
 * - KS-CL1: on one runner over SQLite, `kscfree` (built over the provider) and `kscreg` (registered), each built with a
 *   service of its own Layer (`BuildOnly`). Called with a key, each run sees its build service, calls its own client
 *   and a sibling's (`kscleaf`, merged beside it), calls an actor hosted beside it (`kscactor`, whose `Actor.Available`
 *   its host gives, not its build), and does not see `CallerOnly`, which only its caller provides.
 *   Called without a key, each sees `CallerOnly` and its build service.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { Actor, Fn, Idempotency, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

class CallerOnly extends Context.Service<CallerOnly, { readonly from: string }>()("test/kept-services/CallerOnly") {}
class BuildOnly extends Context.Service<BuildOnly, { readonly from: string }>()("test/kept-services/BuildOnly") {}
const Mode = Schema.Literals(["leaf", "own", "sibling", "actor", "build", "caller"])
const KsFree = Fn.define("kscfree", { argument: { mode: Mode }, result: Schema.String })
const KsReg = Fn.define("kscreg", { argument: { mode: Mode }, result: Schema.String })
const KsLeaf = Fn.define("kscleaf", { result: Schema.String })
const KsActor = Actor.define("kscactor", { make: { id: Schema.String }, methods: { get: { result: Schema.Number } } })
const ksActor = Actor.implement(KsActor)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { get: ({ state, succeed }) => [succeed(state)] } })

const heard = (exit: Exit.Exit<unknown, unknown>): string =>
  Exit.isSuccess(exit) ? `v:${String(exit.value)}` : `e:${Cause.pretty(exit.cause).split("\n")[0]}`
// (the bound only fails a check: function-table.ts's WAIT for one call)
const BOUND = "30 seconds"
const body = (self: typeof KsFree | typeof KsReg) => ({ mode }: { readonly mode: typeof Mode.Type }) => Effect.gen(function* () {
  if (mode === "leaf") return "leaf"
  if (mode === "own") return `own ${heard(yield* Effect.exit(Fn.client(self as typeof KsFree)({ mode: "leaf" })))}`
  if (mode === "sibling") return `sibling ${heard(yield* Effect.exit(Fn.client(KsLeaf)()))}`
  if (mode === "actor") return `actor ${heard(yield* Effect.exit(Effect.timeout(Actor.client(KsActor)({ id: "ks" }).get() as Effect.Effect<number>, BOUND)))}`
  if (mode === "build") return (yield* Effect.serviceOption(BuildOnly))._tag === "Some" ? "build seen" : "build not seen"
  return (yield* Effect.serviceOption(CallerOnly))._tag === "Some" ? "caller seen" : "caller not seen"
}) as Effect.Effect<string>
const build = Layer.succeed(BuildOnly, { from: "build" })
const ksFree = Fn.implement(KsFree)(body(KsFree)).pipe(Layer.provide(build))
const ksReg = Fn.implement(KsReg)(body(KsReg)).pipe(Layer.provide(build))
const ksLeaf = Fn.implement(KsLeaf)(() => Effect.succeed("leaf"))
const functions = Layer.mergeAll(ksFree, ksLeaf, ShemProvider.register(KsReg).pipe(Layer.provideMerge(ksReg)), ShemProvider.host(ksActor))

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.scoped(Effect.timeout(body, "120 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const port = await portBlock(2)
const ks = Effect.gen(function* () {
  const sqlite = join(tempDir(join(tmpdir(), "shem-cluster-kept-services-")), "shem.db")
  const app = (functions as Layer.Layer<any, never, any>).pipe(Layer.provideMerge(ShemCluster.provider),
    Layer.provideMerge(ShemCluster.runner({ sqlite, runner: { port } }) as Layer.Layer<any, unknown>), Layer.provide(Logger.layer([])))
  const ctx = (yield* Layer.build(app)) as Context.Context<never>
  let n = 0
  const call = (f: typeof KsFree | typeof KsReg, mode: typeof Mode.Type, kept: boolean) => {
    const c = Fn.client(f as typeof KsFree)({ mode }) as Effect.Effect<string>
    const e = Effect.provideService(kept ? Idempotency.withIdempotencyKey(c, `k${n++}`) : c, CallerOnly, { from: "caller" })
    return Effect.map(Effect.exit(Effect.timeout(Effect.provide(e, ctx), BOUND)), heard)
  }
  for (const [f, what] of [[KsFree, "a function built over the provider"], [KsReg, "a registered function"]] as const) {
    assert.equal(yield* call(f, "build", true), "v:build seen", `${what}, kept: its run sees its build service`)
    assert.equal(yield* call(f, "own", true), "v:own v:leaf", `${what}, kept: its run calls its own client`)
    assert.equal(yield* call(f, "sibling", true), "v:sibling v:leaf", `${what}, kept: its run calls a sibling's client, merged beside it`)
    assert.equal(yield* call(f, "actor", true), "v:actor v:0", `${what}, kept: its run calls an actor hosted beside it`)
    assert.equal(yield* call(f, "caller", true), "v:caller not seen", `${what}, kept: its run does not see a service only its caller provides`)
    assert.equal(yield* call(f, "caller", false), "v:caller seen", `${what}, plain: the call sees its caller's service`)
    assert.equal(yield* call(f, "build", false), "v:build seen", `${what}, plain: the call sees its build service`)
  }
})

await Effect.runPromise(check("KS-CL1 Cluster: a kept run has its host's services, its own and its siblings' clients and its actors, never its caller's, registered or not; a plain call keeps its caller's", ks))
if (failed) process.exit(1)
