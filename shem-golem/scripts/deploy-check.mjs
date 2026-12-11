// deploy-loads: a deploy through scripts/deploy.mjs (`npm run deploy`) returns with each component's new revision
// loaded, so the first requests after it, to an actor of each component through the router, answer within Golem's
// 60 s (here, given 60 s). Both components get a new revision without a new build: a probe variable in golem.yaml's
// component env, put back after the deploy. PLAIN=1 deploys with `golem deploy` alone, to show the first requests
// waiting for the load instead.
import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"

const base = "http://localhost:9006/shem"
const yaml = readFileSync("golem.yaml", "utf8")
const probe = Date.now()
const patched = yaml.replace(/(\n {6}SHEM_GOLEM_API_TOKEN: [^\n]+)/g, `$1\n      SHEM_GOLEM_DEPLOY_PROBE: "${probe}"`)
if (patched.split("SHEM_GOLEM_DEPLOY_PROBE").length !== 3) { console.log("not ok - deploy-loads: golem.yaml has no env of both components to put the probe in"); process.exit(1) }
let deployed
writeFileSync("golem.yaml", patched)
try {
  deployed = process.env.PLAIN
    ? spawnSync("golem", ["deploy", "-Y", "-L"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
    : spawnSync("node", ["scripts/deploy.mjs", "-L"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
}
finally { writeFileSync("golem.yaml", yaml) }
const said = (deployed.stdout ?? "").split("\n").filter((l) => l.startsWith("shem-golem deploy:")).map((l) => l.slice(19)).join("; ")
if (deployed.status !== 0) { console.log(`not ok - deploy-loads: the deploy failed: ${said} ${(deployed.stderr ?? "").slice(-500)}`.replace(/\n/g, " ")); process.exit(1) }
const t = Date.now()
const timed = (p) => p.then(async (x) => ({ status: x.status, text: await x.text(), ms: Date.now() - t }), (e) => ({ status: 0, text: String(e), ms: Date.now() - t }))
const [main, other] = await Promise.all([
  timed(fetch(`${base}/alarmrun/${encodeURIComponent(`arg:{"run":${probe}}`)}/ring`, { method: "POST", body: JSON.stringify({ millis: 100 }), signal: AbortSignal.timeout(60_000) })),
  timed(fetch(`${base}/otick/${encodeURIComponent(`arg:{"run":"d${probe}"}`)}/count`, { method: "POST", body: JSON.stringify({ to: 1 }), signal: AbortSignal.timeout(60_000) }))
])
const okMain = main.status === 200 && main.text === '"rang"'
const okOther = other.status === 200 && other.text.includes('"result"')
const line = `the deploy (${said}), then main ${main.status} in ${main.ms} ms, other ${other.status} in ${other.ms} ms`
if (okMain && okOther) console.log(`ok - deploy-loads: ${line}`)
else { console.log(`not ok - deploy-loads: ${line}: ${main.text.slice(0, 200)} ${other.text.slice(0, 200)}`.replace(/\n/g, " ")); process.exit(1) }
