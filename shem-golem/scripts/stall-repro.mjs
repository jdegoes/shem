// G34's repro without Shem (src/stall-probe.ts): rounds of `parents` StallParent agents at once, each creating
// `pairs` pairs of new StallChild agents in one invocation, each pair's two at once (or, with `apart`, one after the
// other), `concurrency` pairs at a time. A round not answered within its bound is a hang: the bound is ten times the
// median of the first five rounds' times (measured here, on this server); a run's verdict says whether Golem's
// executor then stopped logging (its lines in the server log over the bound after the miss).
// With `cancel` k > 0, every k-th parent's request is aborted by its client 1 ms to 50 ms in (Golem then cancels its
// session), as Shem's callers that go away do: a cancelled owner of a pending cache entry is one suspect (G34).
// With `by` interrupt (not abort), every k-th parent is instead interrupted through Golem's REST API 1 ms to 50 ms in,
// as Shem's mover interrupts an agent, and resumed 200 ms later; its request must then still be answered in time.
//   node scripts/stall-repro.mjs <together|apart> [rounds] [parents] [pairs] [concurrency] [cancel] [abort|interrupt]
//   (in scripts/golem-server.mjs --deploy: SHEM_GOLEM_API_URL and SHEM_GOLEM_SERVER_LOG set, the app deployed)
// G37 and ticket 82 (research/golem-slot-deadlock.md): with the server's environment setting
// GOLEM__REGISTRY_SERVICE__INITIAL_PLANS__DEFAULT__MAX_CONCURRENT_AGENTS_PER_EXECUTOR=16, `together 3 16 1 1 0` hangs
// every parent (each awaits new children while it holds a slot); at 64 it does not.
import { execFileSync } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import "./env.mjs"

const [how = "together", roundsArg = "200", parentsArg = "8", pairsArg = "8", concArg = "4", cancelArg = "0", by = "abort"] = process.argv.slice(2)
if (!["together", "apart"].includes(how)) throw new Error("usage: stall-repro.mjs <together|apart> [rounds] [parents] [pairs] [concurrency]")
const [rounds, parents, pairs, concurrency, cancel] = [roundsArg, parentsArg, pairsArg, concArg, cancelArg].map(Number)
const api = process.env.SHEM_GOLEM_API_URL.replace(/\/+$/, ""), token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const serverLog = process.env.SHEM_GOLEM_SERVER_LOG
// (a request's bound before five rounds are measured: about ten times round 0 of a run with no cancellation, 1822 ms
// at load 7)
const FIRST_BOUND = 20_000
const rest = async (path, o = {}, ms = FIRST_BOUND, abortAt) => {
  const r = await fetch(`${api}/v1/${path}`, { ...o, headers: { authorization: `Bearer ${token}`, ...(o.body ? { "content-type": "application/json" } : {}) }, signal: abortAt === undefined ? AbortSignal.timeout(ms) : AbortSignal.any([AbortSignal.timeout(ms), AbortSignal.timeout(abortAt)]) })
  return { status: r.status, text: await r.text() }
}
const out = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8" })
const component = JSON.parse(out.slice(out.indexOf("{")))
const env = JSON.parse((await rest(`envs/${component.environmentId}`)).text)
const spawnOne = (parent, run, ms, abortAt) => rest("agents/invoke-agent", { method: "POST", body: JSON.stringify({
  appName: "shemgolem", envName: env.name, agentTypeName: "StallParent", mode: "await", methodName: "spawn",
  parameters: { kind: "record", value: { fields: [{ kind: "string", value: parent }] } },
  methodParameters: { kind: "record", value: { fields: [{ kind: "string", value: run }, { kind: "f64", value: pairs }, { kind: "f64", value: concurrency }, { kind: "bool", value: how === "apart" }] } }
}) }, ms, abortAt)
/** Executor lines (not the shard manager's) the server log gained since `size` bytes. */
const executorLinesSince = (size) => {
  const all = readFileSync(serverLog)
  return all.subarray(size).toString("utf8").split("\n").filter((l) => /golem_worker_executor|golem_worker_service/.test(l)).length
}
const load = () => execFileSync("sysctl", ["-n", "vm.loadavg"], { encoding: "utf8" }).trim()
const t0 = Date.now(), times = []
let bound = Infinity, made = 0
console.log(`# stall-repro ${how}: ${rounds} rounds of ${parents} parents x ${pairs} pairs (${concurrency} at once); load ${load()}`)
for (let r = 0; r < rounds; r++) {
  const s = Date.now()
  const got = await Promise.all(Array.from({ length: parents }, (_, p) => {
    const ms = Number.isFinite(bound) ? bound : FIRST_BOUND
    const hit = cancel > 0 && p % cancel === 0 ? 1 + Math.floor(Math.random() * 50) : undefined
    const abort = by === "abort" ? hit : undefined
    const name = `stall-${t0}-${r}-${p}`
    if (by === "interrupt" && hit !== undefined) {
      const path = `components/${component.componentId}/workers/${encodeURIComponent(`StallParent(${JSON.stringify(name)})`)}`
      setTimeout(() => {
        rest(`${path}/interrupt`, { method: "POST", body: "{}" }, 30_000).catch(() => {})
          .then(() => new Promise((res) => setTimeout(res, 200)))
          .then(() => rest(`${path}/resume`, { method: "POST", body: "{}" }, 30_000)).catch(() => {})
      }, hit)
    }
    // (an interrupted parent's request may end with Golem's interruption: that is no hang; one never answered is)
    return spawnOne(name, `c-${t0}-${r}-${p}`, ms, abort)
      .then((g) => ({ ...g, aborted: by === "interrupt" && hit !== undefined && g.status !== 200 && /nterrupt/.test(g.text) }))
      .catch((e) => ({ status: 0, text: String(e?.cause ?? e), aborted: abort !== undefined }))
  }))
  const took = Date.now() - s
  const bad = got.filter((g) => g.status !== 200 && !g.aborted)
  if (bad.length > 0) {
    const size = statSync(serverLog).size
    const wait = Number.isFinite(bound) ? bound : FIRST_BOUND
    await new Promise((res) => setTimeout(res, wait))
    const lines = executorLinesSince(size)
    for (const [i, g] of got.entries()) if (g.status !== 200) console.log(`# parent ${i}: ${g.aborted ? "cancelled" : "not answered"}: ${g.status} ${g.text.slice(0, 120)}`)
    console.log(`not ok - stall-repro ${how}: round ${r} (${made} children made before it): ${bad.length} of ${parents} not answered within ${Number.isFinite(bound) ? bound : FIRST_BOUND} ms (${bad[0].status} ${bad[0].text.slice(0, 200)}); executor lines in the ${wait} ms after: ${lines}${lines === 0 ? " (the executor stopped)" : ""}; load ${load()}`)
    process.exit(1)
  }
  made += parents * pairs * 2
  times.push(took)
  if (times.length === 5) { const m = [...times].sort((a, b) => a - b)[2]; bound = 10 * m; console.log(`# bound ${bound} ms (ten times the first five rounds' median, ${m} ms)`) }
  if (r % 10 === 0) console.log(`# round ${r}: ${took} ms, ${made} children; load ${load()}`)
}
console.log(`ok - stall-repro ${how}: ${rounds} rounds, ${made} children, none hung; the slowest round ${Math.max(...times)} ms; load ${load()}`)
