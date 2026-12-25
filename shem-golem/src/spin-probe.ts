/**
 * `scripts/spin-starve.mjs`'s probes (ticket 139), with no Shem code:
 * - `SpinProbe.spin({ ms, every })`: keeps its agent busy in its own code for `ms`, reading the clock (a host call)
 *   once every `every` steps, as `fnfreeze` (src/app.ts) does; answers how long it was.
 * - `TickProbe.tick({ n, ms })`: sleeps `ms` `n` times in its own invocation and answers each sleep's real length,
 *   which on an executor with nothing else running is `ms` plus a few.
 * While one agent spins, another's sleeps must still end on time: Golem's executor yields a running instance at every
 * epoch (10 ms, worker-executor.toml's `epoch_interval`, `tokio::task::yield_now`, golem-worker-executor/src/worker/
 * instance/mod.rs:823-836).
 */
import { Effect, Schema } from "effect"
import { defineAgent, method } from "@golemcloud/effect-golem"

export const SpinProbe: any = defineAgent({
  name: "SpinProbe",
  description: "Keeps its agent busy in its own code for a while: ticket 139's probe of an executor beside a busy instance",
  mode: "durable",
  id: { name: Schema.String },
  methods: { spin: method({ input: { ms: Schema.Number, every: Schema.Number }, success: Schema.Number }) }
} as never)
SpinProbe.implement({
  init: () => Effect.void,
  methods: () => ({
    spin: ({ ms, every }: { ms: number; every: number }) => Effect.sync(() => {
      const t = Date.now()
      let x = 0, now = t
      while (now - t < ms) { for (let i = 0; i < every; i++) x = (x * 31 + i) % 1_000_003; now = Date.now() }
      return now - t + (x === -1 ? 1 : 0)
    })
  })
} as never)

export const TickProbe: any = defineAgent({
  name: "TickProbe",
  description: "Sleeps a number of times and answers how long each sleep was: ticket 139's probe",
  mode: "durable",
  id: { name: Schema.String },
  methods: { tick: method({ input: { n: Schema.Number, ms: Schema.Number }, success: Schema.Array(Schema.Number) }) }
} as never)
TickProbe.implement({
  init: () => Effect.void,
  methods: () => ({
    tick: ({ n, ms }: { n: number; ms: number }) => Effect.gen(function* () {
      const took: Array<number> = []
      for (let k = 0; k < n; k++) {
        const t = Date.now()
        yield* Effect.sleep(ms)
        took.push(Date.now() - t)
      }
      return took
    })
  })
} as never)
