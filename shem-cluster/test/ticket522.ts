/**
 * Ticket 522, Cluster's part: a Cluster host runs a turn's handler once (it ran five times: twice for the turn's
 * outputs, three times to evolve its state), with no shard lost. Two `add` turns in a row on one host: two runs, each
 * on the state before it, and the total the two gave (ticket 86's SR1 found it). Prints `ok - <name>` or `not ok -
 * <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-ticket522-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const port = await portBlock(2)
const runs: Array<string> = []
const Tally = Actor.define("t522tally", { methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: {
    add: ({ state, argument }) => { runs.push(`add ${argument.by} on ${state}`); return { state: state + argument.by } },
    total: ({ state, succeed }) => [succeed(state)]
  }
})
const name = "T522-CL1 a Cluster host runs each turn's handler once: two add turns, two runs, each on the state before it, and the total both gave"
const exit = await Effect.runPromiseExit(Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemCluster.host({ actors: [tally], sqlite: join(dir, "t522.db"), runner: { port } }) as never)
  const c = Actor.client(Tally)()
  yield* Effect.provide(c.add({ by: 1 }), ctx as never)
  assert.deepEqual(runs, ["add 1 on 0"], "after the first turn")
  yield* Effect.provide(c.add({ by: 2 }), ctx as never)
  assert.deepEqual(runs, ["add 1 on 0", "add 2 on 1"], "after the second turn")
  assert.equal(yield* Effect.provide(c.total(), ctx as never), 3)
})).pipe(Effect.timeout("90 seconds")) as Effect.Effect<void, unknown>)
if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
else console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`)
process.exit(Exit.isSuccess(exit) ? 0 : 1)
