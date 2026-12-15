// Everything a release needs, in one run: is code/ green. The core's, Cluster's and Cloudflare's suites (`npm test`'s,
// `npm run properties`' and Cluster's `npm run e2e`), Golem's parallel run (`npm run test:parallel` in shem-golem),
// and shem-machines' and shem-website's `npm test`, all at once under one CPU budget, at nice 19.
//
//   node test-all.mjs [--budget=<cores>] [--golem=<cores>] [--logs=<dir>] [--only=<part>,...] [--dry-run]
//   node test-all.mjs --names <package>      the ok names of the package's suites run on their own, one after the
//                                            other, written to its names file (below)
//
// - **Limits first.** It fails before anything runs unless the machine has the cores of the budget, enough open files
//   and processes per user, an ephemeral port range clear of the runners' port blocks (20000 to 39999) with few ports
//   in TIME_WAIT, and free disk under /private/tmp (LIMITS below).
// - **Builds once, core first.** It holds each package's test lock (shem/test/lock.mjs) for the whole run, builds core
//   (`npm run build`), then starts Golem's run, which builds its own apps and refreshes its copy of core (its setup
//   part), and builds Cluster (`npm run reinstall`, `npm run build`) and Cloudflare (`npm run reinstall`, typecheck,
//   `npm run build`) side by side. The suites then run with `node test/run.mjs`, which builds nothing.
// - **One budget, elastic.** `--budget` cores (default: seven eighths of the machine's, 28 on 32), served by one broker
//   (shem/test/budget.mjs, `SHEM_TEST_BROKER`) to every part. Golem's run, the long pole, asks first: its builds and
//   each server ask ahead of every file (`first`), up to `--golem` cores at once (default: the whole budget), and a
//   server gives back what it no longer weighs once past its deploy (shem-golem/scripts/parallel.mjs). Every file of
//   the seven suites of core, Cluster and Cloudflare is granted longest first across all of them, each when its weight
//   fits in what is left; Cluster's and Cloudflare's builds, and machines' and the website's `npm test`, each ask as
//   one piece. So what Golem does not hold the suites use, and what they give back as they finish Golem's next server
//   gets. A file shards as in its package (test/run-file.mjs), and its records merge the same way. Everything runs at
//   nice 19, as Golem's servers do, so nothing in the run outranks a server.
// - **The same checks as on their own.** The union of the `ok` names each package says (what precedes an `ok` line's
//   first ": ", with how many times) must equal the union a run of its suites on their own says: the package's names
//   file, `test/ok-names.txt` (core, Cluster, Cloudflare; `--names <package>` writes it) or Golem's
//   `scripts/parallel-names.txt` (its parallel run checks that one itself, and `--names shem-golem` writes it). With
//   `--only`, the names are not checked (a part of a suite says only part of them). Machines and the website pass by
//   their exit code.
// - **Installed first.** Every package a chosen part runs, and every one its suites type-check against or build with,
//   must have its dependencies installed (each one in its node_modules), or it stops before anything runs, naming them.
// - **Never a stack trace.** A folder of the run left without its owner's write permission is unlocked, deleted and
//   reported (shem/test/remove.mjs); an error of test-all's own is a `not ok` line, its parts stopped.
// - **Failures located.** A part's runner keeps each failing file's whole output (`kept: <dir>`, outside the run's
//   folders: shem/test/run-file.mjs); the summary names that folder beside the part's failures.
// - **Nothing left.** Each suite gets a folder of the run for its own (`SHEM_TEST_BASE`), which must be empty when it
//   ends; Golem's run directory and its servers' (named by their `owner` file) must be gone; and no process that
//   carries the run's id (`SHEM_TEST_ALL_RUN`, inherited by everything it starts) may be left. ^C or SIGTERM stops
//   every part (each tears its own down) and then checks the same.
//
// --only=<part>,...   only these parts: `shem/test`, `shem/properties`, `shem-cluster/e2e`, ..., `shem-golem`,
//                     `shem-machines`, `shem-website`; a part
//                     may name its files: `shem/test=launch+park` (node test/run.mjs's file names)
// --dry-run           check the limits and say what would run, with the budgets; build and run nothing
// --logs=<dir>        keep each part's whole output in <dir> (made if missing)
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, statfsSync, writeFileSync, closeSync, copyFileSync } from "node:fs"
import { availableParallelism, cpus, loadavg, setPriority } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { acquire } from "./shem/test/lock.mjs"
import { connectBudget, serveBudget } from "./shem/test/budget.mjs"
import { remove } from "./shem/test/remove.mjs"

