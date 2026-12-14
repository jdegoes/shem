// Runs one test file for a suite's runner (test/run.mjs here, in shem-cluster and in shem-cloudflare): a file that
// prints nothing for longer than its deadline is hung, and a hang must fail its suite, not sit silent. The runner is
// told which file hung, its last lines and what keeps it alive (test/hang-report.mjs, preloaded into the file, answers
// SIGUSR2; no answer means its event loop is blocked), and the file is killed with every process it started (it runs
// in a process group of its own: a Miniflare's workerd, a spawned runner, all go).
//
// A file's output goes to a file the runner reads as it grows, not a pipe: a pipe's last lines can be lost when a test
// ends with process.exit, which macOS does not wait for. It is printed as it comes, stdout and stderr in their order.
import { spawn } from "node:child_process"
import { closeSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const hangReport = new URL("./hang-report.mjs", import.meta.url).href
const TAIL = 30

/** The process group of the file running now (killed with the runner on ^C, which does not reach it). */
let current
process.on("SIGINT", () => { try { process.kill(-current, "SIGKILL") } catch {} process.exit(130) })

/** Run `node [node...] file` in `cwd` with `env` added; resolves to `{ result: "passed" | "failed" | "hung", output,
 *  seconds, silent }` (`silent`, its longest silence in seconds). `silentMs`: how long it may print nothing. */
export const runFile = ({ cwd, node = [], file, env = {}, silentMs, name = file }) => new Promise((done) => {
  const dir = mkdtempSync(join(tmpdir(), "shem-run-"))
  const log = join(dir, "out.txt")
  const out = openSync(log, "w")
  const child = spawn(process.execPath, ["--import", hangReport, ...node, file], {
    cwd, env: { ...process.env, ...env }, stdio: ["ignore", out, out], detached: true
  })
  closeSync(out)
  current = child.pid
  const into = openSync(log, "r")
  const buffer = Buffer.alloc(1 << 16)
  let offset = 0, partial = "", lines = [], output = ""
  const started = Date.now()
  let heard = started, longest = 0, exited = null, hung = false
  const read = () => {
    let n, any = false
    while ((n = readSync(into, buffer, 0, buffer.length, offset)) > 0) {
      offset += n; any = true
      const text = buffer.subarray(0, n).toString()
      process.stdout.write(text)
      output += text
      const parts = (partial + text).split("\n")
      partial = parts.pop()
      lines.push(...parts)
      if (lines.length > TAIL) lines = lines.slice(-TAIL)
    }
    if (any) { const now = Date.now(); longest = Math.max(longest, now - heard); heard = now }
  }
  const finish = (result) => {
    clearInterval(tick)
    read()
    closeSync(into)
    rmSync(dir, { recursive: true, force: true })
    const seconds = (Date.now() - started) / 1000
    const silent = Math.max(longest, Date.now() - heard) / 1000
    if (process.env.SHEM_RUN_TIMES) process.stdout.write(`[run] ${name}: ${seconds.toFixed(1)} s, longest silence ${silent.toFixed(1)} s\n`)
    done({ result, output, seconds, silent })
  }
  child.on("exit", (code) => { exited = { code } })
  const tick = setInterval(() => {
    read()
    if (exited) {
      // (its own exit, or killed: either way the rest of its group goes with it)
      try { process.kill(-child.pid, "SIGKILL") } catch {}
      return finish(hung ? "hung" : exited.code === 0 ? "passed" : "failed")
    }
    if (hung || Date.now() - heard <= silentMs) return
    hung = true
    const silent = ((Date.now() - heard) / 1000).toFixed(0)
    // (asked what keeps it alive; its answer is a line it prints, read within 3 s, or none: its loop is blocked)
    try { process.kill(child.pid, "SIGUSR2") } catch {}
    const askedAt = Date.now()
    const wait = setInterval(() => {
      read()
      const answer = lines.find((l) => l.startsWith("[hang-report]"))
      if (!answer && !exited && Date.now() - askedAt < 3000) return
      clearInterval(wait)
      process.stdout.write(`\n[run] HUNG: ${name} printed nothing for ${silent} s (deadline ${silentMs / 1000} s)\n`)
      process.stdout.write(`[run] its last ${lines.length} lines:\n${lines.map((l) => `[run]   ${l}`).join("\n")}\n`)
      process.stdout.write(`[run] ${answer ? answer.replace("[hang-report] ", "") : "open handles: no answer (its event loop is blocked)"}\n`)
      process.stdout.write(`[run] killing it and every process it started\n`)
      try { process.kill(-child.pid, "SIGKILL") } catch {}
    }, 100)
  }, 250)
})

/** A file's deadline in ms: `SHEM_RUN_SILENT_MS`, one for every file, or its own (`silent`, seconds, by file), or
 *  `fallback` seconds. */
export const deadline = (silent, file, fallback = 120) =>
  Number(process.env.SHEM_RUN_SILENT_MS ?? 0) || (silent[file] ?? fallback) * 1000
