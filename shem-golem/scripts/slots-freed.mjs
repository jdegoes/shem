// A call's inbox freed (test.sh's helpers checks, decision 591): each call handle named holds no slot of any of its
// component's pool inboxes (`ShemInbox("pool-3-<i>")`: each one's `held` for it null) within the bound, its reader and
// writer having released it (Invariant Q); and no pool inbox is Failed or gone, as they are never deleted. Prints
// `freed <handle>` for each freed, `held <handle> in <agent>` for each still held past the bound, and
// `failed <agent>: <why>` for a pool inbox that could not be read; exits 1 unless every one is freed.
//   node scripts/slots-freed.mjs <bound seconds> <handle> ...
import { heldIn } from "./pool-slots.mjs"

const [boundText, ...handles] = process.argv.slice(2)
const bound = Number(boundText) * 1000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let bad = false
const until = Date.now() + bound
for (const h of handles) {
  for (;;) {
    let holder
    try { holder = await heldIn(h) } catch (e) { console.log(`failed ${String(e?.message ?? e)}`); bad = true; break }
    if (holder === undefined) { console.log(`freed ${h}`); break }
    if (Date.now() > until) { console.log(`held ${h} in ${holder} after ${bound} ms`); bad = true; break }
    await sleep(1000)
  }
}
process.exit(bad ? 1 : 0)
