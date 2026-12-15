// Print the application's least-privilege permission cards as golem.yaml
// `agents:` entries (see src/cards.ts). Run with `npm run cards`.
import { cards } from "../src/cards.js"
import { mainActors } from "../src/actors.js"
import { poker } from "../other/src/poker.js"
import { otick } from "../other/src/otick.js"
import { relay } from "../other/src/relay.js"
import { ohang } from "../other/src/ohang.js"

const all = cards([
  { component: "shemgolem:effect-main", actors: mainActors },
  { component: "shemgolem:effect-other", scope: "other", actors: [relay, poker, otick, ohang] }
])
const lines = ["agents:"]
for (const [type, { initialCard }] of Object.entries(all)) {
  lines.push(`  ${type}:`, "    initialCard:", "      lowerBound:", "        positive:")
  for (const g of initialCard.lowerBound.positive) lines.push(`          - "${g}"`)
}
console.log(lines.join("\n"))
