// A throwaway `shem dev` (ticket 331's first cut): the test app (test/fixture/app/app.ts) on a fresh SQLite file in
// the OS's temp folder, on a free port, seeded, and stopped (its own PID and every descendant) and removed when the
// test ends, pass or fail. Two variants (decision 916):
//
// - open: bound to loopback, where `shem dev` serves inspection to anyone on the machine (decision 496);
// - gated: `shem dev --host 0.0.0.0`, the app's inspection verifier requiring a bearer token made here; a request
//   without it is checked to be refused before the server is handed over.
//
// Runs under Node (vitest) and Bun (the TUI's frames). The server's log is kept and given to a failing test.
import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..")
export const APP = join(PACKAGE, "test", "fixture", "app", "app.ts")
export const SHEM_BIN = join(PACKAGE, "node_modules", "shem", "bin", "shem.mjs")
/** The Node that runs `shem` (under Bun, `process.execPath` is Bun's). */
export const NODE = process.env.SHEM_CONSOLE_NODE ?? (process.versions.bun === undefined ? process.execPath : "node")

export interface Dev {
  /** The base URL, on loopback. */
  readonly url: string
  /** The gated variant's bearer token; `undefined` on the open one. */
  readonly token: string | undefined
  readonly headers: Readonly<Record<string, string>>
  readonly dir: string
  readonly log: () => string
  /** A call through the app's HTTP surface, as `shem call` sends it. */
  readonly post: (path: string, body: unknown) => Promise<unknown>
  /** `shem <args>` against this server, its stdout. */
  readonly shem: (args: ReadonlyArray<string>) => string
  readonly stop: () => Promise<void>
}

const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))

/** Every descendant of `pid`, deepest first (from one `ps` listing). */
export const descendants = (pid: number): ReadonlyArray<number> => {
  let out = ""
  try { out = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }) } catch { return [] }
  const children = new Map<number, Array<number>>()
  for (const l of out.split("\n")) {
    const [p, pp] = l.trim().split(/\s+/).map(Number)
    if (p === undefined || pp === undefined || Number.isNaN(p)) continue
    children.set(pp, [...(children.get(pp) ?? []), p])
  }
  const found: Array<number> = []
  const walk = (p: number) => { for (const c of children.get(p) ?? []) { walk(c); found.push(c) } }
  walk(pid)
  return found
}

/** Stops `child` and everything under it: SIGTERM, then SIGKILL for what is left after `graceMs`. */
export const stopTree = async (child: ChildProcess, graceMs = 5000) => {
  const pid = child.pid
  if (pid === undefined) return
  const tree = [...descendants(pid), pid]
  const alive = (p: number) => { try { process.kill(p, 0); return true } catch { return false } }
  for (const p of [pid]) { try { process.kill(p, "SIGTERM") } catch { /* gone */ } }
  for (const until = Date.now() + graceMs; tree.some(alive) && Date.now() < until;) await sleep(50)
  for (const p of tree) if (alive(p)) { try { process.kill(p, "SIGKILL") } catch { /* gone */ } }
}

export interface StartOptions {
  readonly gated?: boolean
  /** Counters and carts to create before handing the server over. */
  readonly seed?: { readonly counters: number; readonly carts: number }
}

export const startDev = async (options: StartOptions = {}): Promise<Dev> => {
  const dir = mkdtempSync(join(tmpdir(), "shem-console-dev-"))
  const ports = join(dir, "ports.json")
  const token = options.gated === true ? randomBytes(18).toString("base64url") : undefined
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? dir, ...(token === undefined ? {} : { SHEM_CONSOLE_TEST_TOKEN: token }) }
  const args = [SHEM_BIN, "dev", "--app", APP, "--store", join(dir, "store.db"), "--port", "0", "--ports-file", ports,
    "--watch", dirname(APP), ...(options.gated === true ? ["--host", "0.0.0.0"] : [])]
  const child = spawn(NODE, args, { cwd: PACKAGE, env, stdio: ["ignore", "pipe", "pipe"] })
  let log = ""
  child.stdout!.on("data", (b) => { log += b })
  child.stderr!.on("data", (b) => { log += b })
  let exited = false
  child.on("exit", () => { exited = true })
  const stop = async () => { await stopTree(child); rmSync(dir, { recursive: true, force: true }) }
  try {
    for (const until = Date.now() + 60_000; !existsSync(ports); await sleep(25))
      if (exited || Date.now() > until) throw new Error(`shem dev did not start:\n${log}`)
    const info = JSON.parse(readFileSync(ports, "utf8")) as { port: number }
    const url = `http://127.0.0.1:${info.port}`
    const headers: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` }
    // (the module loads in a serve of its own behind dev's port: wait until a listing answers)
    for (const until = Date.now() + 60_000; ; await sleep(50)) {
      const r = await fetch(`${url}/counter?limit=1`, { headers }).catch(() => undefined)
      if (r !== undefined && r.status === 200) break
      if (exited || Date.now() > until) throw new Error(`shem dev did not answer: ${r?.status}\n${log}`)
    }
    if (token !== undefined) {
      const bare = await fetch(`${url}/counter?limit=1`)
      if (bare.status !== 401 && bare.status !== 403) throw new Error(`the gated variant answered ${bare.status} without its token`)
    }
    const post = async (path: string, body: unknown) => {
      const r = await fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      const text = await r.text()
      if (r.status !== 200) throw new Error(`POST ${path} answered ${r.status}: ${text}`)
      return JSON.parse(text) as unknown
    }
    const seed = options.seed ?? { counters: 3, carts: 2 }
    for (let i = 0; i < seed.counters; i++) {
      const { key } = await post("/counter", { start: i * 10 }) as { key: string }
      await post(`/counter/${encodeURIComponent(key)}/add`, { by: 1 })
    }
    for (let i = 0; i < seed.carts; i++) {
      const { key } = await post("/cart", { owner: `owner-${i}` }) as { key: string }
      await post(`/cart/${encodeURIComponent(key)}/put`, { sku: `sku-${i}`, qty: i + 1 })
    }
    const shem = (more: ReadonlyArray<string>) =>
      execFileSync(NODE, [SHEM_BIN, ...more, "--url", url, ...(token === undefined ? [] : ["-H", `Authorization: Bearer ${token}`])],
        { cwd: PACKAGE, env, encoding: "utf8" })
    return { url, token, headers, dir, log: () => log, post, shem, stop }
  } catch (e) {
    await stop()
    throw e
  }
}
