// npm test: test.sh's parts one after another, each on a fresh Golem server of its own (decision 578, coordinator
// ruling). One server reused across the parts kept every agent they made until eviction (G58), and at its memory limit
// Golem fails ephemeral invocations that must grow, every HTTP router's (G60, ticket 109): full run 5's RSS rose through
// the shared part's checks to the limit. The parts are independent checks (npm run test:parallel runs each on a server
// of its own already, scripts/parallel.mjs), so each gets its own:
// - setup first, with no server (`SHEM_GOLEM_PARTS=setup bash test.sh`: the Shem copy, the gates, the typecheck), then
//   one build of this app (`golem build --force-build --skip-check`, the pinned Golem: scripts/golem-version.mjs);
// - then each other part in test.sh's order through scripts/golem-server.mjs, which starts the part's server (the
//   version and dependency gates, the memory budget, its peak RSS said, and failing at Golem's limit), deploys this
//   build (`--prebuilt`; the old part deploys its own earlier revision, then this one), runs
//   `SHEM_GOLEM_PARTS=<part> bash test.sh` (the pool part's server started with --restartable: worker-pool.mjs restarts it), and stops it, keeping a failed part's server log as before.
// A failed part does not stop the rest. The exit code is 1 if any part failed. SHEM_GOLEM_PARTS (a comma-separated list
// of test.sh's parts) runs only those, setup first if named. SHEM_GOLEM_KEEP_LOG, in a run of several server parts,
// keeps one log per part, the part's name before its extension (keep-log.mjs's keepLogOfPart, ticket 466); in a run of
// one, the path as given. `--keep-logs` prints each server part's path and runs nothing. (Its own Golem CLI call, the build, names no server:
// env.mjs gives it none, never the main local server's.)
//   node scripts/per-part.mjs
import { spawn } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import "./env.mjs"
import { pinnedGolem } from "./golem-version.mjs"
import { tempRoot } from "./temp-root.mjs"
import { keepLogOfPart } from "./keep-log.mjs"

const D = join(dirname(fileURLToPath(import.meta.url)), "..")
const ALL = ["setup", "old", "shared", "held-bound", "throughput", "latency", "watch-held", "deploy", "guard", "deploys", "pool", "pool-deleted", "soak", "poll-bounded", "long-turn"]
const asked = process.env.SHEM_GOLEM_PARTS ? process.env.SHEM_GOLEM_PARTS.split(",").filter(Boolean) : ALL
for (const p of asked) if (!ALL.includes(p)) { console.log(`not ok - per-part: no part ${p} (the parts: ${ALL.join(",")})`); process.exit(2) }
const parts = ALL.filter((p) => asked.includes(p))
const say = (s) => console.log(`# per-part: ${s}`)
const serverParts = parts.filter((p) => p !== "setup")
/** A server part's environment: its part, and its own kept log when SHEM_GOLEM_KEEP_LOG is set (ticket 466). */
const partEnv = (part) => {
  const keep = process.env.SHEM_GOLEM_KEEP_LOG
  return { SHEM_GOLEM_PARTS: part, ...(keep === undefined ? {} : { SHEM_GOLEM_KEEP_LOG: keepLogOfPart(keep, part, serverParts.length > 1) }) }
}
if (process.argv.includes("--keep-logs")) {
  for (const p of serverParts) console.log(`${p} ${partEnv(p).SHEM_GOLEM_KEEP_LOG ?? "-"}`)
  process.exit(0)
}

const pin = pinnedGolem()
if (pin.refusal) { console.log(`not ok - golem-version: ${pin.refusal}`); process.exit(1) }
process.env.PATH = `${pin.dir}:${process.env.PATH}`

let current
const run = (cmd, args, env = {}) => new Promise((done) => {
  current = spawn(cmd, args, { cwd: D, env: { ...process.env, ...env }, stdio: "inherit", detached: true })
  current.on("exit", (code, signal) => { current = undefined; done(code ?? (signal ? 130 : 1)) })
})
let stopping = false
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
  stopping = true
  say(`${signal}: stopping the part running`)
  if (current?.pid) try { process.kill(-current.pid, "SIGTERM") } catch {}
})

const results = []
for (const part of parts) {
  if (stopping) break
  const t0 = Date.now()
  say(`part ${part}: ${part === "setup" ? "no server" : "a fresh server"}`)
  let code
  if (part === "setup") {
    code = await run("bash", ["test.sh"], { SHEM_GOLEM_PARTS: "setup" })
    if (code === 0 && parts.some((p) => p !== "setup")) code = await run("golem", ["build", "--force-build", "--skip-check", "-Y"])
  } else {
    // (every server part judged by what it left of code/, the package and its siblings: a snapshot before it and the
    // same after, scripts/tree-copy-check.mjs; a part that wrote the tree fails by name, whatever its checks said.
    // window8's guard part rewrote the tree's golem.yaml unseen, as only the deploy parts were snapshotted, ticket 32)
    // (under the harness's root, os.tmpdir() or SHEM_GOLEM_TMP, never a fixed path: temp-root.mjs, ticket 436)
    const snap = join(tempRoot(), `tree-snap-${part}-${process.pid}.json`)
    const snapped = await run("node", ["scripts/tree-copy-check.mjs", "--snap", snap])
    code = await run("node", ["scripts/golem-server.mjs", ...(part === "old" ? [] : ["--prebuilt"]), ...(part === "pool" ? ["--restartable"] : []), "--", "bash", "test.sh"], partEnv(part))
    const same = snapped === 0 ? await run("node", ["scripts/tree-copy-check.mjs", "--same", snap, `part ${part}`]) : snapped
    if (same !== 0 && code === 0) code = 1
  }
  results.push({ part, code, seconds: Math.round((Date.now() - t0) / 1000) })
  say(`part ${part}: ${code === 0 ? "passed" : `FAILED (exit ${code})`} in ${results.at(-1).seconds} s`)
  // (setup failing: nothing after it can be trusted)
  if (part === "setup" && code !== 0) break
}
const failed = results.filter((r) => r.code !== 0)
say(`summary: ${results.map((r) => `${r.part} ${r.code === 0 ? "ok" : "FAILED"} (${r.seconds} s)`).join(", ")}`)
if (failed.length > 0 || stopping) console.log(`not ok - per-part: ${stopping ? "stopped by a signal" : `${failed.length} part(s) failed: ${failed.map((r) => r.part).join(", ")}`}`)
process.exit(failed.length > 0 || stopping ? 1 : 0)
