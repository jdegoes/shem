/**
 * `scripts/deploy-check.mjs`'s measure of the lag a request suffers beside the requests it checks: a durable agent
 * served through Golem's HTTP gateway at `/deploy-twin/{n}`, made before the deploy, whose method answers `"pong"` at
 * once and runs no Shem code. A request to it goes through the same gateway at the same moment as the router request
 * or probe it is sent beside, under the same load, but creates no agent: Golem holds agent creation while it loads a
 * revision, and does not hold an invocation of an agent that exists (deploy-check's `deploy-existing-unheld`). So it
 * measures the machine's and the gateway's lag, not a hold for a load, which a router request (each creates its own
 * router agent) or `DeployProbe` (ephemeral) would suffer too and so excuse.
 */
import { Effect, Schema } from "effect"
import { defineAgent, Http, method } from "@golemcloud/effect-golem"

export const DeployTwin: any = defineAgent({
  name: "DeployTwin",
  description: "Answers at once: the deploy check's measure of the lag beside its requests, creating nothing",
  id: { n: Schema.String },
  http: Http.mount("/deploy-twin/{n}"),
  methods: { ping: method({ input: {}, success: Schema.String, http: [Http.post("/ping")] }) }
} as never)
DeployTwin.implement({ init: () => Effect.void, methods: () => ({ ping: () => Effect.succeed("pong") }) } as never)
