// A deploy through scripts/deploy.mjs (`npm run deploy`), with both components given a new revision without a new
// build (a probe variable in golem.yaml's component env, put back after the deploy):
//   deploy-answers-by-its-end: a steady stream of requests through the router while it runs (one every 200 ms), to
//     one of eight actors of one component or the other, made before the deploy and moved to the new revision after
//     it, each answered, and none later than 5 s after the deploy returns: none waits for a load after it. (Not a new
//     actor each: a thousand new agents in a few minutes fill the executor's memory, and new agents then wait for it
//     whatever the deploy does.)
//   deploy-loads: it returns with each component's new revision loaded, so the first requests after it, to an actor of
//     each component, answer within Golem's 60 s (here, given 60 s).
//   deploy-fails-forward, deploy-rest-bounded, deploy-signal-forward: a deploy (another probe value) that fails after
//     switching back (Golem's REST API, behind a proxy, refusing the deployment's agent types, or never answering
//     them), or that is sent SIGTERM while a component's new revision loads, still switches traffic forward to the new
//     deployment before it exits, within its bounds, and leaves no throwaway mover behind.
// DEPLOY=<script> deploys with another script instead (for example an earlier scripts/deploy.mjs), and PLAIN=1 with
// `golem deploy` alone, to show requests waiting for the load.
import { execFileSync, spawn } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"

const base = "http://localhost:9006/shem"
// (5 s after the deploy returns: Golem itself holds requests during the deploy, on a server that has run for hours
// (its executor's cache of 32 compiled revisions full): while it compiles the upload or loads a new revision, agent
// creation can stall, and every request creates one (its router is ephemeral), so it waits until that compile or load
// ends, up to 31 s measured. Each ends before the deploy returns; in fifteen deploys measured so, the last request was
// answered 1.2 s to 4.3 s after it: a request sent as it returns takes the server's usual time, up to 2.7 s there, and
// its actor's move. A request that waits for a load after the switch forward (as with `golem deploy` alone) waits 30 s
// to minutes. See README, Deploy)
const AFTER = 5000, EVERY = 200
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
const late = results.filter((x) => !answered(x) || x.at + x.ms > deployEnded + AFTER)
const slowest = [...results].sort((a, b) => b.ms - a.ms).slice(0, 3).map((x) => `${x.ms} ms at +${x.at - deployStarted} ms`).join(", ")
const lastAnswer = results.reduce((m, x) => Math.max(m, x.at + x.ms), 0) - deployEnded
const streamLine = `${results.length} requests (${during.length} during the ${deployEnded - deployStarted} ms deploy), the longest ${slowest}, the last answered ${lastAnswer} ms after it returned`
let failed = false
if (late.length === 0 && during.length > 0) console.log(`ok - deploy-answers-by-its-end: ${streamLine}`)
else {
  failed = true
  const shown = late.slice(0, 6).map((x) => `#${x.i} at +${x.at - deployStarted} ms: ${x.status} in ${x.ms} ms`).join(", ")
  console.log(`not ok - deploy-answers-by-its-end: ${streamLine}; ${late.length} not answered, or answered over ${AFTER} ms after it returned: ${shown}`)
}

const t = Date.now()
const [main, other] = await Promise.all([request(0, t, true), request(1, t, true)])
const line = `the deploy (${said}), then main ${main.status} in ${main.ms} ms, other ${other.status} in ${other.ms} ms`
if (answered(main) && answered(other)) console.log(`ok - deploy-loads: ${line}`)
else { failed = true; console.log(`not ok - deploy-loads: ${line}: ${main.text.slice(0, 200)} ${other.text.slice(0, 200)}`.replace(/\n/g, " ")) }

