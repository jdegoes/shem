// A throwaway `shem dev` (ticket 331's first cut): the test app (test/fixture/app/app.ts) on a fresh SQLite file in
// the OS's temp folder, on a free port, seeded, and stopped (its own PID and every descendant) and removed when the
// test ends, pass or fail. Two variants (decision 916):
//
// - open: bound to loopback, where `shem dev` serves inspection to anyone on the machine (decision 496);
// - gated: `shem dev --host 0.0.0.0`, the app's inspection verifier requiring a bearer token made here; a request
//   without it is checked to be refused before the server is handed over.
//
// Runs under Node (vitest) and Bun (the TUI's frames). The server's log is kept and given to a failing test.
//
// A server dies with its owner, the test process that started it, however the owner ends (ticket 402):
//
// - `stop` (in a `finally`, or a hook) stops it and everything under it, its process group too;
// - the server runs `src/web/tether.mjs` (`node --import`), which stops it when its owner is gone: killed, or ended without
//   stopping it. A `shem dev`'s versions stop with dev (its IPC channel to them closes);
// - an owner that exits stops its servers' groups as it goes (`exit`);
// - each server is recorded (`$TMPDIR/shem-console-fixture-records/`, its owner, its PID and start time, its folder),
//   and the next start from this package sweeps the servers whose owner is gone, this package's only.
//
// `shem dev`'s own temporary folder (its versions' ports files) is inside the fixture's folder (`TMPDIR`), so
// removing that folder leaves nothing.
import { type ChildProcess, execFile, execFileSync, spawn, type SpawnOptions } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

export const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..")
export const APP = join(PACKAGE, "test", "fixture", "app", "app.ts")
/** The sample shop (the second seed): test/fixture/shop/app.ts. */
export const SHOP_APP = join(PACKAGE, "test", "fixture", "shop", "app.ts")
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
  /** The module it serves. */
  readonly app: string
  /** The actor types of that module. */
  readonly types: ReadonlyArray<string>
  /** The shop seed's record (the shop only). */
  readonly shop: ShopSeed | undefined
  readonly log: () => string
  readonly pid: number
  /** What the fixture recorded of it: dev, its versions, its folder and its ports file. */
  readonly recorded: () => Recorded
  /** A call through the app's HTTP surface, as `shem call` sends it. */
  readonly post: (path: string, body: unknown) => Promise<unknown>
  /** `shem <args>` against this server, its stdout. It blocks the event loop while the CLI runs (seconds on a slow
   *  machine): where this process holds a pooled HTTP connection it will reuse, use `shemAsync` (ticket 396). */
  readonly shem: (args: ReadonlyArray<string>) => string
  /** `shem <args>` against this server, its stdout, without blocking the event loop. A connection a fetch pooled
   *  stays watched: blocked past the server's keep-alive timeout (5 s), the loop reads no close, and the next fetch
   *  is sent on a socket the server has closed, an ECONNRESET (ticket 396). */
  readonly shemAsync: (args: ReadonlyArray<string>) => Promise<string>
  readonly stop: () => Promise<void>
}

const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))

/** The fixture's own requests (its start-up, its seed, `post`), each on a connection of its own, closed after it.
 *  A test that blocks its event loop (`shem`, sync, between tests) past the server's keep-alive would otherwise send
 *  its next `post` on a pooled connection the server has closed, and a POST is not resent (ticket 398). The console's
 *  client, the thing under test, pools as it always does. */
const fetchOnce = (url: string, init: RequestInit = {}) => fetch(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), connection: "close" } })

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

/** Stops `child` and everything under it: SIGTERM, then SIGKILL for what is left after `graceMs`, its process group
 *  included (a tethered server leads its own). It resolves once none of them runs (ticket 445): `child` reaped (its
 *  `exit`, else it stays a zombie, which `kill(pid, 0)` still finds) and the rest gone. It fails, naming the PIDs,
 *  when any is left `killMs` after the SIGKILL. */
export const stopTree = async (child: ChildProcess, graceMs = 5000, killMs = 5000) => {
  const pid = child.pid
  if (pid === undefined) return
  const exited = child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise<void>((go) => child.once("exit", () => go()))
  const tree = [...descendants(pid), pid]
  const alive = (p: number) => { try { process.kill(p, 0); return true } catch { return false } }
  for (const p of [pid]) { try { process.kill(p, "SIGTERM") } catch { /* gone */ } }
  for (const until = Date.now() + graceMs; tree.some(alive) && Date.now() < until;) await sleep(50)
  for (const p of tree) if (alive(p)) { try { process.kill(p, "SIGKILL") } catch { /* gone */ } }
  try { process.kill(-pid, "SIGKILL") } catch { /* no group left */ }
  const until = Date.now() + killMs
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([exited, new Promise<void>((go) => { timer = setTimeout(go, killMs) })])
  clearTimeout(timer)
  while (tree.some(alive) && Date.now() < until) await sleep(50)
  const left = tree.filter(alive)
  if (left.length > 0) throw new Error(`stopTree: ${left.map((p) => `pid ${p}`).join(", ")} still running ${killMs} ms after SIGKILL`)
}

