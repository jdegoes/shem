// A router call's state in its pool inbox (INBOX_POOL in src/shem-golem.ts) is dropped once the call is over: for each
// handle given, its slot's `calls` must no longer list it within `bound` seconds (looked at every 2 s). Prints "gone"
// for each, or "left <handle> in <slot>".
//   node scripts/pool-calls.mjs <bound seconds> <handle>...
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"

const [bound, ...handles] = process.argv.slice(2)
const slot = (h) => `pool-1-${parseInt(createHash("sha256").update(h).digest("hex").slice(0, 8), 16) % 16}`
const calls = (s) => {
  const out = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", `ShemInbox("${s}")`, "calls"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const line = out.split("\n").filter((l) => l.includes('"agent.invoke"')).pop()
  return JSON.parse(JSON.parse(line).result)
}
const until = Date.now() + Number(bound) * 1000
let failed = false
for (const h of handles) {
  for (;;) {
    let held
    try { held = calls(slot(h)) } catch (e) { held = [h]; if (Date.now() > until) { console.log(`left ${h}: ${slot(h)} could not be asked (${String(e).slice(0, 200)})`); failed = true; break } }
    if (!held.includes(h)) { console.log(`gone ${h}`); break }
    if (Date.now() > until) { console.log(`left ${h} in ${slot(h)}`); failed = true; break }
    await new Promise((r) => setTimeout(r, 2000))
  }
}
process.exit(failed ? 1 : 0)
