// The runner of a package's test files (test/run.mjs here, in shem-cluster and in shem-cloudflare): it runs a suite's
// files side by side, each in resources of its own, and checks each against the package's manifest
// (test/manifest.json).
//
// - **Side by side, under a CPU budget.** `SHEM_TEST_WIDTH` (default: seven eighths of the machine's cores, 28 on 32)
//   is a budget of cores. Each file weighs what it was measured to use, its CPU time over its wall time (at least a
//   quarter of a core, at most the whole budget): a timer-bound file that mostly waits weighs little, so many overlap;
//   a type check weighs a core or more. Files start longest first (by their measured wall time), each as soon as it
//   fits. `SHEM_TEST_WIDTH=1` runs them one at a time in the suite's own order, printing each as it comes.
// - **The liveness phase.** A file the manifest marks `"phase": "liveness"` (one whose verdict is judged by a storage
//   probe, shem-cluster's test/gates.ts) starts only once every other file of the run has ended, and those files run
//   together under a budget of at most `LIVENESS_WIDTH` cores (4): the rest of the suite beside them saturated their
//   storage (ticket 455, decision 1072). At width 1 they run last, in their own order.
// - **Resources of its own.** Each file gets its own `TMPDIR` and `SHEM_PROPERTY_SCRATCH` (short paths, so a Unix
//   socket's stays under macOS's 104 bytes), which must be empty when it ends: a file deletes what it makes, or fails.
//   A folder it left without its owner's write permission fails it too; the runner restores the permission to
//   delete it (test/remove.mjs), so what one file leaves never stops the run.
//   A folder a failing file kept as its evidence (`keepTemp`, test/temp.ts: its path written to `SHEM_KEPT_LIST`) is
//   not left behind: the runner moves it, whole, beside the file's kept output (below), and names where. A file that
//   passes keeps nothing: one that kept a folder fails (ticket 515: the runner deleted what a file kept, and said it left).
//   (That covers all it makes: it makes its folders with `os.tmpdir()`, read from TMPDIR at each call, and its children
//   inherit TMPDIR; no file names a temporary path of its own. The machine's own folder is not checked: what is new
//   there is another run's.)
//   Each file gets a block of 20 TCP ports of its own in 20000 to 40000 (`SHEM_TEST_PORTS=<first>-<last>`), claimed
//   across every runner on the machine (a claim file per block); a file that listens uses only its block, and fails
//   if a port there is busy. `CLOUDFLARE_CF_FETCH_ENABLED=false`: Miniflare neither fetches nor rewrites its `cf.json`.
// - **Every failure.** Every file runs; each that fails, hangs, prints a number of `ok - ` lines other than its
//   manifest's (`oks`: a file that runs nothing fails), leaves files behind, or leaves a `bin/shem.mjs` process running
//   (a `shem serve` it did not stop: test/children.ts stops them) is reported, and the run fails. A
//   property suite's check of a known bug prints `not ok - ... # TODO`: it counts towards `oks` and is no failure.
// - **Hangs.** A file that prints nothing for longer than its deadline (the manifest's `deadline`, seconds: about
//   three times its longest silence measured alone, then 1.7 times that for a loaded machine; stretched by the
//   highest load over the cores seen while it ran, when that is above 1: starved of CPU, it is slow) is hung: the runner
//   names it, shows its last lines and what keeps it alive (test/hang-report.mjs, preloaded into the file, answers
//   SIGUSR2; no answer means its event loop is blocked), and kills its process group (it runs in a group of its own:
//   a Miniflare's workerd, a spawned runner, all go). Only that file: the others run on. ^C, or the runner's own exit,
//   kills every file's group.
// - **Output.** A file's output goes to a file the runner reads, not a pipe (a pipe's last lines can be lost when a
//   test ends with process.exit, which macOS does not wait for), and is printed whole, as one block, when it ends.
// - **The package's lock** (test/lock.mjs) is held for the run: another run of the package's suites, its build or its
//   reinstall fails loudly meanwhile.
// - **Shards.** A property file the manifest marks `shardable` runs as `n` processes at once, `n` its measured wall
//   time over `SHEM_TEST_SHARD_SECONDS` (default 120) rounded up, so none runs much longer. Each shard generates the
//   file's whole list of cases and runs its share (test/properties/shards.ts: `SHEM_SHARD=k/n`), prints no verdict of
//   its own, and writes a record; the runner merges the records and fails unless every shard passed and wrote one,
//   their case lists agree (with each other, and with the whole run's count and hash in the manifest, `cases` and
//   `hash`), the cases run partition the list, and the union of what they saw covers every declared shape. It then
//   prints the merged verdicts as the file run whole prints them, and counts their `ok` lines against `oks`. At width
//   1 a file runs whole.
//
//   SHEM_TEST_WIDTH=<cores>     the CPU budget (1: one file at a time, in order, printed as it runs)
//   SHEM_TEST_BASE=<dir>        make the run's folders (each file's TMPDIR, ...) in <dir>, not the machine's TMPDIR
//   SHEM_TEST_BROKER=<socket>   take the budget from a broker shared with other runners (test/budget.mjs, served by
//                               code/test-all.mjs; SHEM_TEST_WIDTH is then the broker's budget, for weights)
//   SHEM_TEST_COPIES=<n>        run every file n times at once (each copy in its own resources), to check isolation
//   SHEM_TEST_MEASURE=1         rewrite the manifest's measured wall and CPU times (and `kind`) from this run's
//                               passing files, and an `oks` the manifest lacks
//   SHEM_RUN_TIMES=1            also print each file's wall and CPU time and its longest silence
//   SHEM_RUN_SILENT_MS=<ms>     one hang deadline for every file, in place of the manifest's
//   SHEM_TEST_SHARDS=<n>        run every shardable file as n shards (1: whole), in place of the manifest's wall time
//   SHEM_TEST_SHARD_SECONDS=<s> the wall time a shard aims at (default 120)
//   SHEM_TEST_DROP_SHARD=<k>    do not run shard k of a sharded file (to show the merge fails a missing shard)
import { spawn, spawnSync } from "node:child_process"
import { appendFileSync, closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync,
  renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { availableParallelism, homedir, loadavg, tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { connectBudget } from "./budget.mjs"
import { remove } from "./remove.mjs"
import { acquire } from "./lock.mjs"

/** The merge of a file's shards (test/properties/shards.ts, built into core's dist/). */
const mergeShards = async (records, cases) => (await import(new URL("../dist/test/properties/shards.js", import.meta.url).href)).merge(records, cases)

const hangReport = new URL("./hang-report.mjs", import.meta.url).href
/** A test hook, never set in a real run (test/hang-race-check.mjs): a file's path. A hung file's wait for its report
 *  then takes no look until the file has ended and been finished, and says each look it takes after in that file. */
const holdWaitForTesting = process.env.SHEM_RUN_HOLD_WAIT_FOR_TESTING || undefined
const TAIL = 30
const PORTS = { first: 20000, last: 39999, size: 20 }
/** The liveness phase's budget (cores): the nine probed files of shem-cluster together at widths 2 and 4 gave an
 *  expected wait of at most 0.9 s a commit, where the whole suite beside them gave 16 to 34 s (ticket 455). */
export const LIVENESS_WIDTH = 4

/** The CPU budget: `SHEM_TEST_WIDTH`, or seven eighths of the cores. */
export const width = () => Number(process.env.SHEM_TEST_WIDTH ?? 0) || Math.max(1, Math.round(availableParallelism() * 7 / 8))

// ---------------------------------------------------------------- ports

const realTmp = tmpdir()
const blocks = join(realTmp, "shem-port-blocks")
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === "EPERM" } }
/** Claim a free block of ports (a claim file of this process; one whose process has died is free again). */
const claimPorts = () => {
  mkdirSync(blocks, { recursive: true })
  const count = Math.floor((PORTS.last - PORTS.first + 1) / PORTS.size)
  const start = Math.floor(Math.random() * count)
  for (let i = 0; i < count; i++) {
    const k = (start + i) % count
    const claim = join(blocks, String(k))
    try { writeFileSync(claim, String(process.pid), { flag: "wx" }) }
    catch (e) {
      if (e.code !== "EEXIST") throw e
      const pid = Number(readFileSync(claim, "utf8"))
      if (pid > 0 && alive(pid)) continue
      try { unlinkSync(claim) } catch {}
      try { writeFileSync(claim, String(process.pid), { flag: "wx" }) } catch { continue }
    }
    const first = PORTS.first + k * PORTS.size
    return { range: `${first}-${first + PORTS.size - 1}`, release: () => { try { unlinkSync(claim) } catch {} } }
  }
  throw new Error(`every block of ports in ${PORTS.first}-${PORTS.last} is claimed (${blocks})`)
}

