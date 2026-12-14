// A router never moves an actor ahead of its component's current deployment, and only a router of that deployment
// moves one at all (`current` in src/shem-golem.ts). During `npm run deploy` the environment's current deployment is
// the new one for a few milliseconds and then the earlier one while the new code loads, and a router can run code that
// deployment does not: one made on the new revision just before the switch back, or one of the earlier deployment
// that reads the environment in those milliseconds. Before the fix such a router moved the actor to the new revision,
// whose code was not yet loaded, and the actor and every request to it waited for the load (10 s to 22 s measured on
// the main server: README, Deploy). Each case puts a router in that position on purpose, with the two latest
// deployments (both loaded: test.sh has just deployed them): the request's body is sent slowly, so its router (made
// when the request comes, on the current deployment's revision) is still reading it when the environment is switched
// to the other deployment through Golem's REST API (Golem's rollback), and only then looks at its actor.
//   move-guard-new-router: the newer deployment current when the router is made, the earlier one when it looks; its
//     actor, of this component, on the earlier revision, must not be moved (the case of the main component's actors
//     moved 3.5 s into a deploy);
//   move-guard-old-router-reads-new: the earlier deployment current when the router is made, the newer one when it
//     looks; its actor, of the other component, on the earlier revision, must not be moved (the case of a router that
//     read the other component's deployment in the switch window).
// Each request must still be answered (200, its answer), its actor served where it is. Each case is checked to have
// been made, from the router's trace: the router ran on the revision the case names, received the request before the
// switch, and looked at its actor and read the deployment only after it (its body streamed across the switch). The
// environment is left on the newer deployment.
//   node scripts/move-guard.mjs <run>
// SHEM_GOLEM_HTTP, SHEM_GOLEM_API_URL, SHEM_GOLEM_API_TOKEN and SHEM_GOLEM_DEPLOY_ARGS point it at another server.
import { execFileSync } from "node:child_process"

