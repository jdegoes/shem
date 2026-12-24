/**
 * `scripts/stall-repro.mjs`'s probe of G34 (a call's creation of a new agent never completes, then the executor
 * stops), with no Shem code: `StallParent.spawn` creates `pairs` pairs of new `StallChild` agents in one invocation,
 * each pair's two at once by awaited calls (as a Shem function call's router and worker create its inbox and input
 * agent at once), the pairs `concurrency` at a time; with `apart`, each pair's two one after the other (the
 * avoidance's shape). Each child keeps a counter, so it has state as Shem's agents do.
 */
import { Effect, Ref, Schema } from "effect"
import { defineAgent, method } from "@golemcloud/effect-golem"

export const StallChild: any = defineAgent({
  name: "StallChild",
  description: "Counts its pings: a new agent made by G34's probe",
  mode: "durable",
  id: { name: Schema.String },
  methods: { ping: method({ input: {}, success: Schema.Number }) }
} as never)
StallChild.implement({
  init: () => Ref.make(0),
  methods: (n: Ref.Ref<number>) => ({ ping: () => Ref.updateAndGet(n, (x) => x + 1) })
} as never)

export const StallParent: any = defineAgent({
  name: "StallParent",
  description: "Creates new StallChild agents in pairs: G34's probe",
  mode: "durable",
  id: { name: Schema.String },
  methods: {
    spawn: method({ input: { run: Schema.String, pairs: Schema.Number, concurrency: Schema.Number, apart: Schema.Boolean }, success: Schema.Number })
  }
} as never)
StallParent.implement({
  init: () => Effect.void,
  methods: () => ({
    spawn: ({ run, pairs, concurrency, apart }: { run: string; pairs: number; concurrency: number; apart: boolean }) => {
      const ping = (name: string) => Effect.scoped(Effect.flatMap(StallChild.client.get({ name }), (c: any) => c.ping({}) as Effect.Effect<number>))
      const pair = (i: number) => Effect.forEach([`${run}-${i}-a`, `${run}-${i}-b`], ping, { concurrency: apart ? 1 : 2 })
      return Effect.forEach(Array.from({ length: pairs }, (_, i) => i), pair, { concurrency, discard: true }).pipe(Effect.as(pairs * 2), Effect.orDie)
    }
  })
} as never)
