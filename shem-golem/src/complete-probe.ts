/**
 * `scripts/complete-trap.mjs`'s probe (ticket 138): a durable agent with no Shem code that completes a promise of its
 * own through `Agents.Promises.complete`, as `completeOwn` (src/shem-golem.ts) does, and says what its JavaScript saw.
 * `missing`: a promise id of this agent that was never created (a created one's oplog index plus 10^6), so Golem's
 * promise service fails the completion (`PromiseNotFound`); on Golem 1.6.5 `complete_promise` traps the invocation on
 * any such error (`handle.trap`, golem-worker-executor/src/durable_host/golem/v1x/mod.rs:241-252), so the method never
 * answers. `own`: the created id itself, completed, which answers `returned: success` (the check's mutant: a
 * completion that returns to JavaScript).
 */
import { Effect, Exit, Schema } from "effect"
import { Agents, defineAgent, method } from "@golemcloud/effect-golem"

export const CompleteProbe: any = defineAgent({
  name: "CompleteProbe",
  description: "Completes a promise of its own, created or never created: ticket 138's probe of complete_promise's failure",
  mode: "durable",
  id: { name: Schema.String },
  methods: { complete: method({ input: { kind: Schema.String }, success: Schema.String }) }
} as never)
CompleteProbe.implement({
  init: () => Effect.void,
  methods: () => ({
    complete: ({ kind }: { kind: string }) => Effect.gen(function* () {
      const made = (yield* Agents.Promises.create) as { readonly oplogIdx: bigint }
      const id = kind === "missing" ? { ...made, oplogIdx: made.oplogIdx + 1_000_000n } : made
      const e = yield* Effect.exit(Agents.Promises.complete(id as never, new TextEncoder().encode("probe")))
      return Exit.isSuccess(e) ? "returned: success" : `returned: failure ${String(e.cause).slice(0, 300)}`
    })
  })
} as never)
