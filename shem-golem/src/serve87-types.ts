// Compile-time checks for the Golem provider's API, adversarial pass 87 (type-only; never run: `serve` defines agent
// types when called). Decision 270: a documented limit (the Golem README); the lines stay as examples.
// (`serve`'s checks of its actors read `FunctionsNeeded<As>` and `DeclaredNeeds<As>` in its arguments; in a helper
// generic over the whole actor list (`As extends ReadonlyArray<AnyActorImpl>`), TypeScript reads both through their
// constraint, which is `never` (`AnyActorImpl` requests nothing and declares no needs), so the helper's `serve`
// takes no `functions`, or any Layer as `functions`, and no tool check; nothing is checked where the helper is used,
// so actors whose functions nothing implements, or a native harness whose tool names clash, are served.)
import { Layer } from "effect"
import { Harness } from "shem"
import type { AnyActorImpl } from "shem/provider"
import { serve } from "./shem-golem.js"
import { desk, Price } from "./app.js"

const serveAll87 = <const As extends ReadonlyArray<AnyActorImpl>>(actors: As) => serve({ actors, scope: "all87" })
const serveWith87 = <const As extends ReadonlyArray<AnyActorImpl>>(actors: As, functions: Layer.Layer<never>) => serve({ actors, functions })

export const wholeListHelper87 = () => {
  // (the limit) desk requests price, which the helper's serve is given nothing to implement
  const a = serveAll87([desk]).agentName
  // (the limit) desk requests price, which an empty Layer does not implement
  const b = serveWith87([desk], Layer.empty).agentName
  // (the limit) the harness's tools are named twice (refused by serve directly)
  const c = serveAll87([Harness.native({ tools: [Price, Price], workspaceTools: false })]).agentName
  return [a, b, c]
}