const CODE = dirname(fileURLToPath(import.meta.url))
const RUNNERS = ["shem", "shem-cluster", "shem-cloudflare"]
/** Each runner package's suites (`node test/run.mjs <suite>`), and the npm script that runs each on its own. */
const SUITES = { shem: ["test", "properties"], "shem-cluster": ["test", "properties", "e2e"], "shem-cloudflare": ["test", "properties"] }
const SCRIPT = { test: "npm test", properties: "npm run properties", e2e: "npm run e2e" }
/** The packages whose `npm test` runs as one piece (no runner of files), each asking the shared budget for its weight
 *  (its CPU time over its wall time, measured alone) and its wall time (measured 2026-12-15: machines 2.0 s wall, 1.3 s
 *  CPU; the website 2.2 s wall, 5.5 s CPU). */
const PLAIN = { "shem-machines": { w: 0.65, wall: 2 }, "shem-website": { w: 2.5, wall: 2.2 } }
const GOLEM = "shem-golem"
/** A file's start-up charge (shem/test/budget.mjs): at least each step's `w` cores until its `s` seconds. From the manifests'
 *  measures, alone on a quiet machine: the files that do least are their start-up and little more, 0.1 to 0.2 s of CPU
 *  over 0.3 s (core), 0.3 s over 0.5 s (Cluster), 0.4 s over 0.5 s (core's properties), 0.6 s over 0.5 s (Cloudflare,
 *  workerd's start): up to 1.2 cores for half a second. The half second is doubled: a start-up is slower on a machine
 *  as busy as the budget keeps it. The second step is from files sampled in a combined run's first 120 s: 0.47 to
 *  0.58 cores in their second second, on a mean weight of 0.34 (2026-12-15). */
const START = [{ w: 1.2, s: 1 }, { w: 0.6, s: 2 }]
/** What the run needs of the machine (a floor, checked before anything runs). */
const LIMITS = {
  // (Golem's servers each hold thousands of sockets and files open; Miniflare's workerd holds one per connection)
  openFiles: 65536,
  processesPerUser: 2048,
  // (the runners give each file a block of ports in 20000 to 39999: the ephemeral range must not overlap it)
  portsFirst: 40000,
  // (of the ephemeral range, at most this share in TIME_WAIT when the run starts)
  timeWaitShare: 0.5,
  // (free under /private/tmp, where Golem's ten servers keep their data and logs, and the runs' folders go)
  diskGiB: 40
}
const args = process.argv.slice(2)
const opt = (k) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const say = (line) => console.log(`# test-all: ${line}`)
const secs = (ms) => `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`
const sh = (cmd) => spawnSync("sh", ["-c", cmd], { encoding: "utf8" }).stdout.trim()

// ---- ok names
/** A check's name in an ok line: what comes before its first ": ", if any; with how many times each is said. */
/** A check's name: what an ok line says before its first ": ", less a parenthesized ending, which carries what the
 *  check measured (`timer (718 ms)`, `LO3 ... (taken by another runner 6767 ms after its last renewal)`: two runs of
 *  Cluster's suites on their own differed only there, 2026-12-15). */
