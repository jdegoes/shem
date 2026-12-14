// A package's test lock: while one run of a package's suites (or its build, or its reinstall of `../shem`) is going,
// another fails loudly at once instead of rebuilding `dist/` or `node_modules/shem` under it.
//
// The lock is a file, `<package>/.test-lock`, holding the pid of its holder and what it is doing (`phase`: build,
// install, test or copy). A holder that has died leaves a stale lock, which the next taker replaces. A holder's
// children inherit `SHEM_TEST_LOCKS` (the locks it holds), so `npm test`'s own `npm run build` runs under its lock.
//
//   node test/lock.mjs hold <phase> [--copies <core>] -- '<command>'
//
// runs `<command>` (a shell command) holding the lock of the package it is run in (`npm_config_local_prefix`, else
// the working directory) in `<phase>`. `--copies <core>`: the command copies the core package `<core>` (Cluster's and
// Cloudflare's reinstall of `../shem`): it fails loudly unless `<core>/dist` is built and no build of `<core>` is
// going, and holds `<core>`'s lock (phase `copy`) while it runs, so a build of core started meanwhile fails loudly.
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const held = () => (process.env.SHEM_TEST_LOCKS ?? "").split("\n").filter((p) => p !== "")
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === "EPERM" } }
const read = (path) => { try { return JSON.parse(readFileSync(path, "utf8")) } catch { return undefined } }

/** The lock file of package directory `dir`. */
export const lockOf = (dir) => join(resolve(dir), ".test-lock")

/** Who holds `dir`'s lock now: `{ pid, phase, what }`, or undefined (free, or its holder has died). */
export const holder = (dir) => {
  const now = read(lockOf(dir))
  return now !== undefined && alive(now.pid) ? now : undefined
}

/** Take `dir`'s lock in `phase` (`what` says who, for the message another taker gets), or throw a loud error naming
 *  its holder. Returns `release` (also run at exit). Taken already by an ancestor (`SHEM_TEST_LOCKS`): the phase is
 *  set for the while, and `release` puts the ancestor's back. */
export const acquire = (dir, phase, what = phase) => {
  const path = lockOf(dir)
  if (held().includes(path)) {
    const before = read(path)
    if (before !== undefined) writeFileSync(path, JSON.stringify({ ...before, phase, what }))
    return () => { if (before !== undefined && existsSync(path)) writeFileSync(path, JSON.stringify(before)) }
  }
  for (;;) {
    try {
      writeFileSync(path, JSON.stringify({ pid: process.pid, phase, what }), { flag: "wx" })
      break
    } catch (e) {
      if (e.code !== "EEXIST") throw e
      const now = read(path)
      if (now !== undefined && alive(now.pid))
        throw new Error(`${resolve(dir)} is locked: pid ${now.pid} is running its ${now.what ?? now.phase} (${path}); wait for it to end`)
      // (its holder died, or it was half written a moment ago: a stale lock, replaced)
      if (now === undefined) { const at = Date.now(); while (Date.now() - at < 50) {} if (read(path) !== undefined) continue }
      try { unlinkSync(path) } catch {}
    }
  }
  process.env.SHEM_TEST_LOCKS = [...held(), path].join("\n")
  let done = false
  const release = () => {
    if (done) return
    done = true
    process.env.SHEM_TEST_LOCKS = held().filter((p) => p !== path).join("\n")
    if (read(path)?.pid === process.pid) try { unlinkSync(path) } catch {}
  }
  process.on("exit", release)
  return release
}

/** Before copying core package `core` (`npm install` of `file:../shem`): fail loudly unless it is built and no build
 *  of it is going; then hold its lock while copying (unless a run of core's suites holds it, which builds no more).
 *  Returns `release`. */
export const copying = (core, what) => {
  const now = holder(core)
  if (now !== undefined && now.phase === "test" && !held().includes(lockOf(core))) {
    if (!existsSync(join(resolve(core), "dist"))) throw new Error(`${resolve(core)} has no dist/: build it first (npm run build there)`)
    return () => {}
  }
  if (now !== undefined && now.phase === "build" && !held().includes(lockOf(core)))
    throw new Error(`${resolve(core)} is being built (pid ${now.pid}): copy it once its build has ended`)
  // (another package copying it at this moment: wait for that copy, a few seconds at most)
  const until = Date.now() + 120_000
  for (;;) {
    try {
      const release = acquire(core, "copy", what)
      if (!existsSync(join(resolve(core), "dist"))) { release(); throw new Error(`${resolve(core)} has no dist/: build it first (npm run build there)`) }
      return release
    } catch (e) {
      const again = holder(core)
      if (again === undefined || again.phase !== "copy" || Date.now() > until) throw e
      spawnSync("sleep", ["0.5"])
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const dash = args.indexOf("--")
  const [verb, phase, ...options] = dash < 0 ? args : args.slice(0, dash)
  const command = dash < 0 ? [] : args.slice(dash + 1)
  if (verb !== "hold" || phase === undefined || command.length === 0) {
    console.error("usage: node test/lock.mjs hold <phase> [--copies <core>] -- '<command>'")
    process.exit(2)
  }
  const dir = process.env.npm_config_local_prefix ?? process.cwd()
  const name = `${phase} of ${resolve(dir).split("/").pop()}`
  try {
    const release = acquire(dir, phase, name)
    const core = options[0] === "--copies" ? options[1] : undefined
    const copied = core !== undefined ? copying(core, name) : () => {}
    const r = spawnSync(command.join(" "), { shell: true, stdio: "inherit", env: process.env })
    copied()
    release()
    process.exit(r.status ?? 1)
  } catch (e) {
    console.error(`[lock] ${e.message}`)
    process.exit(1)
  }
}
