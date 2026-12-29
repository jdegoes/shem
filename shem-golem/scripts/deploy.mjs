// `npm run deploy -- -L`: shem-golem's deploy library (deploy.mjs, `shem-golem/deploy`, which says what a deploy does)
// run with this script's arguments, every one going to `golem deploy` but `--skip-agent-updates` (this script's own:
// step 5 skipped; `SHEM_GOLEM_SKIP_AGENT_UPDATES=1`, or `SHEM_GOLEM_KEEP_AGENTS=1`, too). Its lines go to stdout and
// stderr as they come, `golem deploy`'s own as they are; SIGINT, SIGTERM and SIGHUP stop it as the library says; it
// exits with the deploy's code (0 deployed, 1 failed, 3 the application did not start, 130 stopped).
// In a test run (scripts/golem-server.mjs's SHEM_GOLEM_SCRATCH_APP) it deploys this package from a fresh copy outside
// code/, so Golem's check writes its managed files there, never here (ticket 318, scripts/scratch-app.mjs); a copy
// whose package.json or package-lock.json the deploy's build rewrote (ticket 108's SDK move) fails the deploy, exit 1.
import { deploy } from "../deploy.mjs"
import { deployPlace, driftIn } from "./scratch-app.mjs"

const stop = new AbortController()
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop.abort(signal))
const skipAgentUpdates = process.argv.includes("--skip-agent-updates") || process.env.SHEM_GOLEM_SKIP_AGENT_UPDATES === "1" || process.env.SHEM_GOLEM_KEEP_AGENTS === "1"
const cwd = deployPlace(process.cwd())
if (cwd !== process.cwd()) console.log(`# deploy: from a scratch copy, ${cwd} (ticket 318)`)
const { code } = await deploy({ args: process.argv.slice(2).filter((a) => a !== "--skip-agent-updates"), skipAgentUpdates, signal: stop.signal, cwd })
const drift = cwd === process.cwd() ? [] : driftIn(cwd)
if (drift.length > 0) console.log(`not ok - deps-gate after deploy: the scratch copy's ${drift.join(" and ")} differ from this package's (a build that rewrote them? golem 1.6.5's check moved the SDK, ticket 108)`)
process.exit(drift.length > 0 && code === 0 ? 1 : code)
