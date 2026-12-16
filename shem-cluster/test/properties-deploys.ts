/**
 * Property suite: deploys with work in flight on Effect Cluster (ticket 13, decision 409), the Cluster half of
 * code/shem/test/properties/deploys.ts: every case of one or two deploys after v1 (7 x 8: each of the seven versions of
 * `deploys-app.ts`, then none or each again), each deploy a runner of that version started over the case's SQLite file
 * after the last one stopped. The model and the case are Shem's own (`shem/test-properties/deploys`): which state
 * shapes each version reads, so whether each deploy hosts the actor, the state it ends with, and what each receipt of
 * an invocation open across the deploys hears.
 *
 * Environment: `SHEM_PROPERTY_SEED`.
 */
import { Effect, Layer } from "effect"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Invocation } from "shem"
import { deploysCase, VERSIONS, type Version } from "shem/test-properties/deploys"
import { combinations, Coverage, dimension } from "shem/test-properties/shapes"
import * as ShemCluster from "../src/shem-cluster.js"
import { Counter, CounterLess, counter, describe } from "./deploys-app.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failures = 0
const port = await portBlock(20)
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
const runCase = (deploys: ReadonlyArray<Version>): Effect.Effect<string | undefined> => {
  const sqlite = join(tempDir(join(tmpdir(), "shem-cluster-pdeploys-")), "shem.db")
  const deployed = <A>(v: Version, program: Effect.Effect<A, unknown, any>): Effect.Effect<A, unknown> =>
    Effect.scoped(Effect.flatMap(Layer.build(ShemCluster.host({ actors: [counter(v)] as never, sqlite, runner: { port } }) as never),
      (ctx) => Effect.provide(program, ctx as never))) as never
  return quiet(deploysCase({ Actor, Invocation, Counter, CounterLess, describe }, deploys, deployed)).pipe(
    Effect.catchCause((cause) => Effect.succeed(`the case failed: ${String(cause).split("\n").slice(0, 3).join(" ")}`)))
}

const started = Date.now()
Effect.runPromise(Effect.gen(function* () {
  const dims = [dimension("first deploy", VERSIONS), dimension("second deploy", ["none", ...VERSIONS])]
  const cov = new Coverage("cluster deploys", dims, () => { failures++ })
  const rows = combinations(dims)
  const bad: Array<string> = []
  for (const row of rows) {
    cov.saw(row)
    const deploys = row["second deploy"] === "none" ? [row["first deploy"] as Version] : [row["first deploy"] as Version, row["second deploy"] as Version]
    const why = yield* runCase(deploys)
    if (why !== undefined) bad.push(`${["v1", ...deploys].join(" -> ")}\n    why: ${why}`)
  }
  const name = "cluster deploys: after each deploy the actor runs the newest code that reads its state, or is not hosted (Unavailable) with its snapshot left as it was; open invocations and streams go on, or end once, as the model says"
  if (bad.length === 0) console.log(`ok - ${name} (every declared shape: ${rows.length} cases)`)
  else { failures++; console.log(`not ok - ${name}\n  ${bad.length} of ${rows.length} cases fail; the first ${Math.min(3, bad.length)}:\n  ${bad.slice(0, 3).join("\n  ")}`) }
  cov.report()
  console.log(`# ${rows.length} cases; ran in ${Date.now() - started} ms`)
})).then(() => process.exit(failures > 0 ? 1 : 0), (e) => { console.error(e); process.exit(1) })
