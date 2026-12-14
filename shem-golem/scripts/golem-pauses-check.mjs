// shem-part-proof (test.sh): deploy-check.mjs's proof of Golem's pauses (scripts/golem-pauses.mjs), on Golem's records
// kept in evidence/:
//   - proven: a request through pool-2-9 on the second server, polled while Golem held that inbox 16.1 s after an
//     invocation (evidence/snapshot-g2/oplog-pool-2-9.txt; its poll queued at 14:16:35.941, the inbox's next invocation
//     begun at 14:16:52.027): taken as a request received at 14:16:35.9 and answered at 14:16:52.9, Shem's part
//     17,000 ms, its proof must leave at most 5,000 ms;
//   - the same request without that oplog: nothing proven, so it fails;
//   - the seven requests of run 1797066607729 behind a 14,241 ms gap between two host calls of their actor's invocation
//     (evidence/runs/): Golem's records do not attribute that gap, so each must be left over 5,000 ms (the main
//     server's log, at Golem's default level, has none of the records below);
//   - proven from Golem's DEBUG log: a mover's instance re-created for Golem's automatic update, its component
//     compiled for 5,015 ms (evidence/logged/mover-update-2026-12-14.log.gz, the records naming it, from npm test's
//     server), taken as a request answered by an invocation under way across it (00:55:43.40 to 00:55:48.50, so its
//     oplog shows nothing queued); not proven without the log, nor if the agent had no work then.
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { forEachRecordOf, pauseReader } from "./golem-log.mjs"
import { golemShare, loggedPauses } from "./golem-pauses.mjs"

const SHEM = 5000
const fail = []
const inbox = readFileSync("evidence/snapshot-g2/oplog-pool-2-9.txt", "utf8").trim().split("\n")
  .map((l) => { const [, t, type] = l.split(" "); return { t: `2026-12-12T${t}Z`, type } })
const from = Date.parse("2026-12-12T14:16:35.900Z"), to = Date.parse("2026-12-12T14:16:52.900Z")
const withIt = golemShare([inbox], from, to), without = golemShare([], from, to)
const leftWith = to - from - withIt.ms, leftWithout = to - from - without.ms
if (leftWith > SHEM) fail.push(`the held inbox: ${withIt.ms} ms proven, ${leftWith} ms left`)
if (leftWithout <= SHEM) fail.push(`without its oplog: ${without.ms} ms proven, ${leftWithout} ms left`)
const read = (f) => JSON.parse(gunzipSync(readFileSync(f)).toString("utf8"))
const run = read("evidence/runs/deploy-check-1797066607729.json.gz"), oplogs = read("evidence/runs/deploy-check-1797066607729-oplogs.json.gz").actors
const agent = `ShemOtick(${JSON.stringify('arg:{"run":"d1797066607729-3"}')})`
const gapped = run.results.filter((x) => x.kind === "router" && x.trace !== undefined && x.i % 2 === 1 && Math.floor(x.i / 2) % 8 === 3 && x.at + x.ms - x.t0 > SHEM)
for (const x of gapped) {
  const left = x.at + x.ms - x.t0 - golemShare([oplogs[agent]], x.t0, x.at + x.ms).ms
  if (left <= SHEM) fail.push(`router #${x.i} of 1797066607729 taken for proven (${left} ms left)`)
}
if (gapped.length !== 7) fail.push(`${gapped.length} requests behind the 14,241 ms gap, not 7`)
const pauses = pauseReader()
forEachRecordOf(gunzipSync(readFileSync("evidence/logged/mover-update-2026-12-14.log.gz")).toString("utf8"), pauses.see)
const mover = pauses.intervals.get('ShemMover("shem-golem-deploy-1797209743342")') ?? []
const [mFrom, mTo] = [Date.parse("2026-12-14T00:55:43.400Z"), Date.parse("2026-12-14T00:55:48.500Z")]
const underWay = [{ t: "2026-12-14T00:55:43.400Z", type: "AgentInvocationStarted" }, { t: "2026-12-14T00:55:48.500Z", type: "AgentInvocationFinished" }]
const idle = [{ t: "2026-12-14T00:55:43.000Z", type: "AgentInvocationStarted" }, { t: "2026-12-14T00:55:43.100Z", type: "AgentInvocationFinished" }]
const moverLogged = golemShare([underWay], mFrom, mTo, [loggedPauses(mover, underWay)])
const moverBare = golemShare([underWay], mFrom, mTo), moverIdle = golemShare([idle], mFrom, mTo, [loggedPauses(mover, idle)])
if (moverLogged.ms < 5000) fail.push(`the mover's update: ${moverLogged.ms} ms proven from Golem's log, not its 5,015 ms (${JSON.stringify(mover)})`)
if (moverBare.ms > 0) fail.push(`the mover's update without the log: ${moverBare.ms} ms proven`)
if (moverIdle.ms > 0) fail.push(`the mover's update with no work under way: ${moverIdle.ms} ms proven`)
if (fail.length > 0) { console.log(`not ok - shem-part-proof: ${fail.join("; ")}`); process.exit(1) }
console.log(`ok - shem-part-proof: a request held 16.1 s by its pool inbox proven Golem's from the inbox's oplog (${withIt.ms} ms, ${leftWith} ms left), not without it (${leftWithout} ms left); the 7 requests behind a gap between two host calls not proven; a mover's instance re-created for an update proven Golem's from Golem's DEBUG log (${moverLogged.ms} ms), not without it or with no work under way`)
