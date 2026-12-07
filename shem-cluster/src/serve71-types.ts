// Compile-time checks for the Effect Cluster provider's `serve`, adversarial
// pass 71 (type-only; never run). Each line marked "rejects a correct
// program" must compile once the hole is closed (decision 254).
import { Layer } from "effect"
import { ClaudeAgent } from "shem"
import { serve } from "./shem-cluster.js"

const at = { sqlite: "cluster.db", runner: { port: 34431 } } as const
declare const query: ClaudeAgent.QueryFunction

export const typeOnly71 = () => {
  // rejects a correct program: the guide says to keep SDK sessions with `storeSessions` on a durable provider, and
  // serve's Layer gives its functions the runner's `Store` (`Layer.provide(functions)` under `provideMerge(runner)`),
  // yet `ServeOptions<As>` (no host services) requires `functions` to need nothing
  const agents = serve({ actors: [ClaudeAgent.harness()],
    functions: ClaudeAgent.run.pipe(Layer.provide(Layer.merge(ClaudeAgent.layer(query), ClaudeAgent.storeSessions))), ...at })
  return [agents]
}
