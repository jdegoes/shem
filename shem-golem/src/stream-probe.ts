/**
 * `scripts/rest-stream-durable.mjs`'s probe (ticket 32, G39): a durable agent with no Shem code and one streaming
 * method, to learn whether Golem's REST `invoke-agent` refuses a streaming method on any agent ("Streaming agent
 * methods require an attached invocation session"), not only on Shem's ephemeral waiter.
 */
import { Effect, Schema, Stream } from "effect"
import { defineAgent, method, WitTypes } from "@golemcloud/effect-golem"

export const StreamProbe: any = defineAgent({
  name: "StreamProbe",
  description: "Streams `n` lines: G39's probe of REST streaming on a durable agent",
  mode: "durable",
  id: { name: Schema.String },
  methods: { lines: method({ input: { n: Schema.Number }, success: WitTypes.AgentStream(Schema.String) }) }
} as never)
StreamProbe.implement({
  init: () => Effect.void,
  methods: () => ({ lines: ({ n }: { n: number }) => Stream.fromIterable(Array.from({ length: n }, (_, i) => `line ${i}`)) })
} as never)