// ---------------------------------------------------------------- CPU

/** CPU seconds by process group, from `ps` (each process's own time; a process that has ended drops out). */
const groups = () => {
  const r = spawnSync("ps", ["-A", "-o", "pgid=,pid=,time="], { encoding: "utf8" })
  const by = new Map()
  for (const line of (r.stdout ?? "").split("\n")) {
    const [pgid, pid, time] = line.trim().split(/\s+/)
    if (time === undefined) continue
    const parts = time.replace(/^\d+-/, "").split(":").map(Number)
    const seconds = parts.reduce((s, p) => s * 60 + p, 0)
    const g = by.get(Number(pgid)) ?? []
    g.push({ pid: Number(pid), seconds })
    by.set(Number(pgid), g)
  }
  return by
}

// ---------------------------------------------------------------- one file

const listAll = (dir) => {
  const out = []
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { out.push(join(d, e.name)); if (e.isDirectory()) walk(join(d, e.name)) } }
  try { walk(dir) } catch {}
  return out
}

/** The `bin/shem.mjs` processes still alive (not zombies) in process group `pgid`: a `shem serve` or `shem dev` a file
 *  started and left running when it ended. */
const shemsIn = (pgid) => {
  const r = spawnSync("ps", ["-A", "-o", "pgid=,pid=,stat=,command="], { encoding: "utf8" })
  return (r.stdout ?? "").split("\n").map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter((m) => m !== null)
    .filter(([, g, , stat, command]) => Number(g) === pgid && !stat.startsWith("Z") && command.includes("bin/shem.mjs"))
    .map(([, , pid, , command]) => `${pid} ${command.replace(/^.*?bin\/shem\.mjs/, "bin/shem.mjs")}`)
}

