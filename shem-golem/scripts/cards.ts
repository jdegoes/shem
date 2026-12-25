// Print the application's least-privilege permission cards as golem.yaml
// `agents:` entries (see src/cards.ts). Run with `npm run cards`.
import { capabilities, cards } from "../src/cards.js"
import { mainActors } from "../src/actors.js"
import { poker } from "../other/src/poker.js"
import { otick } from "../other/src/otick.js"
import { relay } from "../other/src/relay.js"
import { ohang } from "../other/src/ohang.js"
import { region } from "../other/src/region.js"
import { oSameKey } from "../src/same-key-app.js"

const app = [
  // (the main component's environment sets its trace, SHEM_GOLEM_TRACE, golem.yaml: its actors may read it. The other's
  // actors may read theirs, SHEM_GOLEM_TRACE_OTHER, which its environment does not set: router-stream-late-element-untraced
  // checks that an actor reads its own component's setting, not the one of its caller, a traced router. They may read
  // APP_REGION, which both components set, each to its own name: router-own-environment; the main component's may too,
  // so that its actor `regionask`, calling the other's `region`, has a value of its own that Golem would pass on)
  { component: "shemgolem:effect-main", actors: mainActors, traced: true, env: ["APP_REGION"] },
  { component: "shemgolem:effect-other", scope: "other", actors: [relay, poker, otick, ohang, region, oSameKey], traced: true, env: ["APP_REGION"] }
]
// (`--capabilities`: each actor agent type's capabilities instead, as JSON, for scripts/cards-calls-check.mjs)
if (process.argv.includes("--capabilities")) { console.log(JSON.stringify(capabilities(app))); process.exit(0) }
// (`--actor-names`: each component's actor names, as JSON, for scripts/actor-tag-check.mjs, decision 672)
if (process.argv.includes("--actor-names")) { console.log(JSON.stringify(Object.fromEntries(app.map((c) => [c.component, c.actors.map((a) => a.definition.name)])))); process.exit(0) }
const all = cards(app)
const lines = ["agents:"]
for (const [type, { initialCard }] of Object.entries(all)) {
  lines.push(`  ${type}:`, "    initialCard:", "      lowerBound:", "        positive:")
  for (const g of initialCard.lowerBound.positive) lines.push(`          - "${g}"`)
}
console.log(lines.join("\n"))
