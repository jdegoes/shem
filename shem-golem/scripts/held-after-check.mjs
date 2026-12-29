// deploy-nothing-held-after's judgment (scripts/held-after.mjs) on a recorded run (setup part, offline; ticket 318):
// s303d's deploy check (scripts/held-after-s303d.json, its router, twin and probe records and the deploy's reported
// loads), whose 40 requests after the deploy the old bound, the most of 21 unheld samples, failed 10 of though none was
// held (547 ms at most; the loads 3330 ms and 4501 ms). Cases, each judged by the deploy check's own function:
// - control: the recorded run passes, its bound between the unheld requests' spread and the deploy's least load;
// - mutant held-one: one router request after the deploy held for the deploy's least load (its time that much longer,
//   its twin as it was) is caught in the check's own words ("held: over");
// - mutant hold-unreported: a deploy that reports no load leaves nothing to tell a held request by (the case not made);
// - mutant loads-indistinct: a load no longer than the unheld requests' spread, likewise.
//   node scripts/held-after-check.mjs
import { readFileSync } from "node:fs"
import { heldAfter, holdOf } from "./held-after.mjs"

const run = JSON.parse(readFileSync(new URL("./held-after-s303d.json", import.meta.url), "utf8"))
const judge = (r) => heldAfter({ ...r, tail: 4000 })
let failed = false
const say = (ok, line) => { if (!ok) failed = true; console.log(`${ok ? "ok" : "not ok"} - held-after ${line}`) }

const control = judge(run)
say(control.wrong.length === 0, `control: s303d's run passes: ${control.wrong.length === 0 ? control.summary.slice(0, 260) : control.wrong[0]}`)

const hold = holdOf(run.out)
const target = run.results.filter((x) => x.kind === "router" && x.at > run.deployEnded && x.ok)[0]
const held = judge({ ...run, results: run.results.map((x) => x === target ? { ...x, ms: x.ms + hold } : x) })
const caught = held.wrong.find((w) => w.startsWith(`router #${target.i} `) && w.includes("held: over"))
say(caught !== undefined && held.wrong.length === 1, `mutant held-one: router #${target.i}, held ${hold} ms more, ${caught === undefined ? `not caught (${held.wrong[0] ?? "no finding"})` : `caught: ${caught.slice(0, 220)}`}${held.wrong.length > 1 ? `, and ${held.wrong.length - 1} others wrongly` : ""}`)

const unreported = judge({ ...run, out: "" })
say(unreported.wrong.some((w) => /reported no revision's load/.test(w)), `mutant hold-unreported: ${unreported.wrong[0] ?? "not caught"}`)

const indistinct = judge({ ...run, out: "revision 1 loaded in 400 ms, before its deployment" })
say(indistinct.wrong.some((w) => /cannot be told apart/.test(w)), `mutant loads-indistinct: ${indistinct.wrong[0] ?? "not caught"}`)
process.exit(failed ? 1 : 0)