/** The environment without Node's compile cache settings: a test process is given only the runner's
 *  (`compileCacheOf`, off), never one the runner inherited. */
const withoutCompileCache = (env) => { const { NODE_COMPILE_CACHE: _a, NODE_DISABLE_COMPILE_CACHE: _b, ...rest } = env; return rest }
/**
 * Node's compile cache for a run's test processes (ticket 152, decision 773): off. One folder on the machine for every
 * run, as before, grew to 10 GB in 525,420 files: each process of a freshly built tree wrote its entries there as it
 * exited, and under two suites' load those writes (`rename`, `pwritev` in Node's exit, `CompileCacheHandler::Persist`)
 * held processes past their end for minutes, reported hung. Measured on Cluster's suite: off, 527 s and 21 failures,
 * one hung; a cache of the run's own, 799 s and 87 failures, 81 hung (every process of its first wave writing a cold
 * cache as it exits); one per worktree, 79 hung cold, then 637 s and 26 failures warm. 48 processes importing Cluster
 * at once exit in 13 ms (median) with it off, 18 ms with a warm cache, 109 s with a cold one, and start faster off
 * (1.5 s against 2.2 s). (TypeScript's compiler turns the cache on in its temporary folder unless it is off, so it is
 * turned off, not left unset.)
 */
