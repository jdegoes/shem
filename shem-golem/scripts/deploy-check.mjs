// A deploy through scripts/deploy.mjs (`npm run deploy`), with both components given a new revision without a new
// build (a probe variable in golem.yaml's component env, put back after the deploy):
//   deploy-holds-nothing: a steady stream of requests through the router while it runs (one every 200 ms), to one of
//     eight actors of one component or the other, made before the deploy and moved to the new revision after it, each
//     answers within 15 s: none waits for the new code's load. (Not a new actor each: a thousand new agents in a few
//     minutes fill the executor's memory, and new agents then wait for it whatever the deploy does.)
//   deploy-loads: it returns with each component's new revision loaded, so the first requests after it, to an actor of
//     each component, answer within Golem's 60 s (here, given 60 s).
// DEPLOY=<script> deploys with another script instead (for example an earlier scripts/deploy.mjs), and PLAIN=1 with
// `golem deploy` alone, to show requests waiting for the load.
import { spawn } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"

const base = "http://localhost:9006/shem"
// (15 s: while golem deploy uploads, the server compiles the new code, and requests to the earlier code slowed to
// 6.3 s; a request held for the load waits 30 s to minutes, 38 to 40 s with traffic switched before it)
const BOUND = 15000, EVERY = 200
const yaml = readFileSync("golem.yaml", "utf8")
const probe = Date.now()
const patched = yaml.replace(/(\n {6}SHEM_GOLEM_API_TOKEN: [^\n]+)/g, `$1\n      SHEM_GOLEM_DEPLOY_PROBE: "${probe}"`)
if (patched.split("SHEM_GOLEM_DEPLOY_PROBE").length !== 3) { console.log("not ok - deploy-loads: golem.yaml has no env of both components to put the probe in"); process.exit(1) }

const POOL = 8
const request = (i, t = Date.now(), fresh = false) => {
  const k = fresh ? 900 + i : Math.floor(i / 2) % POOL
  const r = i % 2 === 0
    ? fetch(`${base}/alarmrun/${encodeURIComponent(`arg:{"run":${probe * 1000 + k}}`)}/ring`, { method: "POST", body: JSON.stringify({ millis: 100 }), signal: AbortSignal.timeout(60_000) })
    : fetch(`${base}/otick/${encodeURIComponent(`arg:{"run":"d${probe}-${k}"}`)}/count`, { method: "POST", body: JSON.stringify({ to: 1 }), signal: AbortSignal.timeout(60_000) })
  return r.then(async (x) => ({ i, at: t, status: x.status, text: await x.text(), ms: Date.now() - t }))
    .catch((e) => ({ i, at: t, status: 0, text: String(e), ms: Date.now() - t }))
}
const answered = (x) => x.status === 200 && (x.i % 2 === 0 ? x.text === '"rang"' : x.text.includes('"result"'))

// (the stream, from before the deploy to its end)
const stream = []
let streaming = true
const streamed = (async () => {
  for (let i = 0; streaming; i++) { stream.push(request(i)); await new Promise((r) => setTimeout(r, EVERY)) }
})()
// (the pool made before the deploy: the first 2 * POOL requests)
await new Promise((r) => setTimeout(r, (2 * POOL + 2) * EVERY))

let out = "", err = "", code
writeFileSync("golem.yaml", patched)
const deployStarted = Date.now()
try {
  const child = process.env.PLAIN
    ? spawn("golem", ["deploy", "-Y", "-L"])
    : spawn("node", [process.env.DEPLOY ?? "scripts/deploy.mjs", "-L"])
  child.stdout.on("data", (d) => { out += d })
  child.stderr.on("data", (d) => { err += d })
  code = await new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)))
}
finally { writeFileSync("golem.yaml", yaml) }
const deployEnded = Date.now()
streaming = false
await streamed
const results = await Promise.all(stream)

const said = out.split("\n").filter((l) => l.startsWith("shem-golem deploy:")).map((l) => l.slice(19)).join("; ")
if (code !== 0) { console.log(`not ok - deploy-loads: the deploy failed: ${said} ${err.slice(-500)}`.replace(/\n/g, " ")); process.exit(1) }

const during = results.filter((x) => x.at >= deployStarted && x.at <= deployEnded)
const slow = results.filter((x) => !answered(x) || x.ms > BOUND)
const longest = results.reduce((m, x) => Math.max(m, x.ms), 0)
const slowest = [...results].sort((a, b) => b.ms - a.ms).slice(0, 3).map((x) => `${x.ms} ms at +${x.at - deployStarted} ms`).join(", ")
const streamLine = `${results.length} requests (${during.length} during the ${deployEnded - deployStarted} ms deploy), the longest ${slowest}`
let failed = false
if (slow.length === 0 && during.length > 0) console.log(`ok - deploy-holds-nothing: ${streamLine}`)
else {
  failed = true
  const shown = slow.slice(0, 6).map((x) => `#${x.i} at +${x.at - deployStarted} ms: ${x.status} in ${x.ms} ms`).join(", ")
  console.log(`not ok - deploy-holds-nothing: ${streamLine}; ${slow.length} over ${BOUND} ms or not answered: ${shown}`)
}

const t = Date.now()
const [main, other] = await Promise.all([request(0, t, true), request(1, t, true)])
const line = `the deploy (${said}), then main ${main.status} in ${main.ms} ms, other ${other.status} in ${other.ms} ms`
if (answered(main) && answered(other)) console.log(`ok - deploy-loads: ${line}`)
else { failed = true; console.log(`not ok - deploy-loads: ${line}: ${main.text.slice(0, 200)} ${other.text.slice(0, 200)}`.replace(/\n/g, " ")) }
process.exit(failed ? 1 : 0)
