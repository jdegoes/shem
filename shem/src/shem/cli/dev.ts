/**
 * `shem dev`: `shem serve` that reloads the application when its sources change, keeping its store (ticket 58). Each
 * reload is a deploy (guides/deploys.md): the application stops as `serve` stops (pending work kept, open exchanges
 * cut) and the new code starts over the same store, which resumes that work.
 *
 * Node caches ES modules, so new code loads fresh only in a new process: each version of the application runs in a
 * `shem serve` of its own (bin/shem.mjs, on a loopback port it picks), and dev's own listener (serve's `listening`, on
 * the port held for the whole session, with serve's `Host` check) forwards each request to the one running. A reload:
 * the build, if one is named; the module checked in a process of its own (`shem list`: it loads, and is `Cli.app`);
 * only then the running serve stopped and, once it has exited (one process per store), the new one started. Requests
 * arriving meanwhile wait for it. A build or load that fails leaves the running one serving; a start that fails leaves
 * none, and every request is answered 503 in plain text until the next good change.
 */
import { Console, Effect, Option, Path, Queue, Schedule } from "effect"
import { Command, Flag } from "effect/cli"
import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, watch } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { Application, modulePath } from "./app.js"
import { Done, firstLine, mistake } from "./errors.js"
import { root } from "./shared.js"
import {
  Cut, hangupStops, hostFlag, isLoopback, jsonFlag, listening, memoryFlag, portFlag, portsFileFlag, portsFileWritten, secondSignalExits, servable,
  shownModule, stopsOnRequest, storeFlag, urlOf
} from "./serve.js"

const watchFlag = Flag.String("watch").pipe(Flag.withMetavar("path"),
  Flag.withDescription("watch this file or folder (repeatable; default: the app's package folder, less node_modules, .git, .shem and the build's output)"),
  Flag.atLeast(0))
const buildFlag = Flag.String("build").pipe(Flag.withMetavar("cmd"),
  Flag.withDescription("build before each reload (default: \"shem\": {\"build\": ...} in package.json, else none)"), Flag.optional)

/** The `shem` command each version of the application is served by (dist/src/shem/cli/dev.js, four folders down). */
const bin = fileURLToPath(new URL("../../../../bin/shem.mjs", import.meta.url))
/** How long changes must be quiet before a reload starts. */
const QUIET_MS = 250
/** How often what is watched is scanned, besides when the file system reports a change. */
const SCAN_MS = 500
/** The environment of the processes dev starts: its own, less what would pick another application or deployment
 *  (dev gives them the module with --app). */
const childEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env }
  delete env.SHEM_APP; delete env.SHEM_URL; delete env.SHEM_TARGET
  return env
}
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
const shemLine = (line: string) => line.startsWith("shem: ") ? line.slice(6) : line

/** The package folder: the nearest package.json's at or above the module's folder, and its `"shem": {"build"}`. */
const packageOf = (module: string) => Effect.gen(function* () {
  for (let dir = dirname(module); ; dir = dirname(dir)) {
    const file = join(dir, "package.json")
    if (existsSync(file)) {
      let pkg: unknown
      try { pkg = JSON.parse(readFileSync(file, "utf8")) } catch { return yield* mistake(`${file} is not JSON`) }
      const shem = (pkg as { shem?: unknown }).shem
      const build = typeof shem === "object" && shem !== null && !Array.isArray(shem) ? (shem as { build?: unknown }).build : undefined
      if (build !== undefined && (typeof build !== "string" || build.trim() === ""))
        return yield* mistake(`${file}: "shem": {"build": ...} is not a command (a non-empty string)`)
      return { dir, build: Option.fromUndefinedOr(build as string | undefined) }
    }
    if (dirname(dir) === dir) return { dir: dirname(module), build: Option.none<string>() }
  }
})

/** A command's output passed to stderr as it comes, and kept: its first line that says something (not npm's `> `
 *  echo of the script), for a failure line. */
