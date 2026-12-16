/**
 * Property suite: deploys with work in flight (ticket 13, decision 409). A deploy is a restart in which the code
 * changed: a new provider, built from another version of the code, over the same store.
 *
 * Every case starts on v1 (`deploys-app.ts`): an actor takes a state (n = 5), an invocation of `hold` and one of
 * `watch` are opened and kept by receipts, and `watch` has one element (1). Then one or two deploys follow, each of
 * any version (v1, a field added, renamed by a transform, a field removed with or without a transform, a field's type
 * changed, `hold` removed), on the memory store or SQLite. After each deploy the case calls `add` once (or sees it
 * refused) and, where the actor is hosted, pushes an element (the deploy's number + 1, scaled by the version); after
 * the last it releases `hold` and stops `watch`. Then it attaches both receipts.
 *
 * Dimensions (every combination, decision 289): the first deploy (7 versions), the second (none, or 7), the store
 * (2): 112 cases.
 *
 * The oracle is a model a few lines long (`deploys-model.ts`, shared with the other providers' deploy properties):
 * which state shapes each version reads, so whether each deploy hosts the actor, the state it ends with, and each
 * receipt's elements and end.
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH`.
 */
import { Effect, Layer, Logger } from "effect"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Invocation, ShemProvider } from "../../src/shem/index.js"
import type { Failure } from "./common.js"
import { fail, finish } from "./common.js"
import { combinations, Coverage, dimension, shapePass } from "./shapes.js"
import { tempDir } from "../temp.js"
import { Counter, CounterLess, counter, describe } from "../deploys-app.js"
import { deploysCase, VERSIONS, type Version } from "./deploys-model.js"

const STORES = ["memory store", "SQLite"] as const
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()

interface Case { readonly deploys: ReadonlyArray<Version>; readonly store: string }
const runCase = (cs: Case): Effect.Effect<Failure | undefined> => Effect.suspend(() => {
  const dir = cs.store === "SQLite" ? tempDir(join(scratch, "shem-deploys-")) : undefined
  // (one memory store for the case's every process, as a file is one)
  const store = dir ? ShemProvider.sqliteStore(join(dir, "shem.db")) : Layer.succeedContext(Effect.runSync(Layer.build(ShemProvider.memoryStore).pipe(Effect.scoped)))
  const deployed = <A>(v: Version, program: Effect.Effect<A, unknown, any>): Effect.Effect<A, unknown> =>
    Effect.scoped(Effect.flatMap(Layer.build(ShemProvider.host(counter(v) as never).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store as never), Layer.provide(Logger.layer([])))),
      (ctx) => Effect.provide(program, ctx as never))) as never
  return deploysCase({ Actor, Invocation, Counter, CounterLess, describe }, cs.deploys, deployed).pipe(
    Effect.map((why) => why === undefined ? undefined : fail(why)),
    Effect.catchCause((cause) => Effect.succeed(fail(`the case failed: ${String(cause).split("\n").slice(0, 3).join(" ")}`))),
    Effect.ensuring(Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })))
})

finish(Effect.gen(function* () {
  const dims = [dimension("first deploy", VERSIONS), dimension("second deploy", ["none", ...VERSIONS]), dimension("store", STORES)]
  const cov = new Coverage("deploys", dims)
  yield* shapePass("deploys: after each deploy the actor runs the newest code that reads its state, or is not hosted (Unavailable) with its snapshot left as it was; open invocations and streams go on, or end once, as the model says", cov, combinations(dims),
    (row): Case => ({ deploys: row["second deploy"] === "none" ? [row["first deploy"] as Version] : [row["first deploy"] as Version, row["second deploy"] as Version], store: row["store"]! }),
    runCase, (x) => `${["v1", ...x.deploys].join(" -> ")} / ${x.store}`)
  cov.report()
}))