const okName = (line) => {
  let name = line.split(": ")[0].trim()
  if (name.endsWith(")")) {
    // (the ending's balanced group, from its last ")" back to the "(" that opens it)
    let depth = 0
    for (let i = name.length - 1; i >= 0; i--) {
      if (name[i] === ")") depth++
      else if (name[i] === "(" && --depth === 0) { if (i > 0) name = name.slice(0, i).trim(); break }
    }
  }
  return name
}
const okNames = (text) => {
  const counts = new Map()
  for (const l of text.split("\n")) {
    const m = /^ok - (.*)$/.exec(l)
    if (m === null) continue
    const name = okName(m[1])
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return counts
}
const namesFile = (pkg) => pkg === GOLEM ? join(CODE, GOLEM, "scripts", "parallel-names.txt") : join(CODE, pkg, "test", "ok-names.txt")
const readNames = (path) => new Map(readFileSync(path, "utf8").split("\n").filter((l) => l !== "" && !l.startsWith("#"))
  .map((l) => { const [c, ...n] = l.split("\t"); return [n.join("\t"), Number(c)] }))
const writeNames = (pkg, names, how) => {
  const lines = [`# The ok names of ${pkg}'s suites run on their own (${how}), each with how many times it is said;`,
    "# code/test-all.mjs checks a combined run against them. Made with node test-all.mjs --names " + pkg + " (in code/).",
    ...[...names].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([n, c]) => `${c}\t${n}`)]
  writeFileSync(namesFile(pkg), `${lines.join("\n")}\n`)
}
const diffNames = (want, got) => {
  const out = []
  for (const [n, c] of want) if ((got.get(n) ?? 0) !== c) out.push(`${n}: ${got.get(n) ?? 0} ok, ${c} on its own`)
  for (const [n, c] of got) if (!want.has(n)) out.push(`${n}: ${c} ok, none on its own`)
  return out
}

// ---- the environment of every part, as it is when the part starts (the locks taken, SHEM_TEST_LOCKS): npm's own
// variables dropped (npm run's npm_config_local_prefix names the directory it was run from, which the lock and
// Golem's scripts read)
const baseEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("npm_")))

/** Run `cmd` in package `pkg` (a shell command), its output to `log`; resolves with its exit code. */
const step = (pkg, cmd, log, env) => new Promise((resolve) => {
  const fd = openSync(log, "a")
  const p = spawn("sh", ["-c", cmd], { cwd: join(CODE, pkg), env: { ...baseEnv(), ...env }, stdio: ["ignore", fd, fd], detached: true })
  closeSync(fd)
  parts.add(p)
  p.on("exit", (code, signal) => { parts.delete(p); resolve(code ?? (signal ? 128 : 1)) })
})
const parts = new Set()
const tail = (path, n = 15) => { try { return readFileSync(path, "utf8").split("\n").filter(Boolean).slice(-n) } catch { return [] } }

// ---- --names: a package's suites on their own, one after the other
if (args[0] === "--names") {
  const pkg = args[1]
  if (![...RUNNERS, GOLEM].includes(pkg)) { console.error(`--names <package>: one of ${[...RUNNERS, GOLEM].join(", ")}`); process.exit(2) }
  setPriority(19)
  const dir = mkdtempSync(join("/tmp", "shem-names-"))
  const log = (k) => join(dir, `${k}.log`)
  const run = async (k, cmd) => {
    say(`${pkg}: ${cmd}`)
    const code = await step(pkg, cmd, log(k), {})
    if (code !== 0) { for (const l of tail(log(k), 30)) console.log(l); say(`${pkg}: ${cmd} exited ${code}: no names written`); remove(dir); process.exit(1) }
  }
  if (pkg === GOLEM) {
    const runs = [["test", "npm test"], ["properties", "npm run properties"], ["delivery", "npm run properties:delivery"], ["restarts", "npm run properties:restarts"]]
    for (const [k, cmd] of runs) await run(k, cmd)
    const r = spawnSync(process.execPath, ["scripts/parallel.mjs", "--names-from", ...runs.map(([k]) => log(k))], { cwd: join(CODE, GOLEM), encoding: "utf8" })
    if (r.status !== 0) { console.log(r.stderr); process.exit(1) }
    writeFileSync(namesFile(GOLEM), r.stdout)
  } else {
    for (const s of SUITES[pkg]) await run(s, SCRIPT[s])
    const all = new Map()
    for (const s of SUITES[pkg]) for (const [n, c] of okNames(readFileSync(log(s), "utf8"))) all.set(n, (all.get(n) ?? 0) + c)
    writeNames(pkg, all, `${SUITES[pkg].map((x) => SCRIPT[x]).join(", then ")}${process.env.SHEM_TEST_WIDTH ? `, SHEM_TEST_WIDTH=${process.env.SHEM_TEST_WIDTH}` : ""}`)
  }
  remove(dir)
  say(`wrote ${namesFile(pkg)} (${readNames(namesFile(pkg)).size} names)`)
  process.exit(0)
}

