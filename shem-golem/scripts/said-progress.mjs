// A child a check waits on (a deploy, a build), said while it runs: a line `# <check>: <what> running <n> s, its last
// line: <line>` every EVERY ms, so a slow step is told from a hang (the coordinator's ruling, 2026-12-17: no check is
// silent for minutes; watch-moved sat 3 min silent in its deploy, stopped as hung, run 44cf7103). The child's output
// is kept whole and returned.
//   const { status, stdout, stderr } = await runSaid("deploys", "deploy v2", "node", ["scripts/deploy.mjs", "-L"], { cwd })
import { spawn } from "node:child_process"

export const EVERY = 30_000
/** Says `what` of `check` every EVERY ms until `stop` is called: its elapsed time and `last()`, the child's last line. */
export const sayEvery = (check, what, last) => {
  const t0 = Date.now()
  const timer = setInterval(() => console.log(`# ${check}: ${what} running ${Math.round((Date.now() - t0) / 1000)} s, its last line: ${(last() ?? "(none yet)").slice(0, 200)}`), EVERY)
  return () => clearInterval(timer)
}
/** `cmd args` run to its end (spawned, so its progress can be said meanwhile): its exit status, stdout and stderr. */
export const runSaid = (check, what, cmd, args, options = {}) => new Promise((resolve) => {
  let stdout = "", stderr = "", lastLine
  const child = spawn(cmd, args, options)
  const keep = (d) => { const ls = String(d).split("\n").map((l) => l.trim()).filter(Boolean); if (ls.length > 0) lastLine = ls.at(-1) }
  child.stdout.on("data", (d) => { stdout += d; keep(d) })
  child.stderr.on("data", (d) => { stderr += d; keep(d) })
  const stop = sayEvery(check, what, () => lastLine)
  child.on("error", (e) => { stop(); resolve({ status: -1, stdout, stderr: `${stderr}${String(e?.message ?? e)}` }) })
  child.on("close", (code, signal) => { stop(); resolve({ status: code ?? (signal ? 128 : -1), stdout, stderr }) })
})
/** A check said while it prints nothing else: a line `# <check>: running <n> s, <m> s since its last line` once
 *  EVERY ms have gone by with no line of its own (its `console.log` watched), so that steps each under EVERY, one after
 *  another, are not silent for minutes together (deploys.mjs: 111 s silent in the solo run on 626993b8, its deploys
 *  each about 20 s). Unref'd: it keeps no process alive. */
export const sayWhileQuiet = (check) => {
  const t0 = Date.now()
  let last = t0
  const log = console.log.bind(console)
  console.log = (...a) => { last = Date.now(); log(...a) }
  setInterval(() => {
    const now = Date.now()
    if (now - last >= EVERY) log(`# ${check}: running ${Math.round((now - t0) / 1000)} s, ${Math.round((now - last) / 1000)} s since its last line`), last = now
  }, 1000).unref()
}
