// G34's cause on the REST path, pinned without Shem: a client that goes away during the first request for an agent
// type strands Golem 1.6.4's worker-service resolution cache entry for that type (golem-common cache `get_or_insert`:
// its owner's future is dropped while the entry is pending, and later callers wait on it for ever,
// golem-worker-service/src/service/agent_resolution_cache.rs `resolve`). On a fresh server (`--deploy`), each agent
// type's first request owns its entry:
//   control: M4Target's first request, not aborted, is answered; its time sets the bound (ten times it, at least 5 s);
//   sweep:   for each abort time, a type not yet asked (the app's types, from golem.yaml) has ten first requests at once,
//            all aborted by their clients then, and is asked again: any answer (an error included: the method or id may not fit the
//            type) is no hang; none within the bound is the defect;
//   after:   M4Holder's first request is still answered: only a stranded type hangs.
// Exit 0: reproduced; 2: every abort time missed the window (inconclusive); 1: something else failed.
//   node scripts/type-cache-repro.mjs   (in scripts/golem-server.mjs --deploy)
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import "./env.mjs"

const times = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 23, 26, 30, 35, 40, 50]
const api = process.env.SHEM_GOLEM_API_URL.replace(/\/+$/, ""), token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const load = () => execFileSync("sysctl", ["-n", "vm.loadavg"], { encoding: "utf8" }).trim()
const out = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8" })
const component = JSON.parse(out.slice(out.indexOf("{")))
const env = JSON.parse(await (await fetch(`${api}/v1/envs/${component.environmentId}`, { headers: { authorization: `Bearer ${token}` } })).text())
const invoke = async (agentTypeName, id, methodName, args, signal) => {
  const s = Date.now()
  const r = await fetch(`${api}/v1/agents/invoke-agent`, {
    method: "POST", signal, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ appName: "shemgolem", envName: env.name, agentTypeName, mode: "await", methodName,
      parameters: { kind: "record", value: { fields: [{ kind: "string", value: id }] } },
      methodParameters: { kind: "record", value: { fields: args } } })
  })
  return { status: r.status, text: (await r.text()).slice(0, 200), ms: Date.now() - s }
}
const t = Date.now()
const control = await invoke("M4Target", `tc-${t}`, "pokes", [], AbortSignal.timeout(120_000))
if (control.status !== 200) { console.log(`not ok - type-cache-repro: the control was not answered: ${control.status} ${control.text}`); process.exit(1) }
const bound = Math.max(5_000, 10 * control.ms)
console.log(`# control answered in ${control.ms} ms; bound ${bound} ms; load ${load()}`)
const types = ["StallChild", "StallParent", ...[...readFileSync("golem.yaml", "utf8").matchAll(/^  (Shem[A-Za-z]+):$/gm)].map((m) => m[1])]
const hung = []
for (const [i, abortMs] of times.entries()) {
  const type = types[i]
  if (type === undefined) break
  // (ten first requests at once, all aborted then: whichever owns the type's entry is one that goes away)
  const firsts = await Promise.all(Array.from({ length: 10 }, (_, j) => invoke(type, `tc-${t}-${i}-${j}`, "ping", [], AbortSignal.timeout(abortMs)).catch((e) => ({ status: 0, text: String(e?.name ?? e), ms: abortMs }))))
  const first = firsts.find((f) => f.status !== 0) ?? firsts[0]
  const again = await invoke(type, `tc-${t}-${i}-b`, "ping", [], AbortSignal.timeout(bound)).catch((e) => ({ status: 0, text: String(e?.name ?? e), ms: bound }))
  console.log(`# ${type}: first ${first.status === 0 ? `aborted at ${abortMs} ms` : `answered first (${first.status} in ${first.ms} ms)`}; asked again: ${again.status === 0 ? `not answered within ${bound} ms` : `${again.status} in ${again.ms} ms`}`)
  if (first.status === 0 && again.status === 0) hung.push({ type, abortMs })
}
// (a pending entry is never evicted, golem-common/src/cache/mod.rs `evict_older_than` and the capacity eviction keep
// `Item::Pending`: a stranded type is asked once more after the worker service's eviction period, 60 s, has passed)
const EVICTION_PERIOD = 60_000
if (hung.length > 0) await new Promise((res) => setTimeout(res, EVICTION_PERIOD + 10_000))
const still = []
for (const { type } of hung) {
  const late = await invoke(type, `tc-${t}-late-${type}`, "ping", [], AbortSignal.timeout(bound)).catch((e) => ({ status: 0, text: String(e?.name ?? e), ms: bound }))
  console.log(`# ${type} asked ${(EVICTION_PERIOD + 10_000) / 1000} s later: ${late.status === 0 ? `not answered within ${bound} ms` : `${late.status} in ${late.ms} ms`}`)
  if (late.status === 0) still.push(type)
}
const after = await invoke("M4Holder", `tc-${t}-h`, "ping", [], AbortSignal.timeout(bound)).catch((e) => ({ status: 0, text: String(e?.name ?? e), ms: bound }))
console.log(`# M4Holder's first: ${after.status === 0 ? "not answered" : `${after.status} in ${after.ms} ms`}; load ${load()}`)
if (after.status !== 200) { console.log("not ok - type-cache-repro: another type's first request was not answered either (not this defect alone)"); process.exit(1) }
if (hung.length > 0) { console.log(`ok - type-cache-repro: reproduced: a type whose first requests' clients went away hangs every later request: ${hung.map((h) => `${h.type} (aborted at ${h.abortMs} ms)`).join(", ")}; ${still.length} of ${hung.length} still hang ${(EVICTION_PERIOD + 10_000) / 1000} s later; other types are answered`); process.exit(0) }
console.log("# type-cache-repro: every abort time missed the window: inconclusive")
process.exit(2)