// ---- the run
const CORES = availableParallelism()
const BUDGET = Number(opt("budget") ?? Math.max(1, Math.round(CORES * 7 / 8)))
const GOLEM_BUDGET = Number(opt("golem") ?? BUDGET)
const only = opt("only")?.split(",").filter(Boolean)
const dry = args.includes("--dry-run")
const logsKept = opt("logs")
const partsWanted = [...RUNNERS.flatMap((p) => SUITES[p].map((s) => `${p}/${s}`)), GOLEM, ...Object.keys(PLAIN)]
const chosen = new Map()   // part -> its files (empty: all)
for (const o of only ?? partsWanted) {
  const [part, files = ""] = o.split("=")
  if (!partsWanted.includes(part)) { console.error(`--only: ${part} is not one of ${partsWanted.join(", ")}`); process.exit(2) }
  chosen.set(part, files.split("+").filter(Boolean))
}
const golemOn = chosen.has(GOLEM)
const problems = []
if (!Number.isInteger(BUDGET) || BUDGET < 1 || BUDGET > CORES) problems.push(`--budget=${BUDGET}: a whole number of cores, at most the machine's ${CORES}`)
if (golemOn && (!Number.isInteger(GOLEM_BUDGET) || GOLEM_BUDGET < 5)) problems.push(`--golem=${GOLEM_BUDGET}: a whole number of cores, at least one Golem server's 5 (shem-golem/scripts/parallel.mjs, HEAVY)`)
if (golemOn && GOLEM_BUDGET > BUDGET) problems.push(`--golem=${GOLEM_BUDGET}: more than the whole budget, ${BUDGET}`)

// (the limits)
const openFiles = Number(sh("ulimit -n")) || 0
const procs = Number(sh("sysctl -n kern.maxprocperuid")) || 0
const portFirst = Number(sh("sysctl -n net.inet.ip.portrange.first")) || 0, portLast = Number(sh("sysctl -n net.inet.ip.portrange.last")) || 0
const timeWait = sh("netstat -an -p tcp").split("\n").filter((l) => l.includes("TIME_WAIT")).length
const disk = (() => { const s = statfsSync("/private/tmp"); return s.bavail * s.bsize / 2 ** 30 })()
if (openFiles < LIMITS.openFiles) problems.push(`open files ${openFiles} (ulimit -n), at least ${LIMITS.openFiles}`)
if (procs < LIMITS.processesPerUser) problems.push(`processes per user ${procs} (kern.maxprocperuid), at least ${LIMITS.processesPerUser}`)
if (portFirst < LIMITS.portsFirst) problems.push(`the ephemeral ports start at ${portFirst} (net.inet.ip.portrange.first), inside the runners' blocks; at least ${LIMITS.portsFirst}`)
if (timeWait > (portLast - portFirst + 1) * LIMITS.timeWaitShare) problems.push(`${timeWait} ports in TIME_WAIT, more than ${LIMITS.timeWaitShare * 100}% of the ephemeral range ${portFirst}-${portLast}`)
if (disk < LIMITS.diskGiB) problems.push(`${disk.toFixed(0)} GiB free under /private/tmp, at least ${LIMITS.diskGiB}`)
// (the dependencies of every package a chosen part runs, and of those its suites type-check against: core's type suites
// compile the providers' sources, Golem's build borrows Cloudflare's esbuild, every provider holds a copy of core. A
// package not installed failed deep in a run, a type suite with "Cannot find module", `npm test` with "tsc: command not
// found"; it is said here, before anything runs)
const NEEDS = { shem: ["shem", "shem-cluster", "shem-cloudflare", GOLEM], "shem-cluster": ["shem-cluster", "shem"], "shem-cloudflare": ["shem-cloudflare", "shem"],
  [GOLEM]: [GOLEM, "shem-cloudflare", "shem"], "shem-machines": ["shem-machines"], "shem-website": ["shem-website"] }
const uninstalled = (pkg) => {
  try {
    const pj = JSON.parse(readFileSync(join(CODE, pkg, "package.json"), "utf8"))
    return Object.keys({ ...pj.dependencies, ...pj.devDependencies }).some((d) => !existsSync(join(CODE, pkg, "node_modules", d, "package.json")))
  } catch { return true }
}
const scriptOf = (pkg) => { try { return JSON.parse(readFileSync(join(CODE, pkg, "package.json"), "utf8")).scripts?.reinstall !== undefined ? "npm run reinstall" : "npm install" } catch { return "npm install" } }
for (const pkg of [...new Set([...chosen.keys()].flatMap((part) => NEEDS[part.split("/")[0]] ?? []))].sort())
  if (uninstalled(pkg)) problems.push(`code/${pkg}: dependencies not installed (${scriptOf(pkg)} there)`)
