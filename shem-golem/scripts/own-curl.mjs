// A `curl` of test.sh's bounded net of Golem's creation of its request's own agents (ticket 494 part e): where the
// shared part ran `curl -m <s> ... <url>`, it runs `node scripts/own-curl.mjs <s> curl ... <url>`. The curl runs with
// no `-m` of its own; it is stopped once <s> seconds have passed net of the creations of the agents its router URL
// names (scripts/route-own.mjs, scripts/creations.mjs), and then exits 28, as curl does at its own `-m`. Its output,
// stderr and exit code are curl's. The URL is the last argument that starts with http:// or https://. Without
// SHEM_GOLEM_SERVER_LOG the bound is <s> seconds, unchanged. Checked by scripts/own-curl-check.mjs, with its mutants.
//   node scripts/own-curl.mjs <seconds> curl [args...]
import { spawn } from "node:child_process"
import { ownDeadline } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"

const [seconds, ...command] = process.argv.slice(2)
const bound = Number(seconds) * 1000
if (!(bound > 0) || command[0] !== "curl") { console.error("usage: own-curl.mjs <seconds> curl [args...]"); process.exit(2) }
if (command.some((a) => a === "-m" || a === "--max-time")) { console.error("own-curl.mjs: the curl's own -m is this bound; leave it out"); process.exit(2) }
const url = command.filter((a) => /^https?:\/\//.test(a)).at(-1)
if (url === undefined) { console.error("own-curl.mjs: no URL among the curl's arguments"); process.exit(2) }
const child = spawn(command[0], command.slice(1), { stdio: "inherit" })
let cut = false
const cancel = ownDeadline(bound, routeOwn(url), (net) => {
  cut = true
  console.error(`own-curl: no answer within ${bound} ms net of Golem's creation of the request's own agents (${net} ms of it): ${url}`)
  child.kill("SIGKILL")
})
child.on("close", (code, signal) => {
  cancel()
  process.exit(cut ? 28 : code ?? (signal ? 128 : 1))
})