// ---------------------------------------------------------------- servers tied to their owner (ticket 402)

/** A process as recorded: its PID and its start time, so a PID the system reused is not taken for it. */
export interface Proc { readonly pid: number; readonly started: string }

/** `pid`'s start time, as `ps` gives it, or `undefined` when no such process runs. */
export const startedAt = (pid: number): string | undefined => {
  try { return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim() || undefined } catch { return undefined }
}
export const procOf = (pid: number): Proc => ({ pid, started: startedAt(pid) ?? "" })
/** The recorded process still runs (the same PID, started at the same time). */
export const running = (p: Proc): boolean => p.started !== "" && startedAt(p.pid) === p.started

/** What the fixture recorded of a `shem dev`. */
export interface Recorded { readonly dev: Proc; readonly versions: ReadonlyArray<Proc>; readonly dir: string; readonly ports: string }

const TETHER = pathToFileURL(join(PACKAGE, "src", "web", "tether.mjs")).href
/** Where each tethered server is recorded, for the sweep: `$SHEM_CONSOLE_FIXTURE_RECORDS` when a test gives its
 *  planted owners a folder of their own (test/integration/fixture-leak.test.ts, ticket 438). */
export const RECORDS = process.env.SHEM_CONSOLE_FIXTURE_RECORDS ?? join(tmpdir(), "shem-console-fixture-records")

interface Entry { readonly package: string; readonly owner: Proc; readonly server: Proc; readonly dir: string | undefined }

let me: Proc | undefined
const owner = () => me ??= procOf(process.pid)
/** This process's servers still running, by PID, with their folders. */
const live = new Map<number, string | undefined>()
let hooked = false
const hookExit = () => {
  if (hooked) return
  hooked = true
  // (an owner that exits stops its servers' groups as it goes: SIGTERM, which each one's dev and console answer, and
  // removes their folders; the tether, finding its owner gone, kills what has not stopped. A server still stopping
  // can write its folder again, and can fail this removal: its tether removes the folder as it exits, ticket 412)
  process.once("exit", () => {
    for (const [pid, dir] of live) {
      try { process.kill(-pid, "SIGTERM") } catch { /* gone */ }
      if (dir !== undefined) try { rmSync(dir, { recursive: true, force: true }) } catch { /* the tether's, as it exits */ }
    }
  })
}

/** Stops every server this package's fixture started whose owner is gone, and removes its folder; the PIDs stopped.
 *  A server another package's (or worktree's) fixture started, or one whose owner still runs, is left alone.
 *  `records`: the folder to sweep (default RECORDS). */
export const sweepOrphans = (records: string = RECORDS): ReadonlyArray<number> => {
  let names: ReadonlyArray<string> = []
  try { names = readdirSync(records) } catch { return [] }
  const swept: Array<number> = []
  for (const name of names) {
    const file = join(records, name)
    let r: Entry
    try { r = JSON.parse(readFileSync(file, "utf8")) as Entry } catch { continue }
    if (r.package !== PACKAGE || running(r.owner)) continue
    if (running(r.server)) {
      for (const target of [-r.server.pid, r.server.pid]) { try { process.kill(target, "SIGKILL") } catch { /* gone */ } }
      swept.push(r.server.pid)
    }
    if (r.dir !== undefined) rmSync(r.dir, { recursive: true, force: true })
    rmSync(file, { force: true })
  }
  return swept
}

/** `node <args>` as a server tied to this process (see the top of this file): it leads its own process group, runs
 *  the tether, and is recorded until `stop`. `dir`, the server's folder, is removed if it is left orphaned. */