// (the machine's own load, busy cores over 2 s before anything runs: the budget leaves CORES - BUDGET for it. Sampled
// beside a run's first 120 s, the machine was 30 to 32 cores busy on a budget of 28: the run's processes 24.8 cores,
// its short ones, gone between two looks, 2.6 more (what /usr/bin/time accounted over what was sampled), the rest the
// machine's own, 3.0 idle before the run, fseventsd 1.1 of it, 2026-12-15. The run kept to its budget; a machine whose
// own load is more than the budget leaves is said, as a run beside it is not one to judge by.)
const own = await (async () => {
  const busy = () => cpus().reduce((a, c) => { const t = c.times; return { idle: a.idle + t.idle, all: a.all + t.user + t.nice + t.sys + t.idle + t.irq } }, { idle: 0, all: 0 })
  const a = busy()
  await new Promise((r) => setTimeout(r, 2000))
  const b = busy()
  return CORES * (1 - (b.idle - a.idle) / Math.max(1, b.all - a.all))
})()
say(`cores ${CORES}, budget ${BUDGET}${golemOn ? ` (Golem's run up to ${GOLEM_BUDGET} of it)` : ""}, the machine's own ${own.toFixed(1)} busy, load ${loadavg()[0].toFixed(1)}; open files ${openFiles}, processes per user ${procs}, ephemeral ports ${portFirst}-${portLast} (${timeWait} in TIME_WAIT), ${disk.toFixed(0)} GiB free`)
if (problems.length > 0) { for (const p of problems) console.log(`not ok - test-all: ${p}`); process.exit(1) }
if (own > CORES - BUDGET) say(`warning: the machine's own load, ${own.toFixed(1)} cores, is more than the ${CORES - BUDGET} the budget leaves it: its cores will be oversubscribed, and a run beside such load is not one to judge timings by`)
for (const [part, files] of chosen) say(`${part}${files.length > 0 ? `: ${files.join(", ")}` : ""}`)
if (dry) { say("dry run: nothing built or run"); process.exit(0) }

setPriority(19)
const t0 = Date.now()
const id = `${process.pid}-${t0}`
const runDir = mkdtempSync(join("/tmp", "shem-all-"))
const env = { SHEM_TEST_ALL_RUN: id }
const logOf = (name) => join(runDir, `${name.replace("/", "-")}.log`)
const failures = []
let stopping

// (the locks: each package's, for the whole run; children inherit them, SHEM_TEST_LOCKS)
const pkgs = [...new Set([...chosen.keys()].map((p) => p.split("/")[0]))]
const locked = [...new Set(["shem", ...pkgs.filter((p) => !(p in PLAIN))])]
try { for (const p of locked) acquire(join(CODE, p), "test", "test-all run") }
catch (e) { console.log(`not ok - test-all: ${e.message}`); remove(runDir); process.exit(1) }

const stop = (signal) => {
  if (stopping !== undefined) return
  stopping = signal
  say(`${signal}: stopping every part`)
  // (each part tears its own down on SIGTERM, sent to its process group, the shell that runs it included: a runner
  // kills its files' groups, Golem's run its servers)
  for (const p of parts) try { process.kill(-p.pid, "SIGTERM") } catch {}
}
// (never a stack trace: an error of test-all's own is its failure, said as one; its parts are stopped and its folder
// deleted, as on a signal)
const crash = (e) => {
  console.log(`not ok - test-all: ${e instanceof Error ? e.message : String(e)}`)
  for (const p of parts) try { process.kill(-p.pid, "SIGTERM") } catch {}
  remove(runDir)
  process.exit(1)
}
process.on("uncaughtException", crash)
process.on("unhandledRejection", crash)
process.on("SIGINT", () => stop("SIGINT"))
process.on("SIGTERM", () => stop("SIGTERM"))
process.on("SIGHUP", () => stop("SIGHUP"))

/** A piece run to its end: its verdict said, its failures kept. */
const piece = async (name, pkg, cmd, extra = {}) => {
  const s = Date.now()
  const code = await step(pkg, cmd, logOf(name), { ...env, ...extra })
  const text = existsSync(logOf(name)) ? readFileSync(logOf(name), "utf8") : ""
  const notOk = text.split("\n").filter((l) => l.startsWith("not ok - ") && !l.includes(" # TODO "))
  say(`${name}: ${stopping ? `stopped (${stopping}), ` : ""}exit ${code}, ${secs(Date.now() - s)}`)
  // (where the part's runner kept each failing file's whole output, test/run-file.mjs: named with its failures, so the
  // location is in the summary, not only in the part's log)
  const kept = [...new Set(text.split("\n").filter((l) => l.startsWith("kept: ")))]
  if (code !== 0 && !stopping) {
    failures.push(`${name}: exit ${code}${notOk.length > 0 ? `: ${notOk.length} not ok` : ""}${kept.length > 0 ? ` (${kept.join("; ")})` : ""}`)
    for (const l of notOk.length > 0 ? notOk : tail(logOf(name))) console.log(`#   ${l}`)
    for (const l of kept) console.log(`#   ${l}`)
  }
  return { code, text }
}

// ---- core's build, then the shared budget, Golem's run first (the long pole), Cluster's and Cloudflare's builds, and
// the suites, all asking it
const core = await piece("build-shem", "shem", "npm run build")
const results = new Map()
let broker, built = false
if (core.code === 0 && !stopping) {
  const sock = join(runDir, "budget.sock")
  broker = await serveBudget(sock, BUDGET, START)
  const mine = await connectBudget(sock, () => {}, "test-all")
  let asks = 0
  /** A piece of test-all's own, run once the budget grants it `w` cores. */
  const granted = (w, wall, run) => { const k = asks++; return new Promise((go) => mine.ask(k, Math.min(w, BUDGET), wall, go)).then(run).then((r) => { mine.done(k); return r }) }
  const running = []
  // (Golem's run asks for its builds and each server ahead of every file, `first`, holding up to --golem cores at once)
  if (golemOn) running.push(piece(GOLEM, GOLEM, `node scripts/parallel.mjs --budget=${GOLEM_BUDGET}`, { SHEM_TEST_BROKER: sock }).then((r) => results.set(GOLEM, r)))
  // (Cluster's and Cloudflare's builds: about two cores each, measured 2026-12-15, 20 s side by side)
  const builds = { "shem-cluster": "npm run reinstall && npm run build", "shem-cloudflare": "npm run reinstall && npm run typecheck && npm run build" }
  await Promise.all(RUNNERS.filter((p) => p !== "shem" && pkgs.includes(p)).map((p) => granted(2, 20, () => piece(`build-${p}`, p, builds[p]))))
  built = failures.length === 0 && !stopping
  say(built ? `built in ${secs(Date.now() - t0)}` : "not built: no suite run")
  // (a build failed: Golem's run, already going, is stopped too, its group sent SIGTERM; it tears its own down)
  if (!built && !stopping) for (const p of parts) try { process.kill(-p.pid, "SIGTERM") } catch {}
  if (built) for (const [part, files] of chosen) {
    if (part === GOLEM) continue
    if (part in PLAIN) {
      // (one piece, its weight asked of the shared budget like a runner's file)
      const { w, wall } = PLAIN[part]
      running.push(granted(w, wall, () => piece(part, part, "npm test")).then((r) => results.set(part, r)))
      continue
    }
    const [pkg, suite] = part.split("/")
    const base = join(runDir, part.replace("/", "-"))
    mkdirSync(base)
    running.push(piece(part, pkg, `node test/run.mjs ${suite}${files.map((f) => ` '${f}'`).join("")}`,
      { SHEM_TEST_BROKER: sock, SHEM_TEST_WIDTH: String(BUDGET), SHEM_TEST_BASE: base }).then((r) => results.set(part, r)))
  }
  // (every minute, or every SHEM_TEST_ALL_WATCH_MS: what the budget has granted, and to whom)
  const watch = setInterval(() => { const b = broker.now(); say(`budget: ${b.load}/${BUDGET} granted (${b.running} files and servers: ${Object.entries(b.by).map(([k, v]) => `${k} ${v}`).join(", ")}), ${b.waiting} waiting; load ${loadavg()[0].toFixed(1)}`) }, Number(process.env.SHEM_TEST_ALL_WATCH_MS) || 60_000)
  await Promise.all(running)
  mine.end()
  clearInterval(watch)
  say(`the budget's most at once: ${broker.now().most}/${BUDGET}`)
  await broker.close()
} else say("core not built: nothing run")

// ---- the same checks as on their own
if (built && !stopping && only === undefined) {
  for (const pkg of RUNNERS) {
    const got = new Map()
    for (const s of SUITES[pkg]) for (const [n, c] of okNames(results.get(`${pkg}/${s}`)?.text ?? "")) got.set(n, (got.get(n) ?? 0) + c)
    if (!existsSync(namesFile(pkg))) { failures.push(`${pkg}: no ${namesFile(pkg)} to check its ok names against (node test-all.mjs --names ${pkg})`); continue }
    const diff = diffNames(readNames(namesFile(pkg)), got)
    if (diff.length > 0) failures.push(`${pkg}: its ok names differ from its suites' on their own (${namesFile(pkg)}): ${diff.join("; ")}`)
    else say(`${pkg}: ok names the same as its suites' on their own (${got.size} names)`)
  }
  // (Golem's run checks its own against scripts/parallel-names.txt, and fails if they differ)
  const g = results.get(GOLEM)?.text ?? ""
  if (!/^# parallel: ok names: the same as a sequential run's/m.test(g)) failures.push(`${GOLEM}: its run did not say its ok names were a sequential run's`)
  else say(`${GOLEM}: ok names the same as a sequential run's (its own check)`)
}

// ---- nothing left
const left = []
for (const name of existsSync(runDir) ? readdirSync(runDir) : []) {
  const p = join(runDir, name)
  if (name.endsWith(".log") || name === "budget.sock") continue
  let inside = []
  try { inside = readdirSync(p) } catch (e) { left.push(`${p}: unreadable (${e.code ?? e.message})`); continue }
  if (inside.length > 0) left.push(`${p}: ${inside.slice(0, 5).join(", ")}`)
}
const golemRun = /^# parallel: run (\/\S+)/m.exec(results.get(GOLEM)?.text ?? (existsSync(logOf(GOLEM)) ? readFileSync(logOf(GOLEM), "utf8") : ""))?.[1]
if (golemRun !== undefined) {
  if (existsSync(golemRun)) left.push(`Golem's run directory ${golemRun}`)
  for (const n of readdirSync("/private/tmp").filter((n) => n.startsWith("shem-golem-server-"))) {
    let owner
    try { owner = readFileSync(join("/private/tmp", n, "owner"), "utf8") } catch {}
    if (owner === golemRun) left.push(`Golem's server directory /private/tmp/${n}`)
  }
}
const procs2 = spawnSync("ps", ["-A", "-E", "-ww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 1 << 28 }).stdout.split("\n")
  .filter((l) => l.includes(`SHEM_TEST_ALL_RUN=${id}`)).map((l) => l.trim()).filter((l) => Number(l.split(" ")[0]) !== process.pid && !/^\d+ ps /.test(l))
for (const l of procs2) { left.push(`process ${l.slice(0, 160)}`); try { process.kill(Number(l.split(" ")[0]), "SIGKILL") } catch {} }

if (logsKept !== undefined) {
  mkdirSync(logsKept, { recursive: true })
  for (const n of readdirSync(runDir).filter((n) => n.endsWith(".log"))) copyFileSync(join(runDir, n), join(logsKept, n))
  say(`logs kept in ${logsKept}`)
}
{
  const gone = remove(runDir)
  if (gone.locked.length > 0) left.push(`${gone.locked.length} folder(s) without their owner's write permission, unlocked to delete them: ${gone.locked.slice(0, 5).join(", ")}`)
  if (gone.error !== undefined) left.push(`its folder ${runDir}, which could not be deleted (${gone.error})`)
}
if (left.length > 0) failures.push(`left: ${left.join("; ")}`)
const wall = secs(Date.now() - t0)
if (stopping) { say(`stopped (${stopping}) after ${wall}; ${left.length === 0 ? "nothing left" : `left: ${left.join("; ")}`}`); process.exit(left.length === 0 ? 130 : 1) }
if (failures.length > 0) { say(`${failures.length} failure(s), ${wall}:`); for (const f of failures) console.log(`not ok - ${f}`); process.exit(1) }
say(`every part passed, ${wall}`)
process.exit(0)