export const compileCacheOf = () => ({ NODE_DISABLE_COMPILE_CACHE: "1" })
/** Start one file; `done` gets `{ result: "passed" | "failed" | "hung", output, seconds, silent, cpu, left, leaked }`. */
const start = ({ cwd, node, file, env, silentMs, name, dir, live, ports, cache }, done) => {
  const tmp = join(dir, "t"), scratch = join(dir, "s"), log = join(dir, "out"), cpuFile = join(dir, "cpu"), recordFile = join(dir, "record.json")
  // (the folders the file kept as evidence, one path a line, written by `keepTemp`: outside TMPDIR, so not left)
  const keptList = join(dir, "kept")
  mkdirSync(tmp); mkdirSync(scratch)
  const out = openSync(log, "w")
  const child = spawn(process.execPath, ["--import", hangReport, ...node, file], {
    cwd, stdio: ["ignore", out, out], detached: true,
    // (Node's compile cache, `cache`: off, never one a process shares with another run, `compileCacheOf`)
    env: { ...withoutCompileCache(process.env), CLOUDFLARE_CF_FETCH_ENABLED: "false", ...cache,
      ...env, TMPDIR: tmp, SHEM_PROPERTY_SCRATCH: scratch,
      SHEM_TEST_PORTS: ports, SHEM_RUN_CPU: cpuFile, SHEM_RUN_PARENT: String(process.pid), SHEM_SHARD_RECORD: recordFile,
      SHEM_KEPT_LIST: keptList }
  })
  closeSync(out)
  const into = openSync(log, "r")
  const buffer = Buffer.alloc(1 << 16)
  let offset = 0, partial = "", lines = [], output = "", others = 0
  const started = Date.now()
  let heard = started, longest = 0, exited = null, hung = false, starved = 0
  // (the file's output, closed once it has ended: nothing reads it after, and the wait for a hung file's report ends
  // with it. Before, a hung file that ended on its own between the wait's looks had its output closed by `finish`, and
  // the wait's next look read the closed descriptor: the runner died with EBADF, every other file's verdict lost, or
  // read another file's output from a reused one: ticket 105)
  let closed = false, wait
  const read = () => {
    if (closed) return
    let n, any = false
    // (the hook says a read of the closed output: its descriptor may be another file's by then, read without error)
    if (closed && holdWaitForTesting !== undefined) appendFileSync(holdWaitForTesting, "a read of the file's closed output\n")
    while ((n = readSync(into, buffer, 0, buffer.length, offset)) > 0) {
      offset += n; any = true
      const text = buffer.subarray(0, n).toString()
      if (live) process.stdout.write(text)
      output += text
      const parts = (partial + text).split("\n")
      partial = parts.pop()
      lines.push(...parts)
      if (lines.length > TAIL) lines = lines.slice(-TAIL)
    }
    if (any) { const now = Date.now(); longest = Math.max(longest, now - heard); heard = now }
  }
  const job = {
    pid: child.pid,
    /** (called with every `ps` sample: the CPU time of the processes it started, its own read at its exit) */
    sample: (by) => { const g = by.get(child.pid); if (g) others = Math.max(others, g.filter((p) => p.pid !== child.pid).reduce((s, p) => s + p.seconds, 0)) },
    kill: () => { try { process.kill(-child.pid, "SIGKILL") } catch {} }
  }
  const say = (text) => { if (live) process.stdout.write(text); else output += text }
  const finish = (result) => {
    clearInterval(tick)
    clearInterval(wait)
    read()
    closed = true
    closeSync(into)
    // (the hook says the file was finished, the latch test/hang-race-check.mjs's other file holds on, so the runner
    // is still running when a wait left running would look: ticket 583)
    if (holdWaitForTesting !== undefined) appendFileSync(holdWaitForTesting, `finished ${name}\n`)
    const seconds = (Date.now() - started) / 1000
    const silent = Math.max(longest, Date.now() - heard) / 1000
    let own = 0
    try { const u = JSON.parse(readFileSync(cpuFile, "utf8")); own = (u.user + u.system) / 1e6 } catch {}
    // (each folder it kept, still there, inside its TMPDIR or scratch: what is in one is not left behind)
    let kept = []
    try { kept = [...new Set(readFileSync(keptList, "utf8").split("\n").filter((p) => p !== ""))] } catch {}
    kept = kept.filter((p) => (p.startsWith(`${tmp}/`) || p.startsWith(`${scratch}/`)) && existsSync(p))
    const inKept = (p) => kept.some((k) => p === k || p.startsWith(`${k}/`))
    const left = [...listAll(tmp), ...listAll(scratch)].filter((p) => !inKept(p))
    let record
    try { record = JSON.parse(readFileSync(recordFile, "utf8")) } catch {}
    done({ result, output, seconds, silent, cpu: own + others, left, kept, leaked, record })
  }
  child.on("exit", (code) => { exited = { code } })
  /** Whether a process of its group is still there (a zombie whose parent has gone counts until it is reaped). */
  const groupThere = () => { try { process.kill(-child.pid, 0); return true } catch (e) { return e.code === "EPERM" } }
  let gone = false, checked = false, leaked = []
  const tick = setInterval(() => {
    read()
    if (exited) {
      // (its own exit, or killed: either way the rest of its group goes with it, and its folders are judged once the
      // group has gone: a process SIGKILLed is not gone the moment kill() returns, and one still running could add to
      // a folder as it is judged or deleted)
      if (!gone) {
        // (before its group is killed: a `shem` it started that outlived it is a leak, even though the kill ends it)
        if (!checked) { checked = true; if (!hung) leaked = shemsIn(child.pid) }
        job.kill()
        if (groupThere()) return
        gone = true
      }
      return finish(hung ? "hung" : exited.code === 0 ? "passed" : "failed")
    }
    // (the deadline stretched by how oversubscribed the machine has been while the file ran: the highest 1-minute load
    // over the cores, at least 1. A CPU-starved file runs at about that fraction of its speed; one that has stopped is
    // hung still, only later. At a load of 96 on 32 cores, CPU-heavy Cloudflare files measured at 36 s alone, slowed
    // 3 to 6 times, passed their fixed 204 s)
    starved = Math.max(starved, loadavg()[0] / availableParallelism())
    const deadline = silentMs * Math.max(1, starved)
    if (hung || Date.now() - heard <= deadline) return
    hung = true
    const silent = ((Date.now() - heard) / 1000).toFixed(0)
    // (asked what keeps it alive; its answer is a line it prints, read within 3 s, or none: its loop is blocked)
    try { process.kill(child.pid, "SIGUSR2") } catch {}
    const askedAt = Date.now()
    wait = setInterval(() => {
      // (SHEM_RUN_HOLD_WAIT_FOR_TESTING: no look while the file's output is open, so its first comes after the file
      // has ended and been finished, the order a file ending between two looks gives: test/hang-race-check.mjs)
      if (holdWaitForTesting !== undefined) { if (!closed) return; appendFileSync(holdWaitForTesting, "a look after the file was finished\n") }
      read()
      const answer = lines.find((l) => l.startsWith("[hang-report]"))
      if (!answer && !exited && Date.now() - askedAt < 3000) return
      clearInterval(wait)
      say(`\n[run] HUNG: ${name} printed nothing for ${silent} s (deadline ${silentMs / 1000} s${starved > 1 ? `, ${(deadline / 1000).toFixed(0)} s at a load of ${starved.toFixed(1)} times the cores` : ""})\n`)
      say(`[run] its last ${lines.length} lines:\n${lines.map((l) => `[run]   ${l}`).join("\n")}\n`)
      say(`[run] ${answer ? answer.replace("[hang-report] ", "") : "open handles: no answer (its event loop is blocked)"}\n`)
      say(`[run] killing it and every process it started\n`)
      job.kill()
    }, 100)
  }, 250)
  return job
}

// ---------------------------------------------------------------- a suite

/** A step: `{ name, file, node?, env? }`, `file` relative to `root`; `name` is its key in the manifest. */
const okLines = (output) => {
  const lines = output.split("\n")
  const marked = lines.filter((l) => l.startsWith("not ok - ") && l.includes(" # TODO ")).length
  return { passed: lines.filter((l) => l.startsWith("ok - ")).length + marked, marked }
}

