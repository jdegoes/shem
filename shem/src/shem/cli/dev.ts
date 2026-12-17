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
 * none, and every request is answered 503 in plain text until the next good change. The versions, the forwarding and
 * the restart route (`shem restart`, ticket 72) are `versions.ts`'s, shared with `serve`; a restart and a reload run
 * one at a time.
 */
import { Console, Effect, Option, Path, Queue, Schedule } from "effect"
import { Command, Flag } from "effect/cli"
import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, watch } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve, sep } from "node:path"
import { Application, modulePath } from "./module.js"
import { FRONT, frontValue, lockOf, shownPath } from "./provider.js"
import { Done, firstLine, JsonMessages, mistake, say, shemTextOf } from "./errors.js"
import { root } from "./shared.js"
import {
  hangupStops, hostFlag, isLoopback, listening, memoryFlag, portFlag, portsFileFlag, portsFileWritten, secondSignalExits, servable,
  shownModule, stopsOnRequest, storeFlag, urlOf, versionFlags, INSPECTION, inspectionModeOf
} from "./serve.js"
import { bin, childEnv, front, seconds, shemLine, started } from "./versions.js"

const watchFlag = Flag.String("watch").pipe(Flag.withMetavar("path"),
  Flag.withDescription("watch this file or folder (repeatable; default: the app's package folder, less node_modules, .git, .shem and the build's output)"),
  Flag.atLeast(0))
const buildFlag = Flag.String("build").pipe(Flag.withMetavar("cmd"),
  Flag.withDescription("build before each reload (default: \"shem\": {\"build\": ...} in package.json, else none)"), Flag.optional)

/** How long changes must be quiet before a reload starts. */
const QUIET_MS = 250
/** How often what is watched is scanned, besides when the file system reports a change. */
const SCAN_MS = 500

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
    : Effect.fail(shemLine(err.split("\n").find((l) => shemTextOf(l) !== undefined) ?? `the module could not be checked (exit ${code})`))))
  return Effect.sync(() => { child.kill("SIGTERM") })
})

