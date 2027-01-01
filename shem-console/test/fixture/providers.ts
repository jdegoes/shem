// A provider's copy of Shem made current once per run (ticket 525, decision 1263). Files run side by side (ticket
// 438), and several start a server through a provider package's own harness: Cluster (test/fixture/cluster.ts,
// capabilities-providers.test.ts) and Cloudflare local (test/fixture/miniflare.ts, capabilities-providers.test.ts,
// invoke-cloudflare.test.ts). Each used to run the provider's `npm run reinstall` (and `npm run build`) itself, and
// the provider's package lock (code/shem/test/lock.mjs) fails a second taker at once, so two files meeting there
// failed. Waiting on that lock would not do: the second file's reinstall (`rm -rf node_modules/shem`) or Cluster's
// build (`rm -rf dist`) would then run under a server the first had started from them.
//
// So each step (a provider's reinstall, then its build) runs once in the run: the first file to reach it claims it
// (a claim file in the run's folder, which test/fixture/providers-setup.ts, the project's globalSetup, makes and
// removes) and runs it under the package lock as before; any other file waits for its end, up to `WAIT`, and then
// goes on, or fails naming the claim's pid (it failed, it died, or it is still going). Any number of files at once
// takes one install and one build per provider, and none runs under another file's server.
import { spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { inject } from "vitest"
import { PACKAGE } from "./shem-dev.ts"

export type Provider = "cluster" | "cloudflare"

declare module "vitest" {
  interface ProvidedContext {
    /** The run's folder of claims (test/fixture/providers-setup.ts). */
    readonly shemProviderRun: string
  }
}

/** A provider package's directory. */
export const dirOf = (p: Provider) => resolve(PACKAGE, "..", p === "cluster" ? "shem-cluster" : "shem-cloudflare")

/** How long a file waits for another's claimed step, by step: 3× the slowest seen under the E-core throttle
 *  (`taskpolicy -c background`, the integration (full) tier 3 times at 8 files: reinstall 22.0 s, Cluster's build
 *  63.9 s; ticket 525's Log), and never under 30 s. A hook that calls `providerReady` adds these to its own bound
 *  (`hookMs`), so it is this module's message that says why a wait failed, not vitest's timeout. */
export const WAIT = { reinstall: 70_000, build: 195_000 } as const

/** A hook's or test's bound, `ms`, plus the waits of the `providerReady` it makes. */
export const hookMs = (ms: number, o: { readonly built?: boolean } = {}) => ms + WAIT.reinstall + (o.built === true ? WAIT.build : 0)

/** `npm run <script>` in `dir`, rejecting with its output. */
export const npmIn = (dir: string, script: string) => new Promise<void>((done, fail) => {
  const child = spawn("npm", ["run", script, "--silent"], { cwd: dir, env: process.env })
  let out = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { out += b })
  child.on("exit", (code) => code === 0 ? done() : fail(new Error(`npm run ${script} in ${dir} exited ${code}:\n${out}`)))
})

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM" } }
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))

/** Run `step` once in the run under `key`: the first caller runs it, the rest wait for its end. */
const once = async (key: string, what: string, wait: number, step: () => Promise<void>) => {
  const run = inject("shemProviderRun")
  if (run === undefined || !existsSync(run))
    throw new Error(`${what}: no run folder; the project's globalSetup (test/fixture/providers-setup.ts) makes it`)
  const claim = join(run, `${key}.claim`), done = join(run, `${key}.done`), failed = join(run, `${key}.failed`)
  try {
    writeFileSync(claim, String(process.pid), { flag: "wx" })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
    const by = Number(readFileSync(claim, "utf8"))
    for (const until = Date.now() + wait; ; await sleep(200)) {
      if (existsSync(done)) return
      if (existsSync(failed)) throw new Error(`${what} failed in pid ${by}, which ran it for this run:\n${readFileSync(failed, "utf8")}`)
      if (!alive(by)) throw new Error(`${what}: pid ${by}, which ran it for this run, died before it ended`)
      if (Date.now() > until) throw new Error(`${what}: pid ${by} has run it for this run past ${wait / 1000} s`)
    }
  }
  try {
    const at = Date.now()
    await step()
    // (what it took, which the globalSetup's teardown prints: the measure of `WAIT`)
    writeFileSync(done, JSON.stringify({ what, ms: Date.now() - at, pid: process.pid }))
  } catch (e) {
    writeFileSync(failed, String((e as Error).message))
    throw e
  }
}

/** What a file runs before it starts a server through provider `p`'s harness: the provider's copy of Shem made
 *  current (its `npm run reinstall`; ../shem is built by the build tier) and, with `built`, the provider built (its
 *  `npm run build`), each once in the run. Returns the provider's directory. */
export const providerReady = async (p: Provider, o: { readonly built?: boolean } = {}): Promise<string> => {
  const dir = dirOf(p)
  await once(`${p}-reinstall`, `npm run reinstall in ${dir}`, WAIT.reinstall, () => npmIn(dir, "reinstall"))
  if (o.built === true) await once(`${p}-build`, `npm run build in ${dir}`, WAIT.build, () => npmIn(dir, "build"))
  return dir
}
