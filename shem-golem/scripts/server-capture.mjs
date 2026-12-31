// What a Golem server that stopped answering is doing, captured before anything stops it (ticket 327, the
// coordinator, 2026-12-30): golem-server.mjs calls `captureServer` the moment a check finds the server answering no new
// request (scripts/progress.mjs, `golem-server-unanswering`), before its teardown kills it, so a deadlock (alive, idle,
// threads parked), a busy loop (alive, a core or more busy, the same stacks) and a dead process (gone) can be told
// apart. Into `<to>/capture/`, kept with the failed run's evidence:
// - `ps.txt`: whether the process is alive, and every process of its group with its state, CPU and RSS (`ps -g`);
// - `lsof.txt`: its open files and connections (`lsof -nP -p`), and their count by TCP state, said in the summary;
// - `sample.txt`: its threads' stacks, sampled for `SAMPLE_SECONDS` (macOS `sample`), which a live process gives;
// - `system.txt`: the machine's memory (total, the kernel's free percentage and pressure level, swap used, `vm_stat`).
// The summary line says each, or what could not be taken.
// `--check`: on a child stopped with SIGSTOP (a process alive that answers nothing) the capture says alive, state T,
// its connections counted, and a sample whose call graph names it; on a child killed, not alive and no sample. Its
// mutant `no-sample` (the capture taking no sample) must fail the check naming the sample.
//   node scripts/server-capture.mjs --check
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

/** How long the threads are sampled (s): long enough to see a loop's stacks repeat, short enough before the kill. */
export const SAMPLE_SECONDS = 10
const run = (cmd, args, timeout) => {
  try { return { out: execFileSync(cmd, args, { encoding: "utf8", timeout, maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }) } }
  catch (e) { return { out: String(e?.stdout ?? ""), error: String(e?.stderr || e?.message || e).split("\n")[0] } }
}
/** Whether `pid` runs: signalled, and not a zombie (one that exited and was not yet reaped, ps state Z, is gone). */
const alive = (pid) => {
  try { process.kill(pid, 0) } catch (e) { if (e?.code !== "EPERM") return false }
  return !/^Z/.test(run("ps", ["-o", "stat=", "-p", String(pid)], 10_000).out.trim())
}

