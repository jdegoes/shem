// watch-moved (test.sh, guard part): a call's writer keeps watching its reader across its own move to a new revision.
// The writer, an actor, watches the router that reads its call (Invariant Q): the calls it watches are in its state
// (`readers`) and its looks come from its own timers (`~watch`), so a deploy that moves the actor (scripts/deploy.mjs,
// step 5, by its snapshot) must carry both, or a call whose caller goes away after the move is never interrupted.
// STREAMS streams, each on a `hangs` actor of its own, each a hang call at a time whose caller goes after DROP, then
// QUIET before the next; from LEAD before a deploy (both components given a new revision by a probe variable in
// golem.yaml's env, as deploy-check does, put back after) to TAIL after it. The cases: calls whose wire reached their
// actor before its move (`SuccessfulUpdate` in its oplog, after the deploy began) and that it ended after it, by its
// last look at their router (Golem's `get_agent_metadata` in its oplog, naming the router: the look that finds the
// router ended interrupts the call in that turn); at least MIN_CASES must be made. Judged: the deploy succeeds, every
// actor is moved, every call is interrupted (no call open 20 s after the last caller went), and each ended by a look
// of its actor's at its router. How soon after Golem's interrupt is deploy-check's deploy-disconnect-prompt's, and
// interrupt-prompt's. The `readers-not-kept` mutant (`readers` left out of the actor's `State` schema in
// src/shem-golem.ts, so a moved actor forgets the calls it watches) leaves each case open, with no look at its router
// after the move. (It replaces handover-prompt, which held a pool
// inbox watcher's hand-over to the slot's other watcher to the promptness of a mid-turn interrupt: the pool inboxes
// and their watchers are gone.)
// Run by test.sh:
//   node scripts/watch-moved.mjs <run>
import { need } from "./env.mjs"
import { execFileSync, spawn } from "node:child_process"
import { sayEvery } from "./said-progress.mjs"
import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { treeCopy } from "./tree-copy.mjs"
import { items } from "./oplog-items.mjs"

// (its deploy built and its golem.yaml patched in a copy of the package, never the tree under test, whose write voids
// the run: window8's guard part rewrote the tree's golem.yaml here, ticket 32's R10, which had missed this script;
// scripts/tree-copy-check.mjs's static check now names it. Mutant `guard-writes-tree` (SHEM_TREE_COPY_MUTANT, a run
// of the guard part): the tree written again, which scripts/per-part.mjs's tree-unwritten must fail, naming golem.yaml)
if (process.env.SHEM_TREE_COPY_MUTANT !== "guard-writes-tree") process.chdir(treeCopy())

const MIN_CASES = 3, STREAMS = 6, DROP = 3000, QUIET = 1000, LEAD = 3000, TAIL = 5000
const run = Number(process.argv[2]) + 90
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const fail = (why) => { console.log(`not ok - watch-moved: ${why}`); process.exit(1) }
const arg = (k) => `arg:{"run":${run * 100 + k}}`
const paths = Array.from({ length: STREAMS }, (_, k) => `${http}/shem/hangs/${encodeURIComponent(arg(k))}`)
const agents = Array.from({ length: STREAMS }, (_, k) => `ShemHangs(${JSON.stringify(arg(k))})`)
const comp = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()

// golem.yaml, given a probe value for the deploy and put back after it, whole at once (a new file renamed over it)
const yaml = readFileSync("golem.yaml", "utf8")
const writeYaml = (text) => { writeFileSync(`golem.yaml.${process.pid}.tmp`, text); renameSync(`golem.yaml.${process.pid}.tmp`, "golem.yaml") }
const patched = yaml.replace(/(\n {6}SHEM_GOLEM_API_TOKEN: [^\n]+)/g, `$1\n      SHEM_GOLEM_DEPLOY_PROBE: "${run}"`)
if (patched.split("SHEM_GOLEM_DEPLOY_PROBE").length !== 3) fail("golem.yaml has no env of both components to put the probe in")
let child
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { child?.kill(s); writeYaml(yaml); process.exit(130) })

