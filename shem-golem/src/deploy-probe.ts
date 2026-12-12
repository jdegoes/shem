/**
 * `scripts/deploy-check.mjs`'s yardstick for Golem's own hold during a deploy: an ephemeral agent served through
 * Golem's HTTP gateway at `/deploy-probe` (a new phantom per request, as Shem's router is) that answers `"pong"` at
 * once and does nothing else, no Shem code at all. Its latency during a deploy is what Golem's agent creation costs
 * then; the check holds the router to it.
 */
import { Effect, Schema } from "effect"
import { defineAgent, Http, method } from "@golemcloud/effect-golem"

export const DeployProbe: any = defineAgent({
  name: "DeployProbe",
  description: "Answers at once: the deploy check's measure of Golem's agent creation",
  mode: "ephemeral",
  id: {},
  http: Http.mount("/deploy-probe"),
  methods: { ping: method({ input: {}, success: Schema.String, http: [Http.post("/ping")] }) }
} as never)
DeployProbe.implement({ init: () => Effect.void, methods: () => ({ ping: () => Effect.succeed("pong") }) } as never)
