---
id: 522
title: "Core: each turn runs its handler five times, twice for its outputs and three times to evolve its state"
state: closed
kind: bug
area: [core]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: [373, 1183]
resolution: fixed
closed_by: agent-a19f
---

## Problem

Found in ticket 86's SR1 (`code/shem-cluster/test/self-retake.ts`).
An actor's handler runs 5 times for every turn, so each turn costs 5
times its handler. The contract allows it ("Handlers are pure: the
engine may run one more than once for a turn", the guide,
`code/shem/src/shem/README.md`, about line 4577), so no answer is
wrong. But a handler that does real work, such as SR1's tap emitting 40
elements of 1,000,000 characters, pays for it 5 times.

Measured on main (94411ca1e), one Cluster host, two `add` calls in a
row, no shard lost (the script below): the handler ran 5 times after
the first turn and 10 after the second. The total is 3, so each turn
was applied once. All 5 runs of a turn see the same state. By stack, in
`shem/internal/implement.ts` (built `implement.js`):

- twice from `outputs` (`implement.ts` about line 529, built line 315),
  asked by the engine's `outputsAt` (`engine.ts` line 203, called at
  lines 237, 399 and 534);
- three times from `evolve` (`implement.ts` about line 525, built line
  311), asked by the engine's `evolveAt` (`engine.ts` line 202, called
  at line 210).

`decide` may run it once more for a turn that is not a one-turn
method (`implement.ts` about line 523).

The script, `count-runs.mjs <cluster package folder> <port>` (run
after a Cluster build; it imports the package's built files):

```js
// count-runs.mjs <cluster package folder> <port>: how many times a
// Cluster host runs an actor's handler for each of two turns (two `add`
// calls in a row), with no shard lost (ticket 522, from ticket 86's SR1).
import { join } from "node:path"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
const [pkg, port] = process.argv.slice(2)
const from = (f) => import(join(pkg, f))
const { Effect, Layer, Schema } = await from("node_modules/effect/dist/index.js")
const { Actor } = await from("node_modules/shem/dist/src/shem/index.js")
const ShemCluster = await from("dist/src/shem-cluster.js")
const runs = []
const where = () => new Error().stack.split("\n").slice(2, 6)
  .map((l) => l.trim().replace(/\(file:.*\/(dist\/[^)]*)\)/, "($1)"))
  .join(" < ")
const Tally = Actor.define("crtally", {
  methods: {
    add: { argument: { by: Schema.Number } },
    total: { result: Schema.Number }
  }
})
const tally = Actor.implement(Tally)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: {
    add: ({ state, argument }) => {
      runs.push(`add ${argument.by} on ${state}: ${where()}`)
      return { state: state + argument.by }
    },
    total: ({ state, succeed }) => [succeed(state)]
  }
})
const dir = mkdtempSync(join(tmpdir(), "m086-"))
await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemCluster.host({
    actors: [tally], sqlite: join(dir, "c.db"),
    runner: { port: Number(port) }
  }))
  const c = Actor.client(Tally)()
  yield* Effect.provide(c.add({ by: 1 }), ctx)
  console.log(`after the first turn: ${runs.length} runs`)
  yield* Effect.provide(c.add({ by: 2 }), ctx)
  const total = yield* Effect.provide(c.total(), ctx)
  console.log(`after the second turn: ${runs.length} runs; the total ${total}`)
  for (const r of runs) console.log(`  ${r}`)
})))
rmSync(dir, { recursive: true, force: true })
process.exit(0)
```

## Expected

A turn's handler is run once for the turn, and its reaction is used for
both its outputs and its new state, as the contract allows. A replay
after a restart may run it again.

## Plan

Compute each turn's reaction once and reuse it for `outputs` and
`evolve`. It could be kept with the decision (`HandlerRun`), or in a
cache keyed by the turn's context. First find why `outputsAt` is asked
twice and `evolveAt` three times for one turn. The engine may fold the
same operation more than once, for example to compute the state before
and after the turn's outputs. The fix must keep what the recomputation
gives today: the same outputs and state for the same turn on every
provider, and on a replay.

## Done when

- The count is 1 for a turn with no replay, with a check on core's
  memory provider and on Cluster, and a mutant that reinstates a
  recomputation.
- Core's `npm test` and `npm run properties` pass, and the providers'
  test files for turns and replays.

## Log

- 2027-01-01: built (agent-a19f). Where the five runs come from, on
  memory as on Cluster:
  - the engine's `decide` asks for the outputs (`react`) and then
    evolves the state as it applies the `ev` op;
  - the host then calls the engine's `evolve(log, s)`, which evolves it
    again;
  - it then calls `outputs(s, log)`, which asks for the outputs again
    and, replaying the ops, evolves once more.

  An event handler's `decide` runs it a sixth time. Every ask is made
  from the same node state by the same decision object, so the four
  runs after the first are redundant. An implementation now keeps a
  turn's reaction by its decision, with the state it was run on
  (`reactionOf`, decision 1183). The count is 1 a turn. A decision
  decoded from a log (a replay) runs the handler again. Tests:
  `test/handler-runs.ts` (memory: a one-turn method, a method machine's
  start and its response, an actor's event handler, a handler that
  throws), `test/handler-runs-mutants.mjs` (the reuse taken away, and
  the outputs' reuse alone; a self-test), Cluster's
  `test/ticket522.ts` (two turns, two runs). Fail-first: on Cluster
  with the reuse taken away, the check counts five runs of the first
  turn.