// ---- a deploy that fails, or is stopped, after switching back: it switches forward first
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const getJson = async (path) => (await fetch(`${api}/v1/${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })).json()
const comp = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const { environmentId: env, componentId: mainId } = JSON.parse(comp.slice(comp.indexOf("{")))
const comp2 = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-other", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const otherId = JSON.parse(comp2.slice(comp2.indexOf("{"))).componentId
const currentDeployment = async () => (await getJson(`envs/${env}`))?.currentDeployment?.deploymentRevision
/** Golem's REST API behind a proxy, which answers a request whose path matches `refuse` as `how` says: "500", or
 *  "never" (no answer at all). */
const proxy = async (refuse, how) => {
  const held = []
  const server = createServer(async (req, res) => {
    if (refuse.test(req.url)) { if (how === "never") { held.push(res); return } res.writeHead(500); res.end("refused by the test's proxy"); return }
    const chunks = []
    for await (const c of req) chunks.push(c)
    try {
      const r = await fetch(`${api}${req.url}`, { method: req.method, headers: { authorization: req.headers.authorization ?? "", "content-type": req.headers["content-type"] ?? "application/json" }, body: chunks.length > 0 ? Buffer.concat(chunks) : undefined })
      res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" })
      res.end(Buffer.from(await r.arrayBuffer()))
    } catch (e) { res.writeHead(502); res.end(String(e)) }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { for (const r of held) r.destroy(); server.closeAllConnections(); server.close() } }
}
/** A deploy with its own probe value through scripts/deploy.mjs (`env` added to its environment; `onLine(line, child)`
 *  for each line it prints), given `limit` ms: its exit code, output and time. */
const deployOnce = async (env, onLine = () => {}, limit = 300_000) => {
  const p = Date.now()
  writeFileSync("golem.yaml", yaml.replace(/(\n {6}SHEM_GOLEM_API_TOKEN: [^\n]+)/g, `$1\n      SHEM_GOLEM_DEPLOY_PROBE: "${p}"`))
  const t = Date.now()
  let text = "", rest = ""
  try {
    const child = spawn("node", ["scripts/deploy.mjs", "-L"], { env: { ...process.env, ...env } })
    child.stderr.on("data", (d) => { text += d })
    child.stdout.on("data", (d) => {
      text += d
      const lines = (rest + d).split("\n")
      rest = lines.pop()
      for (const l of lines) onLine(l, child)
    })
    const killer = setTimeout(() => child.kill("SIGKILL"), limit)
    const code = await new Promise((resolve) => child.on("exit", (c, s) => resolve(c ?? s)))
    clearTimeout(killer)
    return { code, text, ms: Date.now() - t, after: Number(/after deployment (\d+) became current/.exec(text)?.[1]) }
  } finally { writeFileSync("golem.yaml", yaml) }
}
const said2 = (r) => r.text.split("\n").filter((l) => /shem-golem deploy/.test(l)).join("; ").replace(/shem-golem deploy: /g, "").slice(-600)
const checkForward = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const switchedForward = async (r, codes) => {
  if (!Number.isInteger(r.after)) throw new Error(`it never switched back (${r.code}): ${said2(r)}`)
  if (!codes.includes(r.code)) throw new Error(`exited ${r.code}, not ${codes.join(" or ")}: ${said2(r)}`)
  const now = await currentDeployment()
  if (now !== r.after) throw new Error(`deployment ${now} is current, not the new ${r.after}: ${said2(r)}`)
}
await checkForward("deploy-fails-forward", async () => {
  const p = await proxy(/\/agent-types/, "500")
  try { await switchedForward(await deployOnce({ SHEM_GOLEM_API_URL: p.url }), [1]) } finally { p.close() }
})
await checkForward("deploy-rest-bounded", async () => {
  const p = await proxy(/\/agent-types/, "never")
  try {
    const r = await deployOnce({ SHEM_GOLEM_API_URL: p.url }, () => {}, 180_000)
    await switchedForward(r, [1])
    if (!/agent-types|aborted|timeout/i.test(r.text)) throw new Error(`it did not fail on the call that never answered: ${said2(r)}`)
  } finally { p.close() }
})
await checkForward("deploy-signal-forward", async () => {
  let mover
  const r = await deployOnce({}, (line, child) => {
    const m = /: loading revision \d+ with (.+)$/.exec(line)
    if (m && mover === undefined) { mover = m[1]; child.kill("SIGTERM") }
  })
  if (mover === undefined) throw new Error(`no mover loaded a revision: ${said2(r)}`)
  await switchedForward(r, [130])
  const gone = await fetch(`${api}/v1/components/${mover.startsWith("ShemOther") ? otherId : mainId}/workers/${encodeURIComponent(mover)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })
  if (gone.status !== 404) throw new Error(`the throwaway mover ${mover} is left (${gone.status})`)
})
process.exit(failed ? 1 : 0)
