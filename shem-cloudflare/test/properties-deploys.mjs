// Property suite: deploys with work in flight on Cloudflare (ticket 13, decision 409), the Cloudflare half of
// code/shem/test/properties/deploys.ts: every case of one or two deploys after v1 (7 x 8: each of the seven versions
// of test/deploys-app.ts, then none or each again), each deploy a runtime of that version's Worker started over the
// case's persisted storage after the last one was disposed of (deploys-kit.mjs). The model and the case are Shem's own
// (`shem/test-properties/deploys`): which state shapes each version reads, so whether each deploy hosts the actor, the
// state it ends with, and what each receipt of an invocation open across the deploys hears.
// Environment: `SHEM_PROPERTY_SEED`.
import { Effect } from "effect"
import { Actor, Invocation } from "shem"
import { deploysCase, VERSIONS } from "shem/test-properties/deploys"
import { combinations, Coverage, dimension } from "shem/test-properties/shapes"
import { app, deployed, freshStore } from "./deploys-kit.mjs"

let failures = 0
const kit = { Actor, Invocation, Counter: app.Counter, CounterLess: app.CounterLess, describe: app.describe }
const started = Date.now()
const dims = [dimension("first deploy", VERSIONS), dimension("second deploy", ["none", ...VERSIONS])]
const cov = new Coverage("cloudflare deploys", dims, () => { failures++ })
const rows = combinations(dims)
const bad = []
for (const row of rows) {
  cov.saw(row)
  const deploys = row["second deploy"] === "none" ? [row["first deploy"]] : [row["first deploy"], row["second deploy"]]
  const store = freshStore()
  const why = await Effect.runPromise(deploysCase(kit, deploys, (v, program) => deployed(v, store, program)).pipe(
    Effect.catchCause((cause) => Effect.succeed(`the case failed: ${String(cause).split("\n").slice(0, 3).join(" ")}`))))
  if (why !== undefined) bad.push(`${["v1", ...deploys].join(" -> ")}\n    why: ${why}`)
}
const name = "cloudflare deploys: after each deploy the actor runs the newest code that reads its state, or is not hosted (Unavailable) with its snapshot left as it was; open invocations and streams go on, or end once, as the model says"
if (bad.length === 0) console.log(`ok - ${name} (every declared shape: ${rows.length} cases)`)
else { failures++; console.log(`not ok - ${name}\n  ${bad.length} of ${rows.length} cases fail; the first ${Math.min(3, bad.length)}:\n  ${bad.slice(0, 3).join("\n  ")}`) }
cov.report()
console.log(`# ${rows.length} cases; ran in ${Date.now() - started} ms`)
process.exit(failures > 0 ? 1 : 0)