for (const p of paths) await fetch(`${p}/open`, { method: "POST", signal: AbortSignal.timeout(60_000) }).then((r) => r.text())
// (the streams, until TAIL after the deploy has returned)
let deployEnded, lastGone = 0
const streams = paths.map((path) => (async () => {
  while (deployEnded === undefined || Date.now() < deployEnded + TAIL) {
    const c = new AbortController()
    setTimeout(() => { c.abort(); lastGone = Math.max(lastGone, Date.now()) }, DROP)
    await fetch(`${path}/hang`, { method: "POST", signal: c.signal }).then((r) => r.text()).catch(() => undefined)
    await new Promise((r) => setTimeout(r, QUIET))
  }
})())
await new Promise((r) => setTimeout(r, LEAD))
const deployStarted = Date.now()
writeYaml(patched)
let deployOut = ""
const deployCode = await new Promise((resolve) => {
  child = spawn("node", ["scripts/deploy.mjs", ...(process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)], { env: process.env })
  // (its step said every 30 s: a slow deploy is not taken for a hang, said-progress.mjs)
  const stop = sayEvery("watch-moved", "the deploy", () => deployOut.split("\n").map((l) => l.trim()).filter(Boolean).at(-1))
  child.stdout.on("data", (d) => { deployOut += d })
  child.stderr.on("data", (d) => { deployOut += d })
  // (on "close", once its output is read to its end: at "exit" its last lines may still be in the pipe, ticket 303)
  child.on("close", (c, s) => { stop(); resolve(c ?? s) })
})
writeYaml(yaml)
deployEnded = Date.now()
await Promise.all(streams)
if (deployCode !== 0) fail(`the deploy exited ${deployCode}: ${deployOut.split("\n").filter(Boolean).slice(-5).join(" | ")}`)
// (every call interrupted: none open 20 s after the last caller went, Golem's 2 s cleanup timeout and the watch's
// look well within it)
let open = -1
for (const by = Math.max(lastGone, Date.now()) + 20_000; open !== 0 && Date.now() < by;) {
  await new Promise((r) => setTimeout(r, 1000))
  const counts = await Promise.all(paths.map((p) => fetch(`${p}/open`, { method: "POST", signal: AbortSignal.timeout(10_000) }).then((r) => r.text()).then(Number, () => -1)))
  open = counts.some((n) => n < 0) ? -1 : counts.reduce((a, b) => a + b, 0)
}

// each actor's oplog: its move, each hang call's wire (its handle and router, from the wire's invocation context), and
// its looks at each router
// (a string that is JSON, an enveloped call's body, decision 566, read into too)
const strings = (x, out = []) => { if (typeof x === "string") { out.push(x); if (/^[{[]/.test(x)) try { strings(JSON.parse(x), out) } catch {} } else if (x && typeof x === "object") for (const v of Object.values(x)) strings(v, out); return out }
const oplogOf = async (agent) => {
  const out = []
  for (let from = 1; ;) {
    const j = await (await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) })).json()
    out.push(...items(j.entries).map((e) => ({ i: e.oplogIndex, t: Date.parse((e.entry ?? e).timestamp), type: (e.entry ?? {}).type ?? e.entryType, fn: (e.entry ?? {}).functionName ?? "", input: strings((e.entry ?? {}).invocation ?? "").join(" "), all: JSON.stringify(e.entry ?? {}) })))
    if (!j.next || (j.entries ?? []).length === 0) return out
    from = j.next.nextOplogIndex
  }
}
const wrong = [], cases = []
let calls = 0
for (const agent of agents) {
  const es = await oplogOf(agent)
  const moved = es.find((e) => e.type === "SuccessfulUpdate" && e.t >= deployStarted)
  if (moved === undefined) { wrong.push(`${agent}: not moved by the deploy (no SuccessfulUpdate after it began)`); continue }
  const seen = new Set()
  for (const e of es) {
    const handle = /\\?"handle\\?":\\?"([^"\\]+)/.exec(e.input)?.[1], router = /ShemHttp\(\)\[([0-9a-f-]+)\]/.exec(e.input)
    if (handle === undefined || seen.has(handle) || !/\\?"method\\?":\\?"hang/.test(e.input)) continue
    seen.add(handle)
    calls++
    const last = router === null ? undefined : es.filter((x) => /get_agent_metadata/.test(x.fn) && x.all.includes(router[1])).at(-1)
    if (last === undefined) { wrong.push(`${agent}: ${handle}, sent at +${e.t - deployStarted} ms, never ended by a look at its router`); continue }
    if (e.i < moved.i && last.i > moved.i) cases.push({ agent, handle, sent: e.t, moved: moved.t, ended: last.t })
  }
}
if (open !== 0) wrong.unshift(`${open < 0 ? "the open calls could not be read" : `${open} calls still open`} 20 s after the last caller went`)
if (calls === 0) wrong.push("no hang call in the actors' oplogs (the case was not made)")
else if (cases.length < MIN_CASES) wrong.push(`${cases.length} calls under way across their actor's move and ended by a look after it, not ${MIN_CASES} (the case was not made)`)
if (wrong.length > 0) fail(`${wrong.slice(0, 8).join("; ")} (the deploy ${Math.round((deployEnded - deployStarted) / 1000)} s, ${calls} hang calls)`)
console.log(`ok - watch-moved: ${calls} hang calls across a deploy of ${Math.round((deployEnded - deployStarted) / 1000)} s, every one interrupted by its actor's look at its router; ${cases.length} under way across their actor's move, each ended by a look after it (${cases.map((c) => `${Math.round((c.ended - c.moved) / 1000)} s after the move`).join(", ")})`)
