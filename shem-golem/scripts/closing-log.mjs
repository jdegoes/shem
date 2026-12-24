// A component's log "closing-failed" (`closingFailed`, src/shem-golem.ts: every closing call that failed, traced or
// not), read from the CLI by its log agent's `recentJson` (shem-other's router serves no `~log`: untraced on purpose).
// First it proves the read catches one: a probe agent of the log type (`closing-probe-<run>`, the only name
// `closingProbe` runs in; untraced in shem-other, as its component is) runs `closingProbe`, a trigger of a method no log
// has, and its entry (text "closing-probe") must be read within PROBE_SEEN. Mutant `closing-failed-traced-only`
// (receipt-retention-mutants.mjs: closingFailed records only traced, as before ticket 32) must fail it for
// ShemOtherLog. Probe entries are then set aside, by that text, which only the probe writes.
// Given the earlier deployment (test.sh's old phase: its components built from the frozen earlier Shem,
// scripts/old-revision), an entry whose agent was on that deployment's revision of its component (the revision
// closingFailed kept with it, `(revision N)`, read as the call failed, else the agent's metadata now) is excluded and
// counted: a Shem upgrade does not speak to an earlier Shem's helpers (decision 550), identified by the
// agent's revision, never by the failure's text. Every other entry fails the check.
// Prints `0` and `# ...` lines, or what failed (exit 1).
//   node scripts/closing-log.mjs <log type> <run> [<earlier deployment revision>]
import { need } from "./env.mjs"
import { spawnSync, execFileSync } from "node:child_process"

const [type, run, earlier] = process.argv.slice(2)
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const auth = { authorization: `Bearer ${token}` }
const CLI_BOUND = 60_000, PROBE_SEEN = 30_000, REST_BOUND = 10_000
const cwd = new URL("..", import.meta.url).pathname
const cli = (args) => spawnSync("golem", args, { cwd, encoding: "utf8", timeout: CLI_BOUND, killSignal: "SIGKILL" })
const said = (r) => String(r.error?.message ?? `${r.stdout ?? ""}${r.stderr ?? ""}`).replace(/\s+/g, " ").slice(-300)
const fail = (why) => { console.log(why); process.exit(1) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const read = () => {
  const r = cli(["agent", "invoke", "-L", "--format", "json", `${type}("closing-failed")`, "recentJson"])
  const line = (r.stdout ?? "").split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  try { const j = JSON.parse(JSON.parse(line).resultJson.value.value); if (Array.isArray(j.entries)) return j } catch {}
  fail(`unread: ${said(r)}`)
}

// the probe
const probe = `${type}("closing-probe-${run}")`
const t0 = Date.now()
const ran = cli(["agent", "invoke", "-L", probe, "closingProbe"])
if (ran.status !== 0) fail(`the probe did not run: ${said(ran)}`)
let log
for (const by = Date.now() + PROBE_SEEN; ; await sleep(500)) {
  log = read()
  if (log.entries.some((e) => e.text.startsWith("closing-probe") && e.at >= t0 - 5_000)) break
  if (Date.now() > by) fail(`the probe's closing failure not read within ${PROBE_SEEN} ms: the check cannot catch one`)
}
console.log(`# ${type}: the probe's closing failure read`)

// the rest
const rest = log.entries.filter((e) => !e.text.startsWith("closing-probe"))
const lost = log.dropped
let excluded = 0
const failing = []
if (rest.length > 0 && earlier !== undefined && earlier !== "") {
  const idOf = (name) => { const o = execFileSync("golem", ["component", "get", "-L", name, "--format", "json"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: CLI_BOUND }); return JSON.parse(o.slice(o.indexOf("{"))) }
  const main = idOf("shemgolem:effect-main"), other = idOf("shemgolem:effect-other")
  const deployed = await fetch(`${api}/v1/envs/${main.environmentId}/deployments/${earlier}/components`, { headers: auth, signal: AbortSignal.timeout(REST_BOUND) }).then((r) => r.json())
  const earlierRev = (name) => deployed?.values?.find((c) => c.componentName === name)?.revision
  for (const e of rest) {
    const [comp, name] = /^ShemOther/.test(e.agent) ? [other.componentId, "shemgolem:effect-other"] : [main.componentId, "shemgolem:effect-main"]
    // (the revision closingFailed kept with the entry, read as the call failed: the agent may be gone since, the old
    // phase's agents swept; else its metadata now)
    let rev = /\(revision (\d+)\)$/.exec(e.text)?.[1]
    if (rev === undefined) {
      const r = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(e.agent)}`, { headers: auth, signal: AbortSignal.timeout(REST_BOUND) })
      rev = r.status === 200 ? (await r.json())?.componentRevision : undefined
    }
    if (rev !== undefined && earlierRev(name) !== undefined && Number(rev) === Number(earlierRev(name))) excluded++
    else failing.push(`${e.text} to ${e.agent} (on ${rev ?? "no revision read"})`)
  }
} else failing.push(...rest.map((e) => `${e.text} to ${e.agent}`))
if (excluded > 0) console.log(`# ${type}: ${excluded} excluded: closing calls to agents on the earlier Shem's revision (deployment ${earlier}), which a Shem upgrade does not speak to`)
if (failing.length > 0 || lost > 0) fail(`${failing.length + lost} (${failing.slice(0, 3).join(", ")}${lost > 0 ? `; ${lost} dropped unread` : ""})`)
console.log("0")