/** Run `steps` of `suite` (in their order: the one-at-a-time order) from package directory `root`, checking each
 *  against `<root>/test/manifest.json`; prints a summary and exits 0 if every file passed, else 1. */
export const runSuite = async ({ root, suite, steps }) => {
  const manifestFile = join(root, "test", "manifest.json")
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"))
  const entries = manifest[suite] ??= {}
  const listed = Object.keys(entries)   // (the suite's order, kept when its measured files are written back)
  const measuring = process.env.SHEM_TEST_MEASURE === "1"
  const budget = width()
  const copies = Math.max(1, Number(process.env.SHEM_TEST_COPIES ?? 1) || 1)
  const failures = []
  // (every file must be in the manifest, with what it prints: one that is not fails before anything runs)
  for (const s of steps) {
    const m = entries[s.name]
    if (!measuring && (m === undefined || typeof m.oks !== "number"))
      failures.push(`${s.name}: not in ${manifestFile} (its \`oks\`); measure it with SHEM_TEST_MEASURE=1`)
  }
  if (failures.length > 0) { for (const f of failures) console.log(`not ok - ${f}`); process.exit(1) }

  try { acquire(root, "test", `${suite} suite`) }
  catch (e) { console.log(`[run] ${e.message}`); process.exit(1) }

  // (under SHEM_TEST_BASE if given: code/test-all.mjs gives each suite a folder of its run, checked empty at its end)
  const base = mkdtempSync(join(process.env.SHEM_TEST_BASE || (realTmp.length > 48 ? "/tmp" : realTmp), "shem-run-"))
  const startedAt = Date.now()
  // (every failing file's whole output, kept on disk past the run, so a not-ok block a filtered or cut console loses is
  // still there: one folder per run, made at the first failure, named in the summary. Kept outside every temporary
  // folder (`SHEM_TEST_FAILURES`, else ~/.shem-test-failures): a harness that points TMPDIR at a run folder of its own
  // and fails on what is left there, as this runner fails a file on what it leaves, sees nothing of it.)
  let keptDir
  const keptRoot = () => {
    const root = process.env.SHEM_TEST_FAILURES || join(homedir(), ".shem-test-failures")
    mkdirSync(root, { recursive: true })
    keptDir ??= mkdtempSync(join(root, `${suite}-${new Date().toISOString().replace(/[:.]/g, "-")}-`))
    return keptDir
  }
  const keep = (label, output) => {
    try {
      const file = join(keptRoot(), `${label.replace(/[^A-Za-z0-9._-]+/g, "_")}.log`)
      writeFileSync(file, output, { flag: "a" })
      return file
    } catch { return undefined }
  }
  // (a folder a file kept, moved whole beside its output, `<label>-folders/<its name>`, before its TMPDIR is deleted:
  // where it went, or undefined if it could not be kept. Across file systems, copied, the original deleted with the rest)
  const keepFolder = (label, from) => {
    try {
      const to = join(keptRoot(), `${label.replace(/[^A-Za-z0-9._-]+/g, "_")}-folders`, basename(from))
      mkdirSync(dirname(to), { recursive: true })
      try { renameSync(from, to) } catch { cpSync(from, to, { recursive: true }) }
      return to
    } catch { return undefined }
  }
  // (how many shards a file runs as: its measured wall time over the time a shard aims at, if the manifest marks it
  // shardable; at width 1, whole)
  const shardSeconds = Number(process.env.SHEM_TEST_SHARD_SECONDS ?? 0) || 120
  const shardsOf = (s) => {
    const m = entries[s.name]
    if (budget <= 1 || m?.shardable !== true) return 1
    const forced = Number(process.env.SHEM_TEST_SHARDS ?? 0)
    return forced >= 1 ? Math.floor(forced) : Math.max(1, Math.ceil((m.wall ?? 0) / shardSeconds))
  }
  const dropped = process.env.SHEM_TEST_DROP_SHARD === undefined || process.env.SHEM_TEST_DROP_SHARD === "" ? -1 : Number(process.env.SHEM_TEST_DROP_SHARD)
  const wall = (s) => (entries[s.name]?.wall ?? 60) / (s.shard?.n ?? 1)
  const weight = (s) => { const m = entries[s.name]; return Math.min(budget, Math.max(0.25, m?.wall > 0 ? (m.cpu ?? m.wall) / m.wall : 1)) }
  const queue = []
  /** A sharded file's shards, by file and copy: each shard's result as it ends, merged once all have. */
  const sharding = new Map()
  for (const s of steps) for (let c = 1; c <= copies; c++) {
    const label = copies > 1 ? `${s.name} (copy ${c})` : s.name
    const shards = shardsOf(s)
    if (shards === 1) { queue.push({ ...s, copy: c, label }); continue }
    const group = { name: s.name, label, copy: c, n: shards, results: new Array(shards).fill(undefined), pending: shards }
    sharding.set(`${s.name}\u0000${c}`, group)
    for (let k = 0; k < shards; k++) {
      if (k === dropped) { group.results[k] = { dropped: true }; group.pending--; continue }
      queue.push({ ...s, copy: c, label: `${label} [shard ${k}/${shards}]`, shard: { k, n: shards, group } })
    }
  }
  if (budget > 1) queue.sort((a, b) => wall(b) - wall(a))
  const live = budget <= 1 && copies === 1
  const running = new Map()
  let load = 0, n = 0, total = 0, todo = 0, files = 0
  const measured = new Map()

  const killAll = () => { for (const j of running.values()) j.job.kill() }
  const cleanup = () => { killAll(); for (const j of running.values()) j.ports.release(); remove(base) }
  process.on("SIGINT", () => { cleanup(); process.exit(130) })
  process.on("SIGTERM", () => { cleanup(); process.exit(143) })
  process.on("exit", killAll)
  // (never a stack trace: an error of the runner's own is the suite's failure, said as one, its files stopped and
  // its folders deleted)
  const crash = (e) => { console.log(`not ok - ${suite}: the runner failed: ${e instanceof Error ? e.message : String(e)}`); cleanup(); process.exit(1) }
  process.on("uncaughtException", crash)
  process.on("unhandledRejection", crash)

  const merging = []
  /** A sharded file's records merged: its verdicts printed as the whole file prints them, and checked. */
  const mergeGroup = async (g) => {
    const m = entries[g.name] ?? {}
    const records = g.results.map((x) => x?.record)
    const problems = []
    g.results.forEach((x, k) => {
      if (x?.dropped) problems.push(`shard ${k}/${g.n} was not run (SHEM_TEST_DROP_SHARD)`)
      else if (x?.failed) problems.push(`shard ${k}/${g.n} failed`)
    })
    let lines = []
    try {
      const merged = await mergeShards(records, records[0]?.seed === "shem" || records.every((x) => x === undefined) ? m.cases : undefined)
      lines = merged.lines
      problems.push(...merged.problems)
      const first = records.find((x) => x !== undefined)
      if (first !== undefined && first.seed === "shem" && typeof m.hash === "string" && first.hash !== m.hash) problems.push(`the shards' case list (hash ${first.hash}) is not the whole run's (the manifest's hash ${m.hash})`)
    } catch (e) { problems.push(`its shards could not be merged: ${e instanceof Error ? e.message : String(e)}`) }
    const text = lines.join("\n")
    const own = okLines(text)
    const shardsOk = g.results.reduce((n, x) => n + (x?.passed ?? 0), 0), shardsMarked = g.results.reduce((n, x) => n + (x?.marked ?? 0), 0)
    const passed = own.passed + shardsOk, marked = own.marked + shardsMarked
    total += passed - marked
    todo += marked
    if (typeof m.oks === "number" && passed !== m.oks) problems.push(`${passed} passed (its shards' verdicts merged), the manifest says ${m.oks}`)
    const verdict = problems.length === 0 ? "passed" : `FAILED: ${problems.join("; ")}`
    const ran = g.results.map((x, k) => x?.dropped ? `${k}: not run` : `${k}: ${x?.record?.ran?.length ?? "?"} cases, ${x?.seconds?.toFixed(1) ?? "?"} s`).join("; ")
    process.stdout.write(`[run] ---- ${g.label}: its ${g.n} shards merged (${ran}) ----\n${text === "" ? "" : `${text}\n`}[run] ---- ${g.label}: ${verdict} ----\n`)
    for (const p of problems) { failures.push(`${g.label}: ${p}`); console.log(`not ok - ${g.label}: ${p}`) }
  }

  // (a budget shared with other runners, served by code/test-all.mjs: its path in SHEM_TEST_BROKER)
  let broker
  if (process.env.SHEM_TEST_BROKER) {
    try { broker = await connectBudget(process.env.SHEM_TEST_BROKER, () => { console.log(`not ok - ${suite}: the shared budget (${process.env.SHEM_TEST_BROKER}) went away`); cleanup(); process.exit(1) }, `${root.split("/").pop()}/${suite}`) }
    catch (e) { console.log(`not ok - ${suite}: no shared budget at ${process.env.SHEM_TEST_BROKER}: ${e.message}`); cleanup(); process.exit(1) }
  }
  const sampler = setInterval(() => { const by = groups(); for (const j of running.values()) j.job.sample(by) }, 2000)

  await new Promise((all) => {
    /** Start file `s`, of weight `w`; `after` once it has ended. */
    const launch = (s, w, after) => {
      load += w
      const id = n++
      const dir = join(base, String(id))
      mkdirSync(dir)
      const ports = claimPorts()
      const [path, variant] = s.file.split(":")
      const silentMs = Number(process.env.SHEM_RUN_SILENT_MS ?? 0) || (entries[s.name]?.deadline ?? 204) * 1000
      const job = start({ cwd: root, node: s.node ?? [], file: path, env: { ...(variant === "fast" ? { SHEM_PROPERTY_FAST: "1" } : {}), ...(s.env ?? {}), ...(s.shard ? { SHEM_SHARD: `${s.shard.k}/${s.shard.n}` } : {}) },
        silentMs, name: s.label, dir, live, ports: ports.range, cache: compileCacheOf() }, (r) => {
        running.delete(id)
        load -= w
        ports.release()
        files++
        const problems = []
        const { passed, marked } = okLines(r.output)
        const expected = entries[s.name]?.oks
        if (!s.shard) { total += passed - marked; todo += marked }
        if (r.result === "hung") problems.push("hung")
        else if (r.result !== "passed") problems.push("exited with an error")
        // (a shard's `ok` lines are counted with its file's merged verdicts, once all its shards have ended)
        else if (!s.shard && typeof expected === "number" && passed !== expected) problems.push(`${passed} passed, the manifest says ${expected}`)
        // (a file run whole that keeps a record: its case list is the one the manifest measured)
        if (!s.shard && entries[s.name]?.shardable === true && r.record !== undefined && r.result === "passed" && r.record.seed === "shem" && !measuring) {
          const m = entries[s.name] ?? {}
          if (typeof m.cases === "number" && (r.record.count !== m.cases || r.record.hash !== m.hash))
            problems.push(`it generated ${r.record.count} cases (hash ${r.record.hash}), the manifest says ${m.cases} (hash ${m.hash})`)
        }
        if (r.leaked.length > 0) problems.push(`left ${r.leaked.length} bin/shem.mjs process${r.leaked.length === 1 ? "" : "es"} running (it must stop every server it starts, on every exit path: test/children.ts): ${r.leaked.slice(0, 3).join("; ")}; killed`)
        // (a file that passed keeps nothing: a folder it kept is a check's evidence, so a passing file that keeps one fails)
        if (r.kept.length > 0 && problems.length === 0) problems.push(`kept ${r.kept.length} folder${r.kept.length === 1 ? "" : "s"} though it passed (a file keeps a folder only when a check fails): ${r.kept.slice(0, 5).map((p) => p.slice(dir.length + 1)).join(", ")}`)
        const movedNotes = r.kept.map((from) => { const to = keepFolder(s.label, from); return to === undefined ? `[run] the folder it kept, ${from}, could not be kept` : `[run] the folder it kept, ${from}, is kept at ${to}` })
        if (r.left.length > 0) problems.push(`left ${r.left.length} file${r.left.length === 1 ? "" : "s"} in its TMPDIR or SHEM_PROPERTY_SCRATCH (it must delete what it makes): ${r.left.slice(0, 5).map((p) => p.slice(dir.length + 1)).join(", ")}${r.left.length > 5 ? ", ..." : ""}`)
        const gone = remove(dir)
        if (gone.locked.length > 0) problems.push(`left ${gone.locked.length} folder${gone.locked.length === 1 ? "" : "s"} without its owner's write permission (it must restore what it changes, even when a case fails): ${gone.locked.slice(0, 5).map((p) => p.slice(dir.length + 1)).join(", ")}${gone.locked.length > 5 ? ", ..." : ""}; unlocked and deleted`)
        if (gone.error !== undefined) problems.push(`its folders could not be deleted (${gone.error})`)
        const verdict = problems.length === 0 ? "passed" : `FAILED: ${problems.join("; ")}`
        const times = `${r.seconds.toFixed(1)} s, CPU ${r.cpu.toFixed(1)} s, longest silence ${r.silent.toFixed(1)} s`
        if (live) {
          if (process.env.SHEM_RUN_TIMES) process.stdout.write(`[run] ${s.label}: ${times}\n`)
        } else {
          const body = (r.output.endsWith("\n") || r.output === "" ? r.output : `${r.output}\n`) + movedNotes.map((n) => `${n}\n`).join("")
          process.stdout.write(`[run] ---- ${s.label} ----\n${body}[run] ---- ${s.label}: ${verdict} (${times}) ----\n`)
        }
        const kept = problems.length > 0 ? keep(s.label, r.output + movedNotes.map((n) => `\n${n}`).join("")) : undefined
        if (live) for (const n of movedNotes) process.stdout.write(`${n}\n`)
        for (const p of problems) { failures.push(`${s.label}: ${p}${kept ? ` (output: ${kept})` : ""}`); console.log(`not ok - ${s.label}: ${p}`) }
        if (problems.length === 0 && s.copy === 1 && !s.shard) measured.set(s.name, { ...r, passed })
        if (s.shard) {
          const g = s.shard.group
          g.results[s.shard.k] = { ...r, passed, marked, failed: problems.length > 0 }
          if (--g.pending === 0) merging.push(mergeGroup(g))
        }
        after()
      })
      running.set(id, { job, ports })
      return id
    }
    // (the liveness phase: its files held back until every other file has ended, then run under a budget of at most
    // LIVENESS_WIDTH cores, ticket 455)
    const later = queue.filter((s) => entries[s.name]?.phase === "liveness")
    for (const s of later) queue.splice(queue.indexOf(s), 1)
    const cap = Math.min(budget, LIVENESS_WIDTH)
    if (broker !== undefined) {
      // (the shared budget: every file asked for at once, each started when the broker grants its weight, longest
      // first across every suite asking it; each given back as it ends. The liveness phase's files are asked for
      // after, each as it fits the phase's own budget)
      let left = queue.length
      const liveness = () => {
        let inPhase = 0, id = firstIds
        const pump = () => {
          if (later.length === 0 && inPhase === 0) return all()
          while (later.length > 0 && (inPhase === 0 || inPhase + weight(later[0]) <= cap + 1e-9)) {
            const s = later.shift(), w = weight(s), k = id++
            inPhase += w
            broker.ask(k, w, wall(s), () => launch(s, w, () => { broker.done(k); inPhase -= w; pump() }))
          }
        }
        pump()
      }
      const firstIds = left
      if (left === 0) return liveness()
      queue.splice(0).forEach((s, k) => broker.ask(k, weight(s), wall(s), () =>
        launch(s, weight(s), () => { broker.done(k); if (--left === 0) liveness() })))
      return
    }
    let phaseBudget = budget
    const next = () => {
      if (queue.length === 0 && running.size === 0) {
        if (later.length === 0) return all()
        queue.push(...later.splice(0))
        phaseBudget = cap
      }
      for (let i = 0; i < queue.length; i++) {
        const s = queue[i], w = weight(s)
        if (running.size > 0 && (budget <= 1 || load + w > phaseBudget + 1e-9)) continue
        queue.splice(i, 1); i--
        launch(s, w, () => next())
        if (budget <= 1) break
      }
    }
    next()
  })
  clearInterval(sampler)
  broker?.end()
  await Promise.all(merging)
  // (a sharded file with no shard to run: every shard dropped)
  for (const g of sharding.values()) if (g.pending === 0 && g.results.every((x) => x?.dropped)) await mergeGroup(g)
  { const gone = remove(base); if (gone.error !== undefined) { failures.push(`${suite}: its folder ${base} could not be deleted (${gone.error})`); console.log(`not ok - ${suite}: its folder ${base} could not be deleted (${gone.error})`) } }

  // (no check of the machine's own temporary folder: a file makes its folders with `os.tmpdir()`, which reads TMPDIR
  // at each call, its children inherit TMPDIR, and no test or source names a temporary path of its own, so all it
  // makes is in its own folders, checked above; what is new in the machine's folder is another run's, or a
  // developer's, and flagging it failed this run for them)

  if (measuring) {
    for (const s of steps) {
      const r = measured.get(s.name)
      if (r === undefined) continue
      const m = entries[s.name] ?? {}
      const cpu = Math.round(r.cpu * 10) / 10, wallS = Math.round(r.seconds * 10) / 10
      const cases = m.shardable === true && r.record !== undefined && r.record.seed === "shem" ? { cases: r.record.count, hash: r.record.hash } : m.cases !== undefined ? { cases: m.cases, hash: m.hash } : {}
      entries[s.name] = { oks: typeof m.oks === "number" ? m.oks : r.passed, wall: wallS, cpu, kind: cpu / Math.max(wallS, 0.1) >= 0.5 ? "cpu" : "timer", deadline: m.deadline ?? 204,
        ...(m.shardable === true ? { shardable: true } : {}), ...cases, ...(m.phase !== undefined ? { phase: m.phase } : {}) }
    }
    const order = (o, keys) => Object.fromEntries([...keys.filter((k) => k in o), ...Object.keys(o).filter((k) => !keys.includes(k))].map((k) => [k, o[k]]))
    manifest[suite] = order(entries, [...listed, ...steps.map((s) => s.name).filter((k) => !listed.includes(k))])
    const text = `{\n${Object.entries(manifest).map(([suiteName, es]) => `  ${JSON.stringify(suiteName)}: {\n${Object.entries(es).map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v).replaceAll(",", ", ").replaceAll(":", ": ")}`).join(",\n")}\n  }`).join(",\n")}\n}\n`
    writeFileSync(manifestFile, text)
    console.log(`[run] measured ${measured.size} file${measured.size === 1 ? "" : "s"} into ${manifestFile}`)
  }

  const seconds = ((Date.now() - startedAt) / 1000).toFixed(0)
  const summary = failures.length > 0
    ? `FAILED: ${failures.length} failure${failures.length === 1 ? "" : "s"} in ${suite} (${files} files, ${seconds} s, width ${budget}):\n${failures.map((f) => `  ${f}`).join("\n")}\n${keptDir ? `kept: ${keptDir}\n` : ""}`
    : `all ${total} passed${todo > 0 ? ` (and ${todo} checks of known bugs marked TODO)` : ""}, ${suite}: ${files} files, ${seconds} s, width ${budget}\n`
  await new Promise((r) => process.stdout.write(summary, r))
  process.exit(failures.length > 0 ? 1 : 0)
}
