// Compile-time checks for the Golem provider's API, adversarial pass 87 (type-only; never run: `host` defines agent
// types when called). Decision 270: a documented limit (the Golem README); the lines stay as examples.
// (`host`'s checks of its actors read `FunctionsRequired<As>` and `DeclaredRequirements<As>` in its arguments; in a helper
// generic over the whole actor list (`As extends ReadonlyArray<AnyActorImpl>`), TypeScript reads both through their
// constraint, which is `never` (`AnyActorImpl` requests nothing and declares no requirements), so the helper's `host`
// takes no `functions`, or any Layer as `functions`, and no tool check; nothing is checked where the helper is used,
// so actors whose functions nothing implements, or a loop harness whose tool names clash, are hosted.)
import { Layer } from "effect"
import { Harness } from "shem"
import type { AnyActorImpl } from "shem/provider"
import { host, cleanupFromEnv } from "./shem-golem.js"
import { desk, Price } from "./app.js"

const hostAll87 = <const As extends ReadonlyArray<AnyActorImpl>>(actors: As) => host({ cleanup: cleanupFromEnv, actors, scope: "all87" })
const hostWith87 = <const As extends ReadonlyArray<AnyActorImpl>>(actors: As, functions: Layer.Layer<never>) => host({ cleanup: cleanupFromEnv, actors, functions })

export const wholeListHelper87 = () => {
  // (the limit) desk requests price, which the helper's host is given nothing to implement
  const a = hostAll87([desk]).agentName
  // (the limit) desk requests price, which an empty Layer does not implement
  const b = hostWith87([desk], Layer.empty).agentName
  // (the limit) the harness's tools are named twice (refused by host directly)
  const c = hostAll87([Harness.loop({ tools: [Price, Price], workspaceTools: false })]).agentName
  return [a, b, c]
}