/** Captures server `pid` (its process group `pid` too) into `<to>/capture/`; returns the one-line summary. */
export const captureServer = (pid, to, { sampleSeconds = SAMPLE_SECONDS, sample = true } = {}) => {
  const dir = join(to, "capture")
  mkdirSync(dir, { recursive: true })
  const said = []
  const live = alive(pid)
  said.push(live ? `pid ${pid} alive` : `pid ${pid} not alive`)
  // (the machine's memory as it stopped answering: a server swapping hard, or under the kernel's memory pressure, looks
  // the same as one that stopped; `vm_stat`, `vm.swapusage`, and the kernel's pressure level and free percentage, read
  // by sysctl: `memory_pressure` itself applies pressure, so it is not run)
  const mem = (k) => run("sysctl", ["-n", k], 10_000).out.trim()
  const total = Number(mem("hw.memsize")), level = mem("kern.memorystatus_vm_pressure_level"), freePct = mem("kern.memorystatus_level")
  const swap = mem("vm.swapusage"), vm = run("vm_stat", [], 10_000)
  writeFileSync(join(dir, "system.txt"), `# hw.memsize: ${total}\n# kern.memorystatus_level (free %): ${freePct}\n# kern.memorystatus_vm_pressure_level: ${level}\n# vm.swapusage: ${swap}\n${vm.out}${vm.error ? `# vm_stat: ${vm.error}\n` : ""}`)
  const pressure = { 1: "normal", 2: "warn", 4: "critical" }[level] ?? `level ${level || "unknown"}`
  const swapUsed = /used = (\S+)/.exec(swap)?.[1] ?? "unknown"
  said.push(`system: ${(total / 1024 ** 3).toFixed(0)} GiB, ${freePct || "?"}% free, swap used ${swapUsed}, pressure ${pressure}`)
  const ps = run("ps", ["-o", "pid,ppid,stat,%cpu,rss,etime,command", "-g", String(pid)], 10_000)
  writeFileSync(join(dir, "ps.txt"), `# alive: ${live}\n${ps.out}${ps.error ? `# ps: ${ps.error}\n` : ""}`)
  const own = ps.out.split("\n").slice(1).map((l) => l.trim().split(/\s+/)).find((f) => f[0] === String(pid))
  if (own) said.push(`state ${own[2]}, CPU ${own[3]}%, RSS ${(Number(own[4]) / 1024 ** 2).toFixed(1)} GiB`)
  if (live) {
    const ls = run("lsof", ["-nP", "-p", String(pid)], 30_000)
    writeFileSync(join(dir, "lsof.txt"), ls.out + (ls.error ? `# lsof: ${ls.error}\n` : ""))
    const states = new Map()
    for (const l of ls.out.split("\n")) {
      const m = /\bTCP\b.*\((\w+)\)\s*$/.exec(l)
      if (m) states.set(m[1], (states.get(m[1]) ?? 0) + 1)
    }
    const files = Math.max(0, ls.out.split("\n").filter(Boolean).length - 1)
    said.push(`${files} open files, TCP ${states.size === 0 ? "none" : [...states].map(([s, n]) => `${n} ${s}`).join(", ")}`)
    if (sample) {
      const s = run("sample", [String(pid), String(sampleSeconds), "-file", join(dir, "sample.txt")], (sampleSeconds + 120) * 1000)
      const ok = existsSync(join(dir, "sample.txt")) && /Call graph/.test(readFileSync(join(dir, "sample.txt"), "utf8"))
      said.push(ok ? `sample of ${sampleSeconds} s: ${join(dir, "sample.txt")}` : `no sample: ${s.error ?? "sample wrote no call graph"}`)
    }
  } else said.push("no lsof or sample: the process is gone")
  return said.join("; ")
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv.includes("--check")) { console.error("usage: server-capture.mjs --check"); process.exit(2) }
  const judge = (options) => {
    const wrong = []
    const to = mkdtempSync(join(tmpdir(), "shem-capture-check-"))
    try {
      const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)"], { stdio: "ignore", detached: true })
      const waited = Date.now()
      while (!alive(c.pid) && Date.now() - waited < 10_000) execFileSync("sleep", ["0.05"])
      process.kill(c.pid, "SIGSTOP")
      const s = captureServer(c.pid, to, { sampleSeconds: 1, ...options })
      if (!s.includes(`pid ${c.pid} alive`)) wrong.push(`a stopped child not said alive: ${s}`)
      if (!/state T/.test(s)) wrong.push(`a stopped child's state not said T: ${s}`)
      if (!/open files, TCP /.test(s)) wrong.push(`its open files not counted: ${s}`)
      if (!/system: \d+ GiB, \d+% free, swap used \S+, pressure (normal|warn|critical)/.test(s)) wrong.push(`the machine's memory not said: ${s}`)
      if (!/sample of 1 s: /.test(s)) wrong.push(`no sample of a live child: ${s}`)
      else if (!/Process:\s+node \[/.test(readFileSync(join(to, "capture", "sample.txt"), "utf8"))) wrong.push("the sample does not name its process")
      process.kill(c.pid, "SIGKILL")
      const gone = Date.now()
      while (alive(c.pid) && Date.now() - gone < 10_000) execFileSync("sleep", ["0.05"])
      const d = captureServer(c.pid, join(to, "dead"), { sampleSeconds: 1, ...options })
      if (!d.includes("not alive") || !d.includes("the process is gone")) wrong.push(`a killed child not said gone: ${d}`)
    } finally { rmSync(to, { recursive: true, force: true }) }
    return wrong
  }
  const wrong = judge({})
  if (wrong.length > 0) { console.log(`not ok - server-capture: ${wrong.join("; ")}`); process.exit(1) }
  console.log("ok - server-capture: a stopped child said alive, state T, its files counted and sampled; a killed one gone")
  const mutant = judge({ sample: false })
  if (mutant.some((w) => w.startsWith("no sample of a live child"))) console.log("ok - server-capture mutant no-sample caught: no sample of a live child")
  else { console.log(`not ok - server-capture mutant no-sample not caught: ${mutant.join("; ") || "the check passed"}`); process.exit(1) }
}