const passedThrough = (child: ChildProcess) => {
  let first: string | undefined, rest = ""
  const on = (b: Buffer) => {
    process.stderr.write(b)
    if (first !== undefined) return
    const lines = (rest + b.toString("utf8")).split("\n")
    rest = lines.pop() ?? ""
    first = lines.map((l) => l.trim()).find((l) => l !== "" && !l.startsWith(">"))
  }
  child.stdout?.on("data", on)
  child.stderr?.on("data", on)
  return () => first ?? (rest.trim() === "" ? undefined : rest.trim())
}

/** The build: `cmd` in a shell in the package folder, its output on stderr; its first line if it fails. Interrupted
 *  (dev stopped), it is killed. */
const built = (cmd: string, cwd: string) => Effect.callback<void, string>((resume) => {
  const child = spawn(cmd, { cwd, shell: true, stdio: ["ignore", "pipe", "pipe"] })
  const first = passedThrough(child)
  child.on("error", (e) => resume(Effect.fail(`the build did not run: ${firstLine(e)}`)))
  child.on("close", (code, signal) => resume(code === 0 ? Effect.void
    : Effect.fail(first() ?? `the build ${signal === null ? `exited with code ${code}` : `was stopped (${signal})`}`)))
  return Effect.sync(() => { child.kill("SIGTERM") })
})

/** The module checked in a process of its own (`shem list --app`): it loads, and default-exports `Cli.app`. Else the
 *  line `shem list` said. */
const loads = (module: string) => Effect.callback<void, string>((resume) => {
  const child = spawn(process.execPath, [bin, "list", "--app", module], { env: childEnv(), stdio: ["ignore", "ignore", "pipe"] })
  let err = ""
  child.stderr.on("data", (b) => { err += b })
  child.on("error", (e) => resume(Effect.fail(firstLine(e))))
  child.on("close", (code) => resume(code === 0 ? Effect.void
    : Effect.fail(shemLine(err.split("\n").find((l) => l.startsWith("shem: ")) ?? `the module could not be checked (exit ${code})`))))
  return Effect.sync(() => { child.kill("SIGTERM") })
})

/** One version of the application: a `shem serve` of its own, on a loopback port; what its ports file says. */
interface Version {
  readonly child: ChildProcess
  readonly url: string
  readonly info: Record<string, unknown>
  readonly exited: Promise<number>
  /** Whether dev stopped it (a reload, or dev's own stop), not it itself. */
  stopped: boolean
}
/** A version started: `shem serve --port 0` with a ports file in `tmp`, over the module's store; it is ready (listening,
 *  its Layer built) when the file is there. Its stderr passes to dev's, less its start line and memory note (dev says
 *  its own); its stdout (the application's own printing) to stderr too, as stdout is dev's results. Not ready, its
 *  first `shem:` line. It runs in its own process group (a terminal's Ctrl-C reaches dev alone, which stops it) and
 *  with an IPC channel (it stops when dev ends, even killed). */
const started = (module: string, tmp: string, n: number, flags: ReadonlyArray<string>) => Effect.callback<Version, string>((resume) => {
  const ports = join(tmp, `serve-${n}.json`)
  const child = spawn(process.execPath, [bin, "serve", "--port", "0", "--host", "127.0.0.1", "--ports-file", ports, "--app", module, ...flags],
    { env: childEnv(), stdio: ["ignore", "pipe", "pipe", "ipc"], detached: true })
  const exited = new Promise<number>((done) => child.on("exit", (code, signal) => done(code ?? (signal === null ? -1 : 128))))
  let said: string | undefined, rest = ""
  child.stdout!.on("data", (b: Buffer) => process.stderr.write(b))
  child.stderr!.on("data", (b: Buffer) => {
    const lines = (rest + b.toString("utf8")).split("\n")
    rest = lines.pop() ?? ""
    for (const l of lines) {
      if (/^shem: serving .* \(Ctrl-C stops\)$/.test(l) || l.startsWith("shem: note: this application is on ShemProvider.memory")) continue
      if (said === undefined && l.startsWith("shem: ")) said = shemLine(l)
      process.stderr.write(`${l}\n`)
    }
  })
  child.on("error", (e) => resume(Effect.fail(`could not start shem serve: ${firstLine(e)}`)))
  const timer = setInterval(() => {
    if (!existsSync(ports)) return
    clearInterval(timer)
    const info = JSON.parse(readFileSync(ports, "utf8")) as Record<string, unknown>
    resume(Effect.succeed({ child, url: info.url as string, info, exited, stopped: false }))
  }, 25)
  void exited.then((code) => {
    if (existsSync(ports)) return
    clearInterval(timer)
    resume(Effect.fail(said ?? `the application exited with code ${code} before it served`))
  })
  return Effect.promise(() => { clearInterval(timer); return stop({ child, exited } as Version) })
})
/** A version stopped as `serve` stops (SIGTERM: its pending work kept, its exchanges cut), once it has exited;
 *  killed if it has not within ten seconds. */