export const dev = Command.make("dev", {
  watch: watchFlag, build: buildFlag, port: portFlag, host: hostFlag, store: storeFlag, memory: memoryFlag, portsFile: portsFileFlag
}, ({ port, host, store, memory, portsFile, watch: watched, build }) => Effect.gen(function* () {
  const shared = yield* root
  const json = shared.json
  const paths = yield* Path.Path
  if (Option.isSome(yield* Application)) return yield* mistake("dev reloads the application from its module's file: give --app <module>")
  if (Option.isSome(build) && build.value.trim() === "") return yield* mistake("--build is empty: give the command that builds the module (or leave out --build)")
  for (const w of watched) if (!existsSync(resolve(w))) return yield* mistake(`--watch ${w}: no such file or folder`)
  // (the build, before anything loads the module: a fresh clone's built module is not there yet)
  const found = yield* modulePath(shared.app)
  const pkg = Option.isSome(found) ? Option.some(yield* packageOf(found.value.path)) : Option.none<{ dir: string; build: Option.Option<string> }>()
  const command = Option.isSome(build) ? build : Option.flatMap(pkg, (p) => p.build)
  const firstBuild = Option.isNone(command) || Option.isNone(pkg) ? Effect.void : Effect.catch(built(command.value, pkg.value.dir),
    (error) => Effect.andThen(say("not-started", `the build failed: ${error}`), Effect.fail(new Done({ code: 3 }))))
  const { path: located, home } = yield* servable("dev", port, store, memory, firstBuild)
  const module = (located as Option.Some<string>).value
  // (each version's serve chooses the provider as serve does: these flags, else $SHEM_PROVIDER, package.json, sqlite)
  const flags = versionFlags(paths, store, memory, shared.provider, shared.golemServer)
  const ports = Option.map(portsFile, (f) => paths.resolve(f))
  const packageDir = Option.match(pkg, { onNone: () => dirname(module), onSome: (p) => p.dir })
  const roots = watched.length > 0 ? watched.map((w) => resolve(w)) : [packageDir]
  // (with a build, the built module's folder is the build's to write: left out, unless it is a watched folder itself,
  // when only the module is)
  const leftOut = Option.isNone(command) ? [] : roots.includes(dirname(module)) ? [module] : [dirname(module)]
  // (the store each version serves on, SQLite's files beside it and the file the version holds it by: written by the
  // application, not changed by the developer (a store in the package folder, --provider sqlite:<file>, reloaded at
  // each write and each start, cutting the calls in flight))
  let storeFiles: ReadonlyArray<string> = []
  const storeOf = (v: { readonly info: Record<string, unknown> }) => {
    const s = v.info.store
    storeFiles = typeof s === "string" ? [...["", "-wal", "-shm", "-journal"].map((x) => `${s}${x}`), lockOf(s)] : []
  }
  const relevant = (file: string) => {
    if (basename(file) === "node_modules" || basename(file) === ".git" || basename(file) === ".shem") return false
    if (Option.isSome(ports) && file === ports.value) return false
    if (storeFiles.includes(file)) return false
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
  return yield* Effect.scoped(Effect.gen(function* () {
    const arm = yield* secondSignalExits
    yield* hangupStops
    const tmp = yield* Effect.acquireRelease(Effect.sync(() => mkdtempSync(join(tmpdir(), "shem-dev-"))),
      (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })))
    // (the front, made once listening: its finalizer, stopping the version running, runs before the listener closes)
    let forwarded = (_: Request): Promise<Response> => new Promise<never>(() => {})
    const server = yield* listening((r) => forwarded(r), port, host, () => loopbackOnly, () => stopping)
    const address = server.address() as AddressInfo
    loopbackOnly = isLoopback(address.address)
    const url = urlOf(address)
    // (each version holds the store in this front's name: its URL and pid)
    process.env[FRONT] = frontValue(url, home)
    // (who may inspect, by where dev listens: its versions listen on loopback behind it, serve's rule)
    process.env[INSPECTION] = inspectionModeOf(loopbackOnly, false)
    yield* Effect.addFinalizer((exit) => Effect.andThen(Effect.sync(() => { stopping = true }), arm(exit)))

    // the version running, stopped when dev stops (and when this process exits, however it does)
    let n = 0
    const jsonLines = yield* JsonMessages
    const start = () => started(module, tmp, ++n, flags, false, jsonLines)
    const f = yield* front({ start, command: "dev", until: "the next good change", json: jsonLines })
    forwarded = f.forwarded
    let last = snapshot()
    const first = yield* Effect.catch(start(), () => Effect.fail(new Done({ code: 3 })))
    f.serving(first)
    storeOf(first)
    // (what was seen before the store was known, less it)
    last = new Map([...last].filter(([file]) => relevant(file)))
    const provider = first.info.provider as string
    const memoryProvider = provider === "memory"

    const info = { url, port: address.port, host: address.address, provider, store: first.info.store ?? null, app: module, pid: process.pid }
    const storeShown = typeof first.info.store === "string" ? ` ${shownPath(first.info.store)}` : ""
    yield* say("step", `serving ${shownModule(paths, located)} at ${url} on ${provider}${storeShown} (Ctrl-C stops)`)
    if (memoryProvider) yield* say("note", "note: this application is on ShemProvider.memory: nothing it keeps outlives the server, or a reload")
    if (!loopbackOnly) yield* say("note", `warning: dev verifies no request: anyone who can reach ${address.address} port ${address.port} can call every actor and function`)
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
      const after = stage === "start" || f.current() === undefined
        ? "no application is serving until the next good change" : "still serving the previous code"
      yield* say("failed", `reload failed: ${error}; ${after}`)
      if (json) yield* Console.log(JSON.stringify({ reloaded: false, stage, error }))
    })
    const reload = f.swap(Effect.gen(function* () {
      const began = Date.now()
      if (Option.isSome(command)) {
        const b = yield* Effect.result(built(command.value, packageDir))
        if (b._tag === "Failure") return yield* report("build", b.failure)
      }
      const buildMs = Date.now() - began
      const l = yield* Effect.result(loads(module))
      if (l._tag === "Failure") return yield* report("load", l.failure)
      // the swap: requests wait; the running version stops (its store closed) before the new one opens it
      yield* f.stopCurrent("stop")
      const next = yield* Effect.result(start())
      if (next._tag === "Failure") {
        f.none(`shem dev: the new code did not start (${next.failure}); it serves again at the next good change`)
        return yield* report("start", next.failure)
      }
      f.serving(next.success)
      storeOf(next.success)
      const ms = Date.now() - began
      yield* say("step", `reloaded in ${seconds(ms)}${Option.isSome(command) ? ` (build ${seconds(buildMs)})` : ""}`)
      if (next.success.info.provider === "memory") yield* say("note", "note: this application is on ShemProvider.memory: the reload started it empty")
      if (json) yield* Console.log(JSON.stringify({ reloaded: true, ms }))
    }))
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
