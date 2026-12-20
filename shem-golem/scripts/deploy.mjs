// `npm run deploy -- -L`: shem-golem's deploy library (deploy.mjs, `shem-golem/deploy`, which says what a deploy does)
// run with this script's arguments, every one going to `golem deploy` but `--skip-agent-updates` (this script's own:
// step 5 skipped; `SHEM_GOLEM_SKIP_AGENT_UPDATES=1`, or `SHEM_GOLEM_KEEP_AGENTS=1`, too). Its lines go to stdout and
// stderr as they come, `golem deploy`'s own as they are; SIGINT, SIGTERM and SIGHUP stop it as the library says; it
// exits with the deploy's code (0 deployed, 1 failed, 3 the application did not start, 130 stopped).
import { deploy } from "../deploy.mjs"

const stop = new AbortController()
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop.abort(signal))
const skipAgentUpdates = process.argv.includes("--skip-agent-updates") || process.env.SHEM_GOLEM_SKIP_AGENT_UPDATES === "1" || process.env.SHEM_GOLEM_KEEP_AGENTS === "1"
const { code } = await deploy({ args: process.argv.slice(2).filter((a) => a !== "--skip-agent-updates"), skipAgentUpdates, signal: stop.signal })
process.exit(code)