const run = process.argv[2] ?? String(Date.now())
const http = (process.env.SHEM_GOLEM_HTTP ?? "http://shem.localhost:9006").replace(/\/+$/, "")
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
const auth = { authorization: `Bearer ${token}` }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const rest = async (path, o = {}) => {
  const r = await fetch(`${api}/v1/${path}`, { ...o, headers: { ...auth, ...(o.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(10_000) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`${o.method ?? "GET"} ${path}: ${r.status} ${text.slice(0, 200)}`)
  return JSON.parse(text)
}
const componentOf = (name) => { const out = execFileSync("golem", ["component", "get", ...where, name, "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(out.slice(out.indexOf("{"))) }
const main = componentOf("shemgolem:effect-main"), other = componentOf("shemgolem:effect-other")
const env = main.environmentId
const current = async () => (await rest(`envs/${env}`)).currentDeployment
const revisions = async (d) => Object.fromEntries((await rest(`envs/${env}/deployments/${d}/components`)).values.map((c) => [c.id, c.revision]))
/** The environment switched to deployment `d` (Golem's rollback: it loads nothing for a deployment already loaded). */
const switchTo = async (d) => {
  const c = await current()
  if (c.deploymentRevision === d) return
  await rest(`envs/${env}/current-deployment`, { method: "PUT", body: JSON.stringify({ currentRevision: c.revision, deploymentRevision: d }) })
}
const revisionOf = async (componentId, agent) => {
  const r = await fetch(`${api}/v1/components/${componentId}/workers/${encodeURIComponent(agent)}`, { headers: auth, signal: AbortSignal.timeout(10_000) })
  return r.status === 200 ? (await r.json()).componentRevision : `status ${r.status}`
}
/** A request whose body comes in two parts, `gap` ms apart; `between` runs in the gap. Its answer, when the switch in
 *  the gap was made (`switched`, this clock), and the router's trace (SHEM_GOLEM_TRACE=1 in golem.yaml): when the
 *  router received the request (`t0`, the server's clock, this machine's) and its steps, ms from then. */
const slowly = async (path, body, between, gap = 2000) => {
  const bytes = new TextEncoder().encode(body)
  let sent = false, switched
  const stream = new ReadableStream({
    async pull(c) {
      if (!sent) { sent = true; c.enqueue(bytes.slice(0, 1)); return }
      await sleep(gap / 2); await between(); switched = Date.now(); await sleep(gap / 2)
      c.enqueue(bytes.slice(1)); c.close()
    }
  })
  const r = await fetch(`${http}/shem/${path}`, { method: "POST", body: stream, duplex: "half", signal: AbortSignal.timeout(60_000) })
  const trace = r.headers.get("x-shem-trace")
  return { status: r.status, text: await r.text(), switched, t0: Number(r.headers.get("x-shem-trace-t0")), trace: trace === null ? undefined : JSON.parse(trace) }
}
/** That the router of `got` ran on revision `router` (its trace's "actor-metadata rev <a> router rev <r>"), received
 *  its request before the switch, and looked at its actor and read the deployment only after it (so its body streamed
 *  across the switch): why not, or `undefined`. */
const placed = (got, router) => {
  if (got.trace === undefined) return `no x-shem-trace header (is SHEM_GOLEM_TRACE "1" in golem.yaml?)`
  const step = (prefix) => got.trace.find(([s]) => s.startsWith(prefix))
  const meta = step("actor-metadata rev "), read = step("deployment-read: end")
  const rev = /router rev (\d+)/.exec(meta?.[0] ?? "")?.[1]
  if (rev !== String(router)) return `its router ran on revision ${rev}, not ${router} (${meta?.[0]})`
  if (!(got.t0 < got.switched)) return `its router received it ${got.t0 - got.switched} ms after the switch, not before`
  if (!(got.t0 + meta[1] > got.switched)) return `its router looked at its actor ${got.switched - got.t0 - meta[1]} ms before the switch: its body did not stream across it`
  if (read === undefined || !(got.t0 + read[1] > got.switched)) return `its router read no deployment after the switch (${read?.[0]})`
  return undefined
}
/** `agent`, just made, on `revision` (the earlier deployment's, current when it was made). Golem makes a new agent on
 *  the revision it takes for its component's current one, and on the main server it once made one on the newer
 *  deployment's revision 3 s after the switch back to the earlier one (2026-12-13, run 1797204847: its registry looked
 *  up the component as it made the agent, no update or move of it logged; move-guard-old-router-reads-new then read
 *  as a move it was not). So the case puts it there with Golem's automatic update when Golem did not, and says so;
 *  `placedBy` notes that, or why it could not. */
const notes = []
const placeOn = async (componentId, agent, revision) => {
  const made = await revisionOf(componentId, agent)
  if (made === revision) return made
  const r = await fetch(`${api}/v1/components/${componentId}/workers/${encodeURIComponent(agent)}/update`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ mode: "automatic", targetRevision: revision }), signal: AbortSignal.timeout(10_000) })
  if (r.status !== 200) throw new Error(`Golem made the actor on revision ${made}, not ${revision}, and refused its update there: ${r.status} ${(await r.text()).slice(0, 200)}`)
  for (const until = Date.now() + 30_000; Date.now() < until; await sleep(250)) {
    const now = await revisionOf(componentId, agent)
    if (now === revision) { notes.push(`Golem made ${agent} on revision ${made}, put on ${revision} by Golem's update`); return now }
  }
  throw new Error(`Golem made the actor on revision ${made}, not ${revision}, and its update there did not land in 30 s`)
}
/** That `agent` is not there yet, so that the case makes it. */
const fresh = async (componentId, agent) => {
  const r = await revisionOf(componentId, agent)
  if (r !== "status 404") throw new Error(`its actor ${agent} is there before the case (${typeof r === "number" ? `revision ${r}` : r}): the case would not make it`)
}
const answer = async (path, body) => { const r = await fetch(`${http}/shem/${path}`, { method: "POST", body, signal: AbortSignal.timeout(60_000) }); return { status: r.status, text: await r.text() } }

const newer = (await current()).deploymentRevision, earlier = newer - 1
const [rn, re] = [await revisions(newer), await revisions(earlier)]
if (rn[main.componentId] === re[main.componentId] || rn[other.componentId] === re[other.componentId]) {
  console.log(`not ok - move-guard: deployments ${earlier} and ${newer} do not differ in both components' revisions (${JSON.stringify({ re, rn })})`)
  process.exit(1)
}
const alarm = (k) => ({ path: `alarmrun/${encodeURIComponent(`arg:{"run":${k}}`)}/ring`, agent: `ShemAlarmrun(${JSON.stringify(`arg:{"run":${k}}`)})`, body: JSON.stringify({ millis: 10 }), ok: (t) => t === '"rang"' })
const otick = (k) => ({ path: `otick/${encodeURIComponent(`arg:{"run":"${k}"}`)}/count`, agent: `ShemOtick(${JSON.stringify(`arg:{"run":"${k}"}`)})`, body: JSON.stringify({ to: 1 }), ok: (t) => t.includes('"result"') })

try {
  await check("move-guard-new-router", async () => {
    // (a key of its own: `run * 10 + 1` was also one of watch-held.mjs's actors, made earlier in the run on an earlier
    // revision, so that this case's actor was not made here, 2026-12-13)
    const a = alarm(Number(run) * 1000 + 901)
    await fresh(main.componentId, a.agent)
    // (the actor made on the earlier revision, while that deployment is current)
    await switchTo(earlier)
    const made = await answer(a.path, a.body)
    if (made.status !== 200 || !a.ok(made.text)) throw new Error(`making the actor: ${made.status} ${made.text}`)
    const before = await placeOn(main.componentId, a.agent, re[main.componentId])
    await switchTo(newer)
    const got = await slowly(a.path, a.body, () => switchTo(earlier))
    const after = await revisionOf(main.componentId, a.agent)
    if (got.status !== 200 || !a.ok(got.text)) throw new Error(`the request answered ${got.status} ${got.text.slice(0, 200)}`)
    const off = placed(got, rn[main.componentId])
    if (off !== undefined) throw new Error(`the case was not made: ${off}`)
    if (before !== re[main.componentId] || after !== before) throw new Error(`the actor was on revision ${before} (the earlier deployment's ${re[main.componentId]}) and is on ${after} after a router of revision ${rn[main.componentId]} served it while deployment ${earlier} was current`)
  })
  await check("move-guard-old-router-reads-new", async () => {
    const o = otick(`${run}-mg`)
    await fresh(other.componentId, o.agent)
    await switchTo(earlier)
    const made = await answer(o.path, o.body)
    if (made.status !== 200 || !o.ok(made.text)) throw new Error(`making the actor: ${made.status} ${made.text}`)
    const before = await placeOn(other.componentId, o.agent, re[other.componentId])
    const got = await slowly(o.path, o.body, () => switchTo(newer))
    const after = await revisionOf(other.componentId, o.agent)
    if (got.status !== 200 || !o.ok(got.text)) throw new Error(`the request answered ${got.status} ${got.text.slice(0, 200)}`)
    const off = placed(got, re[main.componentId])
    if (off !== undefined) throw new Error(`the case was not made: ${off}`)
    if (before !== re[other.componentId] || after !== before) throw new Error(`the actor was on revision ${before} (the earlier deployment's ${re[other.componentId]}) and is on ${after} after a router of deployment ${earlier} read deployment ${newer} as current`)
  })
} finally {
  await switchTo(newer)
}
for (const n of notes) console.log(`# move-guard: ${n}`)
process.exit(failed ? 1 : 0)