export const spawnTethered = (args: ReadonlyArray<string>, options: SpawnOptions & { readonly dir?: string | undefined }) => {
  sweepOrphans()
  hookExit()
  const { dir, ...spawnOptions } = options
  const child = spawn(NODE, ["--import", TETHER, ...args], {
    ...spawnOptions,
    env: { ...(spawnOptions.env ?? process.env), SHEM_CONSOLE_TETHER_DIR: dir ?? "" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true
  })
  const pid = child.pid!
  const server = procOf(pid)
  const record = join(RECORDS, `${pid}.json`)
  mkdirSync(RECORDS, { recursive: true })
  writeFileSync(record, JSON.stringify({ package: PACKAGE, owner: owner(), server, dir } satisfies Entry))
  live.set(pid, dir)
  const stop = async () => {
    await stopTree(child)
    live.delete(pid)
    rmSync(record, { force: true })
  }
  return { child, server, stop }
}

export interface StartOptions {
  readonly gated?: boolean
  /** The two-type app's counters and carts to create before handing the server over (default 3 and 2), or the sample
   *  shop with its incident. */
  readonly seed?: { readonly counters: number; readonly carts: number } | "shop"
}

/** What the shop seed did, by order id. */
export interface ShopSeed {
  readonly orders: ReadonlyArray<string>
  readonly defectsOnV14: ReadonlyArray<string>
  readonly paidOnV14: ReadonlyArray<string>
  readonly fixedOnV15: ReadonlyArray<string>
  readonly defectsOnV15: ReadonlyArray<string>
}

/** An order's key as Shem prints it: the constructor's argument. */
export const orderKey = (id: string) => `arg:${JSON.stringify({ id })}`

/** The shop's orders: 23 that v13 wrote (two of them with a total of ""), and 7 that v14 wrote. */
export const SHOP = (() => {
  const legacy = ["o-48213", "o-50117", "o-49917", ...Array.from({ length: 20 }, (_, i) => `o-${48300 + i * 7}`)]
  const fresh = Array.from({ length: 7 }, (_, i) => `o-${51000 + i}`)
  return { legacy, empty: ["o-50117", "o-49917"], fresh }
})()

export const startDev = async (options: StartOptions = {}): Promise<Dev> => {
  const dir = mkdtempSync(join(tmpdir(), "shem-console-dev-"))
  const ports = join(dir, "ports.json")
  const shop = options.seed === "shop"
  // (dev's own temporary folder, its versions' ports files, goes in here: TMPDIR below)
  mkdirSync(join(dir, "tmp"))
  const app = shop ? SHOP_APP : APP
  // (the shop's version file, alone in a folder dev watches: writing it reloads the module, a deploy of new code)
  const versions = join(dir, "version")
  const versionFile = join(versions, "version")
  if (shop) { mkdirSync(versions); writeFileSync(versionFile, "v13\n") }
  const token = options.gated === true ? randomBytes(18).toString("base64url") : undefined
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? dir, TMPDIR: join(dir, "tmp"),
    ...(token === undefined ? {} : { SHEM_CONSOLE_TEST_TOKEN: token }),
    ...(shop ? { SHEM_CONSOLE_SHOP_VERSION: versionFile } : {})
  }
  const args = [SHEM_BIN, "dev", "--app", app, "--store", join(dir, "store.db"), "--port", "0", "--ports-file", ports,
    "--watch", shop ? versions : dirname(APP), ...(options.gated === true ? ["--host", "0.0.0.0"] : [])]
  const tethered = spawnTethered(args, { cwd: PACKAGE, env, dir })
  const child = tethered.child
  let log = ""
  child.stdout!.on("data", (b) => { log += b })
  child.stderr!.on("data", (b) => { log += b })
  let exited = false
  child.on("exit", () => { exited = true })
  const stop = async () => { await tethered.stop(); rmSync(dir, { recursive: true, force: true }) }
  try {
    for (const until = Date.now() + 60_000; !existsSync(ports); await sleep(25))
      if (exited || Date.now() > until) throw new Error(`shem dev did not start:\n${log}`)
    const info = JSON.parse(readFileSync(ports, "utf8")) as { port: number }
    const url = `http://127.0.0.1:${info.port}`
    const headers: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` }
    // (the module loads in a serve of its own behind dev's port: wait until a listing answers)
    for (const until = Date.now() + 60_000; ; await sleep(50)) {
      const r = await fetchOnce(`${url}/${shop ? "order" : "counter"}?limit=1`, { headers }).catch(() => undefined)
      if (r !== undefined && r.status === 200) break
      if (exited || Date.now() > until) throw new Error(`shem dev did not answer: ${r?.status}\n${log}`)
    }
    if (token !== undefined) {
      const bare = await fetchOnce(`${url}/${shop ? "order" : "counter"}?limit=1`)
      if (bare.status !== 401 && bare.status !== 403) throw new Error(`the gated variant answered ${bare.status} without its token`)
    }
    const post = async (path: string, body: unknown) => {
      const r = await fetchOnce(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
      const text = await r.text()
      if (r.status !== 200) throw new Error(`POST ${path} answered ${r.status}: ${text}`)
      return JSON.parse(text) as unknown
    }
    const seed = options.seed ?? { counters: 3, carts: 2 }
    const shopSeed = seed === "shop" ? await seedShop(url, headers, post, versionFile, () => log, () => exited) : undefined
    if (seed !== "shop") for (let i = 0; i < seed.counters; i++) {
      const { key } = await post("/counter", { start: i * 10 }) as { key: string }
      await post(`/counter/${encodeURIComponent(key)}/add`, { by: 1 })
    }
    if (seed !== "shop") for (let i = 0; i < seed.carts; i++) {
      const { key } = await post("/cart", { owner: `owner-${i}` }) as { key: string }
      await post(`/cart/${encodeURIComponent(key)}/put`, { sku: `sku-${i}`, qty: i + 1 })
    }
    const argv = (more: ReadonlyArray<string>) => [SHEM_BIN, ...more, "--url", url, ...(token === undefined ? [] : ["-H", `Authorization: Bearer ${token}`])]
    const shem = (more: ReadonlyArray<string>) => execFileSync(NODE, argv(more), { cwd: PACKAGE, env, encoding: "utf8" })
    const shemAsync = (more: ReadonlyArray<string>) => new Promise<string>((go, fail) =>
      execFile(NODE, argv(more), { cwd: PACKAGE, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, (e, out, err) =>
        e === null ? go(out) : fail(new Error(`shem ${more.join(" ")}: ${e.message}\n${err}`))))
    return {
      url, token, headers, dir, app, types: shop ? ["order", "payment", "inventory", "shipment"] : ["counter", "cart"], shop: shopSeed,
      log: () => log, pid: child.pid!, post,
      recorded: () => ({ dev: tethered.server, versions: descendants(child.pid!).map(procOf), dir, ports }), shem, shemAsync, stop
    }
  } catch (e) {
    await stop()
    throw e
  }
}

/** `fn` over a fresh `shem dev`, stopped (its PID and descendants) and its folder removed however `fn` ends. */
export const withDev = async <A>(options: StartOptions, fn: (dev: Dev) => Promise<A>): Promise<A> => {
  const dev = await startDev(options)
  try { return await fn(dev) } finally { await dev.stop() }
}

/** A call that may be a defect: its HTTP answer, unread. */
const attempt = async (url: string, path: string, headers: Readonly<Record<string, string>>, body: unknown) => {
  const r = await fetchOnce(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.text() }
}

/** The shop's incident, made by real calls: v13 writes 23 orders' totals as strings (two as ""), v14 writes 7 as
 *  cents and pays all 30 (the 23 are defects), v15 retries the 23 (21 pay; the two "" are defects again). Each order
 *  paid gets a payment charged and a shipment packed; each line reserves stock in the inventory. */
const seedShop = async (
  url: string, headers: Readonly<Record<string, string>>, post: (path: string, body: unknown) => Promise<unknown>,
  versionFile: string, log: () => string, exited: () => boolean
): Promise<ShopSeed> => {
  const path = (type: string, key: string, method: string) => `/${type}/${encodeURIComponent(key)}/${method}`
  const reloadTo = async (version: string) => {
    const before = (log().match(/reloaded in/g) ?? []).length
    writeFileSync(versionFile, `${version}\n`)
    for (const until = Date.now() + 60_000; (log().match(/reloaded in/g) ?? []).length <= before; await sleep(25))
      if (exited() || Date.now() > until) throw new Error(`shem dev did not reload to ${version}:\n${log()}`)
  }
  const line = (id: string, i: number) => ({ sku: `sku-${i % 5}`, qty: 1 + (i % 3), price: SHOP.empty.includes(id) ? "" : `${19 + (i % 7)}.99` })
  const add = async (ids: ReadonlyArray<string>) => {
    for (const [i, id] of ids.entries()) {
      const l = line(id, i)
      await post(path("order", orderKey(id), "add"), l)
      await post(path("inventory", "arg:", "reserve"), { sku: l.sku, qty: l.qty })
    }
  }
  const pay = async (ids: ReadonlyArray<string>) => {
    const ok: Array<string> = [], defect: Array<string> = []
    for (const id of ids) {
      const r = await attempt(url, path("order", orderKey(id), "pay"), headers, {})
      if (r.status === 200) {
        ok.push(id)
        await post(path("payment", `arg:${JSON.stringify({ order: id })}`, "charge"), { amount: JSON.parse(r.body) as number })
        await post(path("shipment", `arg:${JSON.stringify({ order: id })}`, "pack"), {})
      } else defect.push(id)
    }
    return { ok, defect }
  }
  await add(SHOP.legacy)
  await reloadTo("v14")
  await add(SHOP.fresh)
  const v14 = await pay([...SHOP.legacy, ...SHOP.fresh])
  await reloadTo("v15")
  const v15 = await pay(v14.defect)
  return { orders: [...SHOP.legacy, ...SHOP.fresh], defectsOnV14: v14.defect, paidOnV14: v14.ok, fixedOnV15: v15.ok, defectsOnV15: v15.defect }
}
