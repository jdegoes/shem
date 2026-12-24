/**
 * `scripts/rpc-redo.mjs`'s probe of Golem's enqueue during a deletion, for Invariant Q's fact F1 over agent-to-agent
 * RPC (research note `shem-golem-deletion-safety.md`): `RedoSender.send` triggers `RedoTarget.poke` and nothing else.
 * The check reverts the sender to just after that trigger's Start in its oplog, so the sender makes the trigger again
 * with the same idempotency key (Golem derives it from the Start's index) while the target is being deleted; its
 * control reverts to just before the Start, so the trigger made again carries a new key. No Shem code runs in either.
 */
import { Effect, Ref, Schema } from "effect"
import { defineAgent, method } from "@golemcloud/effect-golem"

export const RedoTarget: any = defineAgent({
  name: "RedoTarget",
  description: "Counts its pokes: the target of the RPC redo probe",
  mode: "durable",
  id: { name: Schema.String },
  methods: {
    poke: method({ input: { n: Schema.Number }, success: Schema.Void }),
    pokes: method({ input: {}, success: Schema.Number })
  }
} as never)
RedoTarget.implement({
  init: () => Ref.make(0),
  methods: (count: Ref.Ref<number>) => ({
    poke: () => Ref.update(count, (n) => n + 1),
    pokes: () => Ref.get(count)
  })
} as never)

export const RedoSender: any = defineAgent({
  name: "RedoSender",
  description: "Triggers a RedoTarget's poke: the sender of the RPC redo probe",
  mode: "durable",
  id: { name: Schema.String },
  methods: {
    send: method({ input: { target: Schema.String, n: Schema.Number }, success: Schema.Void }),
    // (V3: the trigger, then the target's REST DELETE, by this sender, the target's only enqueuer (M1). With `gate`,
    // the DELETE waits for this sender's `RedoGate` to open (read every 5 ms): the check reverts the sender to the
    // trigger's Start while it waits, then opens the gate, so the replay makes the trigger again and deletes right
    // after it. `fork`, the mutant: the DELETE from a second fiber, beside the trigger, not after it has returned)
    sendDelete: method({ input: { target: Schema.String, fork: Schema.Boolean, gate: Schema.Boolean }, success: Schema.Number }),
    // (wakes a reverted sender: Golem replays it, and so makes its reverted trigger again, before it runs this)
    ping: method({ input: {}, success: Schema.Void })
  }
} as never)
RedoSender.implement({
  init: () => Effect.void,
  methods: () => ({
    send: ({ target, n }: { target: string; n: number }) =>
      Effect.scoped(Effect.flatMap(RedoTarget.client.get({ name: target }), (c: any) => c.poke.trigger({ n }))).pipe(Effect.orDie),
    ping: () => Effect.void,
    sendDelete: ({ target, fork, gate }: { target: string; fork: boolean; gate: boolean }) => {
      const send = Effect.scoped(Effect.flatMap(RedoTarget.client.get({ name: target }), (c: any) => c.poke.trigger({ n: 1 })))
      const del = Effect.promise(() => fetch(`${process.env.SHEM_GOLEM_API_URL}/v1/components/${process.env.GOLEM_COMPONENT_ID}/workers/${encodeURIComponent(`RedoTarget(${JSON.stringify(target)})`)}`,
        { method: "DELETE", headers: { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN}` } }).then((r) => r.status, () => 0))
      const self = String(process.env.GOLEM_AGENT_ID).replace(/^RedoSender\("(.*)"\)$/, "$1")
      const isOpen = Effect.scoped(Effect.flatMap(RedoGate.client.get({ name: self }), (c: any) => c.isOpen({}))) as Effect.Effect<boolean>
      const waitGate: Effect.Effect<void> = !gate ? Effect.void : Effect.flatMap(isOpen, (open) => open ? Effect.void : Effect.andThen(Effect.sleep(5), Effect.suspend(() => waitGate)))
      const delAfterGate = Effect.andThen(waitGate, del)
      return (fork ? Effect.map(Effect.all([send, delAfterGate], { concurrency: 2 }), ([, d]) => d) : Effect.andThen(send, delAfterGate)).pipe(Effect.orDie)
    }
  })
} as never)

/** V3's gate, one per sender (named as it is), never deleted: closed until the check opens it. */
export const RedoGate: any = defineAgent({
  name: "RedoGate",
  description: "Closed until opened: the gate a sender of the RPC redo probe waits on before its DELETE",
  mode: "durable",
  id: { name: Schema.String },
  methods: { open: method({ input: {}, success: Schema.Void }), isOpen: method({ input: {}, success: Schema.Boolean }) }
} as never)
RedoGate.implement({
  init: () => Ref.make(false),
  methods: (opened: Ref.Ref<boolean>) => ({ open: () => Ref.set(opened, true), isOpen: () => Ref.get(opened) })
} as never)