const stop = async (v: Pick<Version, "child" | "exited"> & { stopped?: boolean }): Promise<void> => {
  v.stopped = true
  if (v.child.exitCode !== null || v.child.signalCode !== null) return
  v.child.kill("SIGTERM")
  const killed = setTimeout(() => v.child.kill("SIGKILL"), 10_000)
  await v.exited
  clearTimeout(killed)
}

/** What answers a request now: a version's URL, or none (why, for the 503). Pending while a version starts. */
type Answering = { readonly _tag: "Serving"; readonly url: string } | { readonly _tag: "None"; readonly why: string }

export const dev = Command.make("dev", {
  watch: watchFlag, build: buildFlag, port: portFlag, host: hostFlag, store: storeFlag, memory: memoryFlag, portsFile: portsFileFlag, json: jsonFlag
}, ({ port, host, store, memory, portsFile, json, watch: watched, build }) => Effect.gen(function* () {
  const shared = yield* root
  const paths = yield* Path.Path
  if (Option.isSome(yield* Application)) return yield* mistake("dev reloads the application from its module's file: give --app <module>")
  if (Option.isSome(build) && build.value.trim() === "") return yield* mistake("--build is empty: give the command that builds the module (or leave out --build)")
  for (const w of watched) if (!existsSync(resolve(w))) return yield* mistake(`--watch ${w}: no such file or folder`)
  // (the build, before anything loads the module: a fresh clone's built module is not there yet)
  const found = yield* modulePath(shared.app)
  const pkg = Option.isSome(found) ? Option.some(yield* packageOf(found.value.path)) : Option.none<{ dir: string; build: Option.Option<string> }>()
  const command = Option.isSome(build) ? build : Option.flatMap(pkg, (p) => p.build)
  const firstBuild = Option.isNone(command) || Option.isNone(pkg) ? Effect.void : Effect.catch(built(command.value, pkg.value.dir),
    (error) => Effect.andThen(Console.error(`shem: the build failed: ${error}`), Effect.fail(new Done({ code: 3 }))))
  const { path: located } = yield* servable("dev", port, store, memory, firstBuild)
  const module = (located as Option.Some<string>).value
  const flags = [...Option.match(store, { onNone: () => [], onSome: (s) => ["--store", paths.resolve(s)] }), ...(memory ? ["--memory"] : [])]
  const ports = Option.map(portsFile, (f) => paths.resolve(f))
  const packageDir = Option.match(pkg, { onNone: () => dirname(module), onSome: (p) => p.dir })
  const roots = watched.length > 0 ? watched.map((w) => resolve(w)) : [packageDir]
  // (with a build, the built module's folder is the build's to write: left out, unless it is a watched folder itself,
  // when only the module is)
  const leftOut = Option.isNone(command) ? [] : roots.includes(dirname(module)) ? [module] : [dirname(module)]
  const relevant = (file: string) => {
    if (basename(file) === "node_modules" || basename(file) === ".git" || basename(file) === ".shem") return false
    if (Option.isSome(ports) && file === ports.value) return false
    return !leftOut.some((x) => file === x || file.startsWith(`${x}${sep}`))
  }
  /** What is watched, each file's size and modification time: a change is a difference between two of these (so a
   *  change reported twice, or late, as macOS does under load, is one, and none is lost to a late watch). */
  const snapshot = (): Map<string, string> => {
    const files = new Map<string, string>()
    const visit = (path: string, top: boolean) => {
      if (!top && !relevant(path)) return
      let st
      try { st = statSync(path) } catch { return }
      if (!st.isDirectory()) { files.set(path, `${st.mtimeMs}:${st.size}`); return }
      let names: Array<string>
      try { names = readdirSync(path) } catch { return }
      for (const name of names) visit(join(path, name), false)
    }
    for (const r of roots) visit(r, true)
    return files
  }
  const same = (a: Map<string, string>, b: Map<string, string>) => a.size === b.size && [...a].every(([f, v]) => b.get(f) === v)

  let stopping = false
  let loopbackOnly = true
  let settle: (a: Answering) => void = () => {}
  let answering = new Promise<Answering>((go) => { settle = go })
  const hold = () => { answering = new Promise<Answering>((go) => { settle = go }) }
  /** A request, forwarded to the version running (waiting while one starts); 503 in plain text if none is. */
  const forwarded = async (request: Request): Promise<Response> => {
    const now = await answering
    if (now._tag === "None") return new Response(`${now.why}\n`, { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } })
    const at = new URL(request.url)
    const headers = new Headers(request.headers)
    for (const h of ["host", "connection", "keep-alive", "transfer-encoding"]) headers.delete(h)
    try {
      return await fetch(`${now.url}${at.pathname}${at.search}`, { method: request.method, headers, body: request.body, duplex: "half", signal: request.signal, redirect: "manual" } as RequestInit)
    } catch (e) {
      throw new Cut(firstLine(e))
    }
  }

  return yield* Effect.scoped(Effect.gen(function* () {
    const arm = yield* secondSignalExits
    yield* hangupStops
    const tmp = yield* Effect.acquireRelease(Effect.sync(() => mkdtempSync(join(tmpdir(), "shem-dev-"))),
      (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })))
    const server = yield* listening(forwarded, port, host, () => loopbackOnly, () => stopping)
    const address = server.address() as AddressInfo
    loopbackOnly = isLoopback(address.address)
    const url = urlOf(address)
    yield* Effect.addFinalizer((exit) => Effect.andThen(Effect.sync(() => { stopping = true }), arm(exit)))

    // the version running, stopped when dev stops (and when this process exits, however it does)
    let n = 0
    let current: Version | undefined
    const backstop = () => { if (current !== undefined && current.child.exitCode === null) current.child.kill("SIGTERM") }
    process.on("exit", backstop)
    yield* Effect.addFinalizer(() => Effect.promise(async () => { process.off("exit", backstop); if (current !== undefined) await stop(current) }))
    const watchExit = (v: Version) => void v.exited.then((code) => {
      if (v.stopped || v !== current || stopping) return
      current = undefined
      process.stderr.write(`shem: the application stopped (exit ${code}); no application is serving until the next good change\n`)
      hold()
      settle({ _tag: "None", why: `shem dev: the application stopped (exit ${code}); it serves again at the next good change` })
    })
    let last = snapshot()
    const first = yield* Effect.catch(started(module, tmp, ++n, flags), () => Effect.fail(new Done({ code: 3 })))
    current = first
    watchExit(first)
    settle({ _tag: "Serving", url: first.url })
    const provider = first.info.provider as string
    const memoryProvider = provider === "memory"

    const info = { url, port: address.port, host: address.address, provider, store: first.info.store ?? null, app: module, pid: process.pid }
    yield* Console.error(`shem: serving ${shownModule(paths, located)} at ${url} on ${provider} (Ctrl-C stops)`)
    if (memoryProvider) yield* Console.error("shem: note: this application is on ShemProvider.memory: nothing it keeps outlives the server, or a reload")
    if (!loopbackOnly) yield* Console.error(`shem: warning: dev verifies no request: anyone who can reach ${address.address} port ${address.port} can call every actor and function`)
    if (json) yield* Console.log(JSON.stringify(info))

    // the watch: a scan of what is watched when the file system reports a change, and every half second (a report
    // can come late, or never); each difference offered, and a reload once they are quiet
    const changes = yield* Queue.unbounded<void>()
    const scan = Effect.sync(() => {
      const now = snapshot()
      if (!same(last, now)) { last = now; Queue.offerUnsafe(changes, undefined) }
    })
    for (const r of roots) {
      const folder = statSync(r).isDirectory()
      yield* Effect.acquireRelease(Effect.sync(() => watch(folder ? r : dirname(r), { recursive: folder }, () => Effect.runSync(scan))),
        (w) => Effect.sync(() => w.close()))
    }
    yield* Effect.forkScoped(Effect.repeat(scan, Schedule.spaced(SCAN_MS)))
    // (a change while the first version started)
    yield* scan
    const report = (stage: "build" | "load" | "start", error: string) => Effect.gen(function* () {
      const after = stage === "start" || current === undefined
        ? "no application is serving until the next good change" : "still serving the previous code"
      yield* Console.error(`shem: reload failed: ${error}; ${after}`)
      if (json) yield* Console.log(JSON.stringify({ reloaded: false, stage, error }))
    })
    const reload = Effect.gen(function* () {
      const began = Date.now()
      if (Option.isSome(command)) {
        const b = yield* Effect.result(built(command.value, packageDir))
        if (b._tag === "Failure") return yield* report("build", b.failure)
      }
      const buildMs = Date.now() - began
      const l = yield* Effect.result(loads(module))
      if (l._tag === "Failure") return yield* report("load", l.failure)
      // the swap: requests wait; the running version stops (its store closed) before the new one opens it
      hold()
      if (current !== undefined) { const old = current; yield* Effect.promise(() => stop(old)) }
      current = undefined
      const next = yield* Effect.result(started(module, tmp, ++n, flags))
      if (next._tag === "Failure") {
        settle({ _tag: "None", why: `shem dev: the new code did not start (${next.failure}); it serves again at the next good change` })
        return yield* report("start", next.failure)
      }
      current = next.success
      watchExit(next.success)
      settle({ _tag: "Serving", url: next.success.url })
      const ms = Date.now() - began
      yield* Console.error(`shem: reloaded in ${seconds(ms)}${Option.isSome(command) ? ` (build ${seconds(buildMs)})` : ""}`)
      if (next.success.info.provider === "memory") yield* Console.error("shem: note: this application is on ShemProvider.memory: the reload started it empty")
      if (json) yield* Console.log(JSON.stringify({ reloaded: true, ms }))
    })
    const quiet: Effect.Effect<void> = Effect.gen(function* () {
      for (;;) {
        yield* Effect.sleep(QUIET_MS)
        // (scanned now, not left to a late report: quiet means nothing changed since the last look)
        yield* scan
        if ((yield* Queue.clear(changes)).length === 0) return
      }
    })
    yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.andThen(Queue.take(changes), quiet), reload)))

    // (last: the ports file is the readiness signal, written once for the session)
    if (Option.isSome(ports)) yield* portsFileWritten(ports.value, info)
    return yield* Effect.callback<never>((resume) => { server.on("error", (e) => resume(Effect.die(e))) })
  })).pipe(stopsOnRequest)
})).pipe(Command.withDescription("serve the application and reload it when its sources change, keeping its store: each reload is a deploy of the new code"),
  Command.withExamples([
    { command: "shem dev --build \"npm run build\"", description: "serve on http://127.0.0.1:8787; build and reload on each change" },
    { command: "shem dev", description: "with tsc --watch running elsewhere (or a .ts module): each emitted file reloads" },
    { command: "shem dev --json", description: "for agents: the start object, then {\"reloaded\":true,\"ms\":...} or {\"reloaded\":false,\"stage\":...,\"error\":...} per reload" }
  ]))
