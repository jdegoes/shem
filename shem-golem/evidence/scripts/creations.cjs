// Extracts each agent creation Golem logged (`Call to executor succeeded, duration_ms: N, ... op: "create_worker"`,
// the agent named in the span lines under it) from a server log, as tab-separated lines: its end (the log line's time),
// its duration in ms, and the agent's name. evidence/creations-main-2026-12-12.tsv.gz is this, for the router agents
// (`ShemHttp(...)`) in the main server's log of 2026-12-12 (the log itself, 670 MB, is not kept).
//   node evidence/scripts/creations.cjs <server log> [agent-name prefix] | gzip > out.tsv.gz
const fs = require("fs"), readline = require("readline")
const [log, prefix = ""] = process.argv.slice(2)
let open // the creation whose span lines are being read: { t, ms, agent }
const close = () => {
  if (open !== undefined && open.agent !== undefined && open.agent.startsWith(prefix)) process.stdout.write(`${open.t}\t${open.ms}\t${open.agent}\n`)
  open = undefined
}
readline.createInterface({ input: fs.createReadStream(log), crlfDelay: Infinity })
  .on("line", (raw) => {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, "")
    if (line.trim() === "" || /^\s*\d{4}-\d\d-\d\dT/.test(line)) close()
    const m = /^\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z)\s.*Call to executor succeeded, duration_ms: (\d+),.*op: "create_worker"/.exec(line)
    if (m) { open = { t: m[1], ms: m[2] }; return }
    if (open !== undefined) open.agent ??= /name: "((?:[^"\\]|\\.)*)" \}\)/.exec(line)?.[1]
  })
  .on("close", close)
