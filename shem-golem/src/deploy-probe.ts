/**
 * `scripts/deploy-check.mjs`'s view of Golem's own hold during a deploy: an ephemeral agent served through Golem's
 * HTTP gateway at `/deploy-probe` (a new phantom per request, as Shem's router is) whose method answers `"pong"` at once
 * and runs no Shem code. It is in the main component, so Golem makes it from the same module as a router, whose loading
 * runs Shem's `host(...)`: its creation costs what a router's does, Shem's module included, and it is no measure free
 * of Shem. It shows when Golem holds creations; the check holds each router request to Golem's own server log of its
 * router agent's creation, not to it.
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
