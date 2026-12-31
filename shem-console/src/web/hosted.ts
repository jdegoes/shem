/**
 * Modules the web backend hosts itself (ticket 191), each `shem serve --memory` of an application module on
 * loopback, a child of the backend that stops with it:
 *
 * - **as a connection** (C1): the module in memory, listed beside the given connections under its name, so the
 *   console can be pointed at code with no deployment;
 * - **as the rollback preview** (C20): an older module, loaded beside the current one (its role `preview`), so a
 *   preview can show what the older code does;
 * - **as What-if's host** (C28): a private copy the backend runs one turn in, `POST /console/whatif`, delivering to
 *   no connection.
 *
 * A module's actor types come from `shem list --json`. Its environment is the backend's less every secret
 * (sessions.ts, `childEnvOf`: no token, no model key, so the application's code holds neither), with `env` added (a
 * module reading its version from a file, as the test shop does). It runs the tether (tether.mjs), so it stops when
 * the backend goes, even killed.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { copy } from "../core/copy.ts"
import { childEnvOf, type Held, type HostedSpec } from "./sessions.ts"

export type { HostedSpec } from "./sessions.ts"

export interface Hosted {
  readonly spec: HostedSpec
  readonly held: Held
  readonly pid: number
  readonly stop: () => Promise<void>
}

const run = promisify(execFile)
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))

/** Shem's CLI, from this package's own `shem`: the `bin/shem.mjs` of the package its entry resolves in (its exports
 *  name no `package.json`). */
export const shemBin = (): string => {
  for (let dir = dirname(createRequire(import.meta.url).resolve("shem")); dirname(dir) !== dir; dir = dirname(dir)) {
    const bin = join(dir, "bin", "shem.mjs")
    if (existsSync(bin) && existsSync(join(dir, "package.json"))) return bin
  }
  throw new Error(copy.web.backend.noShem)
}

/** `pid` and every process under it, deepest first, from the process table's parent links. */
export const treeOf = async (pid: number): Promise<ReadonlyArray<number>> => {
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid="]).catch(() => ({ stdout: "" }))
  const children = new Map<number, Array<number>>()
  for (const line of stdout.split("\n")) {
    const [p, pp] = line.trim().split(/\s+/).map(Number)
    if (p !== undefined && pp !== undefined && !Number.isNaN(p)) children.set(pp, [...(children.get(pp) ?? []), p])
  }
  const out: Array<number> = []
  const walk = (p: number) => { for (const c of children.get(p) ?? []) walk(c); out.push(p) }
  walk(pid)
  return out
}

const stopTree = async (child: ChildProcess) => {
  if (child.exitCode !== null || child.pid === undefined) return
  const pids = await treeOf(child.pid)
  for (const p of pids) { try { process.kill(p, "SIGTERM") } catch { /* gone */ } }
  for (let i = 0; i < 100 && child.exitCode === null && child.signalCode === null; i++) await sleep(50)
  for (const p of pids) { try { process.kill(p, "SIGKILL") } catch { /* gone */ } }
}

const TETHER = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "tether.mjs")).href

/** `spec`'s module served in memory on loopback, once its first listing answers; `secrets`, the backend's, are kept
 *  out of its environment. */
export const host = async (spec: HostedSpec, secrets: ReadonlyArray<string>): Promise<Hosted> => {
  const bin = shemBin()
  const env: Record<string, string> = childEnvOf(process.env, secrets, spec.env)
  const { stdout } = await run(process.execPath, [bin, "list", "--app", spec.app, "--json"], { env, maxBuffer: 16 * 1024 * 1024 })
  const types = (JSON.parse(stdout) as { actors: ReadonlyArray<{ name: string }> }).actors.map((a) => a.name)
  const dir = mkdtempSync(join(tmpdir(), "shem-console-hosted-"))
  // (orphaned, its tether removes its own folder: never one it inherited from the backend's environment)
  env.SHEM_CONSOLE_TETHER_DIR = dir
  const ports = join(dir, "ports.json")
  const child = spawn(process.execPath, ["--import", TETHER, bin, "serve", "--app", spec.app, "--memory", "--port", "0", "--ports-file", ports], {
    env, stdio: ["ignore", "pipe", "pipe"]
  })
  let log = ""
  child.stdout!.on("data", (b) => { log += b })
  child.stderr!.on("data", (b) => { log += b })
  const stop = async () => { await stopTree(child); rmSync(dir, { recursive: true, force: true }) }
  try {
    for (const until = Date.now() + 60_000; !existsSync(ports); await sleep(25))
      if (child.exitCode !== null || Date.now() > until) throw new Error(copy.web.backend.hostedDidNotStart(spec.app, log))
    const { url } = JSON.parse(readFileSync(ports, "utf8")) as { url: string }
    for (const until = Date.now() + 60_000; ; await sleep(50)) {
      const r = await fetch(`${url}/${encodeURIComponent(types[0] ?? "")}?limit=1`).catch(() => undefined)
      if (r !== undefined && r.status === 200) break
      if (child.exitCode !== null || Date.now() > until) throw new Error(copy.web.backend.hostedDidNotAnswer(spec.app, log))
    }
    return { spec, held: { name: spec.name, url, types, headers: {}, production: false }, pid: child.pid!, stop }
  } catch (e) {
    await stop()
    throw e
  }
}
