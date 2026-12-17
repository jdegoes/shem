// Print the application's least-privilege permission cards as golem.yaml
// `agents:` entries (see src/cards.ts). Run with `npm run cards`.
import { cards } from "../src/cards.js"
import { mainActors } from "../src/actors.js"
import { poker } from "../other/src/poker.js"
import { otick } from "../other/src/otick.js"
import { relay } from "../other/src/relay.js"
import { ohang } from "../other/src/ohang.js"
import { region } from "../other/src/region.js"

const all = cards([
  // (the main component's environment sets its trace, SHEM_GOLEM_TRACE, golem.yaml: its actors may read it. The other's
  // actors may read theirs, SHEM_GOLEM_TRACE_Other, which its environment does not set: router-stream-late-element-untraced
  // checks that an actor reads its own component's setting, not the one of its caller, a traced router. They may read
  // APP_REGION, which both components set, each to its own name: router-own-environment; the main component's may too,
  // so that its actor `regionask`, calling the other's `region`, has a value of its own that Golem would pass on)
  { component: "shemgolem:effect-main", actors: mainActors, traced: true, env: ["APP_REGION"] },
  { component: "shemgolem:effect-other", scope: "other", actors: [relay, poker, otick, ohang, region], traced: true, env: ["APP_REGION"] }
])
const lines = ["agents:"]
for (const [type, { initialCard }] of Object.entries(all)) {
  lines.push(`  ${type}:`, "    initialCard:", "      lowerBound:", "        positive:")
  for (const g of initialCard.lowerBound.positive) lines.push(`          - "${g}"`)
}
console.log(lines.join("\n"))
