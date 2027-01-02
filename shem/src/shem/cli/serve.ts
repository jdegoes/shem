/**
 * `shem serve`: the application's `Http.handler` on a local port until it is stopped (SIGINT, SIGTERM, SIGHUP), so every other
 * command reaches it with `--url`, and what `create`, `submit` and `trigger` leave, and timers, live as long as it runs
 * (on a store, across its restarts). It verifies no request, so it listens on 127.0.0.1 unless told otherwise, and,
 * bound to loopback, answers only requests addressed to a loopback name (the `Host` check, against DNS rebinding,
 * decision 496). Its inspection routes (`shem actors`, decision 496) are open bound to loopback, and beyond it answer
 * only what the module's `inspection` verifier (`Cli.app`'s option) accepts, 403 without one; `--no-inspect` turns
 * them off everywhere. A reverse proxy in front of a loopback `serve` exposes them as it exposes calls (decision 501). A stop leaves the calls' pending work in the store, where it resumes at the next start: it closes the
 * listener, cuts the open exchanges without interrupting their calls, and closes the provider's scope; then exit 0.
 *
 * A module is served in a process of its own (a version, `versions.ts`, as `dev` serves each of its own), behind this
 * one, which holds the port and forwards each request: so `shem restart` (ticket 72) can stop it, or kill it as a
 * crash does, and start it again over the same store while the port and URL stay. A version is a `serve` itself,
 * told by its IPC channel, and serves its application in its own process; so does a `serve` of an application given
 * to `Cli.run` in place of a module (nothing to start again: its restart route refuses, exit 2).
 */
import { Console, Effect, Exit, FileSystem, Layer, Option, Path, Stdio } from "effect"
import { Command, Flag } from "effect/cli"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { appKey } from "./app.js"
import { type Located, locatedApplicationOf, NO_MODULE } from "./module.js"
import { formOf, FRONT, frontValue, holdStore, shownPath } from "./provider.js"
import { Done, firstLine, JsonMessages, mistake, say } from "./errors.js"
import { root } from "./shared.js"
import { runOf, started } from "./transport.js"
import { inspectionPath, notEnabled } from "../internal/inspection.js"
import type { Verifier } from "../Http.js"
import { EVICT_PATH, front, RESTART_HEADER, RESTART_PATH, started as startedVersion } from "./versions.js"
import { guardKeepAlive } from "../internal/keep-alive.js"
import { endToEndHeaders, endToEndRequestHeaders } from "../internal/hop-by-hop.js"

/** Whether `serve` stopped as asked (a signal), its scope closed: `main` then exits 0, not 130. */
let stoppedOnRequest = false
export const servedUntilStopped = (): boolean => stoppedOnRequest
/** A server's scope, closed by a signal: `main` exits 0 (`serve`'s, and `dev`'s). */
export const stopsOnRequest = <A, E, R>(e: Effect.Effect<A, E, R>) => e.pipe(Effect.onInterrupt(() => Effect.sync(() => { stoppedOnRequest = true })))

export const portFlag = Flag.Int("port").pipe(Flag.withMetavar("n"), Flag.withDescription("the port (default 8787; 0 picks a free one)"), Flag.withDefault(8787))
export const hostFlag = Flag.String("host").pipe(Flag.withMetavar("addr"),
  Flag.withDescription("the address to listen on (default 127.0.0.1; serve verifies no request)"), Flag.withDefault("127.0.0.1"))
export const storeFlag = Flag.String("store").pipe(Flag.withMetavar("file"),
  Flag.withDescription("the SQLite store (default .shem/store.db beside the package.json naming the module), for a module that leaves its provider out; --provider sqlite:<file>"), Flag.optional)
export const memoryFlag = Flag.Boolean("memory").pipe(Flag.withDescription("no store, for a module that leaves its provider out: nothing outlives the server"), Flag.withoutNegation, Flag.withDefault(false))
export const portsFileFlag = Flag.String("ports-file").pipe(Flag.withMetavar("file"),
  Flag.withDescription("written once listening: {\"url\", \"port\", \"host\", \"provider\", \"store\", \"app\", \"pid\"}; removed on a stop"), Flag.optional)

export const noInspectFlag = Flag.Boolean("no-inspect").pipe(
  Flag.withDescription("turn the inspection routes off (shem actors and the like: 403), even bound to loopback"), Flag.withoutNegation, Flag.withDefault(false))
/**
 * Who may use the inspection routes (decision 496): `open`, anyone (bound to loopback, where only this machine reaches
 * the port, and the Host check keeps web pages out); `module`, only what the module's `inspection` verifier accepts
 * (beyond loopback: none without one, 403); `off` (`--no-inspect`), no one (403). A front (serve's, dev's) tells its
 * versions in `INSPECTION`, as each listens on loopback behind it.
 */
export type InspectionMode = "open" | "module" | "off"
export const INSPECTION = "SHEM_SERVE_INSPECTION"
export const inspectionModeOf = (loopback: boolean, noInspect: boolean): InspectionMode => noInspect ? "off" : loopback ? "open" : "module"
/** The inspection verifier and gate of an application `serve` runs, by its mode (read at each request, as the mode is
 *  known once listening): the verifier `started` builds the handler with, and the handler wrapped, answering 403 where
 *  no one may inspect. */
export const inspectionGate = (mode: () => InspectionMode | undefined, own: Verifier | undefined) => ({
  verifier: ((request, body) => mode() === "open" ? Effect.succeed(true) : own !== undefined && mode() === "module" ? own(request, body) : Effect.succeed(false)) satisfies Verifier,
  gate: (handle: (request: Request) => Promise<Response>) => (request: Request): Promise<Response> => {
    const m = mode()
    if ((m === "off" || (m === "module" && own === undefined)) && inspectionPath(request.method, new URL(request.url)) !== undefined) return Promise.resolve(notEnabled())
    return handle(request)
  }
})
/** An address a loopback interface answers on. */
export const isLoopback = (address: string) => /^127\./.test(address) || address === "::1" || /^::ffff:127\./i.test(address)
/** The names a request to a loopback server may be addressed to (its `Host`, the port aside). */
const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"])
const hostNameOf = (host: string): string => (/^\[[^\]]*\]/.exec(host)?.[0] ?? host.replace(/:\d*$/, "")).toLowerCase()
/** Whether the command line gave `--<flag>` itself (not its environment fallback, which `serve` leaves alone). */
const gives = (flag: string, args: ReadonlyArray<string>) => {
  const end = args.indexOf("--")
  return (end < 0 ? args : args.slice(0, end)).some((a) => a === `--${flag}` || a.startsWith(`--${flag}=`))
}

/** An exchange cut off: the connection is cut, not answered (`dev`'s handler rejects with it when the application
 *  answering is stopped under it). */
export class Cut extends Error {}

/** Node's HTTP server around the handler, listening; not listening is exit 3, said. `stopping` holds back the abort
 *  a cut exchange would send its call (a stop keeps the call's pending work). */
export const listening = (handle: (request: Request) => Promise<Response>, port: number, host: string, loopbackOnly: () => boolean, stopping: () => boolean) =>
  Effect.acquireRelease(Effect.callback<Server, Done>((resume) => {
    const server = createServer((req, res) => {
      // (bound to loopback, a request whose Host is no loopback name is refused, against DNS rebinding: a page from
      // evil.example whose name resolves to 127.0.0.1 sends its own Host)
      if (loopbackOnly() && !LOOPBACK_NAMES.has(hostNameOf(req.headers.host ?? ""))) {
        req.resume()
        res.writeHead(403, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: `this server answers only requests addressed to localhost, 127.0.0.1 or [::1], not ${JSON.stringify(req.headers.host ?? "")}` }))
        return
      }
      // (from the path alone, as shem-cluster's port: an absolute-form target or an odd Host makes no URL)
      const path = (req.url ?? "/").replace(/^[a-z]+:\/\/[^/]*/i, "") || "/"
      let url: URL
      try { if (!path.startsWith("/")) throw new Error("not a path"); url = new URL(`http://localhost${path}`) } catch { res.writeHead(400).end(); return }
      // (without the connection's own headers, both ways, RFC 9110 7.6.1: `hop-by-hop.ts`, ticket 509)
      const headers = endToEndRequestHeaders(req.headers)
      const abort = new AbortController()
      res.on("close", () => { if (!res.writableFinished && !stopping()) abort.abort() })
      const hasBody = req.method !== "GET" && req.method !== "HEAD"
      let request: Request
      try { request = new Request(url, { method: req.method ?? "GET", headers, signal: abort.signal, ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {}) } as RequestInit) }
      catch { res.writeHead(400).end(); return }
      handle(request).then(async (response) => {
        res.writeHead(response.status, endToEndHeaders(response.headers))
        // (the headers sent at once, before any of the body: a stream with nothing to say yet, `GET /?events`, is answered)
        res.flushHeaders()
        // (written as the client takes it, so a slow client holds a stream back)
        if (response.body) for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          if (res.destroyed) break
          if (!res.write(chunk)) await new Promise<void>((go) => { const on = () => { res.off("drain", on); res.off("close", on); go() }; res.on("drain", on); res.on("close", on) })
        }
        res.end()
      }).catch((e) => {
        // (a body cut off midway, or an exchange cut (`Cut`, dev's when the application behind it stops): the
        // connection is cut, so the client knows it lost the answer, rather than ended with a short one)
        if (res.headersSent || e instanceof Cut) { res.destroy(); return }
        res.writeHead(500); res.end(String(e))
      })
    })
    // (an idle connection closed only once idle: a request sent on it as its timeout ran is read, not reset, ticket 117)
    guardKeepAlive(server)
    server.once("error", (e: NodeJS.ErrnoException) => {
      const why = e.code === "EADDRINUSE" ? "the port is in use" : e.code === "EACCES" ? "permission denied" : e.code === "EADDRNOTAVAIL" ? "this machine has no such address"
        : e.code === "ENOTFOUND" || e.code === "EAI_AGAIN" ? "no such host" : firstLine(e)
      resume(Effect.andThen(say("not-started", `cannot listen on ${host}:${port}: ${why}`), Effect.fail(new Done({ code: 3 }))))
    })
    server.listen(port, host, () => resume(Effect.succeed(server)))
  }), (server) => Effect.callback<void>((resume) => { server.closeAllConnections(); server.close(() => resume(Effect.void)) }))

/** What `serve` and `dev` (`command`) refuse, then the application found: the module loaded (exit 2 if none). */
export const servable = (command: "serve" | "dev", port: number, store: Option.Option<string>, memory: boolean,
  /** run once the command line is accepted, before the module loads (`dev`'s first build) */
  before: Effect.Effect<void, Done> = Effect.void) => Effect.gen(function* () {
  const shared = yield* root
  const args = yield* Effect.flatMap(Effect.service(Stdio.Stdio), (s) => s.args)
  if (gives("url", args)) return yield* mistake(`${command} runs the application, it calls none: leave out --url (other commands reach the server with it)`)
  if (gives("target", args)) return yield* mistake(`${command} runs the application, it calls none: leave out --target (give the module with --app)`)
  if (shared.header.length > 0) return yield* mistake(`${command} runs the application, it calls none: leave out --header (${command} verifies no request)`)
  if (port < 0 || port > 65535) return yield* mistake(`--port ${port} is not a port (0 to 65535; 0 picks a free one)`)
  if (Option.isSome(store) && memory) return yield* mistake("--store and --memory are two stores: give one")
  const storeFlagGiven = Option.isSome(store) ? "--store" : memory ? "--memory" : undefined
  if (storeFlagGiven !== undefined && Option.isSome(shared.provider)) return yield* mistake(`${storeFlagGiven} and --provider both choose the provider: give one (${storeFlagGiven === "--store" ? "--store <file> is --provider sqlite:<file>" : "--memory is --provider memory"})`)
  yield* before
  const located = yield* locatedApplicationOf(shared.app)
  if (Option.isNone(located)) return yield* mistake(NO_MODULE.replace(/ \(or call.*$/, ""))
  // (a version's start refuses a choice for a module whose Layer includes its provider; a front (dev's, or serve's
  // with a module), whose versions are serves of their own, refuses it here, before the first starts: the module's
  // form found by building it, then closed)
  const front = process.send === undefined && Option.isSome(located.value.path)
  if (front && (storeFlagGiven !== undefined || Option.isSome(shared.provider))) {
    const form = yield* Effect.scoped(formOf(located.value.app[appKey].layer as unknown as Layer.Layer<never, unknown>))
    if (form.includesProvider === true) return yield* mistake(storeFlagGiven !== undefined
      ? `${storeFlagGiven} chooses the provider of a module that leaves it out, and this module's Layer includes its provider, which ${command} runs it on: leave out ${storeFlagGiven} (or choose the store in the Layer: ShemProvider.persistent over ShemProvider.sqliteStore(file))`
      : "this module's Layer includes its provider; leave it out, Cli.app(definitions, implementations), to choose one")
  }
  return located.value
})
/** The flags a front (serve's, dev's) gives each version: the provider chosen (a relative file made absolute, as the
 *  versions run in this working folder but are told the module's absolute path), else each chooses it as serve does. */
export const versionFlags = (paths: Path.Path, store: Option.Option<string>, memory: boolean, provider: Option.Option<string>, golemServer: Option.Option<string>) => [
  ...Option.match(store, { onNone: () => [], onSome: (s) => ["--store", paths.resolve(s)] }), ...(memory ? ["--memory"] : []),
  ...Option.match(provider, { onNone: () => [], onSome: (p) => ["--provider", /^sqlite:/.test(p) ? `sqlite:${paths.resolve(p.slice(7))}` : p] }),
  ...Option.match(golemServer, { onNone: () => [], onSome: (g) => ["--golem-server", g] })]
/** The URL a listening server is reached at (a wildcard address, at loopback). */
export const urlOf = (address: AddressInfo): string =>
  `http://${address.address === "0.0.0.0" ? "127.0.0.1" : address.address === "::" ? "[::1]" : address.family === "IPv6" ? `[${address.address}]` : address.address}:${address.port}`
/** A module's path as the start line says it: relative to the working folder when below it. */
export const shownModule = (paths: Path.Path, modulePath: Option.Option<string>): string =>
  Option.match(modulePath, { onNone: () => "the application", onSome: (p) => { const r = paths.relative(process.cwd(), p); return r.startsWith("..") ? p : `./${r}` } })
/** The ports file, written whole (a temporary file renamed) once listening, removed when the scope closes; not
 *  written is exit 3, said. */
export const portsFileWritten = (file: string, info: unknown) => Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const temporary = `${file}.${process.pid}.tmp`
  yield* fs.writeFileString(temporary, `${JSON.stringify(info)}\n`).pipe(Effect.andThen(fs.rename(temporary, file)),
    Effect.catch((e) => Effect.andThen(say("not-started", `cannot write the ports file ${file}: ${firstLine(e)}`), Effect.fail(new Done({ code: 3 })))))
  yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(file)))
})
/** A second signal while a server stops exits 130 at once: armed when its scope closes by interruption. */
export const secondSignalExits = Effect.gen(function* () {
  const again = () => process.exit(130)
  yield* Effect.addFinalizer(() => Effect.sync(() => { process.off("SIGINT", again); process.off("SIGTERM", again); process.off("SIGHUP", again) }))
  return (exit: Exit.Exit<unknown, unknown>) => Effect.sync(() => {
    if (Exit.hasInterrupts(exit)) { process.on("SIGINT", again); process.on("SIGTERM", again); process.on("SIGHUP", again) }
  })
})
/** SIGHUP, its terminal closed, stops a server as SIGINT and SIGTERM do (NodeRuntime.runMain answers those two): the
 *  fiber interrupted, exit 0. No watch on its parent: under nohup or a process manager it is meant to outlive it
 *  (only a serve that `dev` started, over an IPC channel, ends with dev). */
export const hangupStops = Effect.gen(function* () {
  const hangup = yield* Effect.withFiber((fiber) => Effect.succeed(() => fiber.interruptUnsafe(fiber.id)))
  process.on("SIGHUP", hangup)
  yield* Effect.addFinalizer(() => Effect.sync(() => { process.off("SIGHUP", hangup) }))
})

export const serve = Command.make("serve", {
  port: portFlag, host: hostFlag, store: storeFlag, memory: memoryFlag, portsFile: portsFileFlag, noInspect: noInspectFlag
}, ({ port, host, store, memory, portsFile, noInspect }) => Effect.gen(function* () {
  const located: Located = yield* servable("serve", port, store, memory)
  const { app, path: modulePath } = located
  const shared = yield* root
  const json = shared.json
  const paths = yield* Path.Path
  // (a version, spawned by a front (serve's own, or dev's) with an IPC channel: stopped as by SIGTERM when the front
  // ends, even killed, so none outlives it; the channel unreferenced: it holds no process open that would end, say on
  // a Layer that fails)
  const isVersion = process.send !== undefined
  if (isVersion) { process.channel?.unref(); process.once("disconnect", () => process.kill(process.pid, "SIGTERM")) }
  const ports = Option.map(portsFile, (f) => paths.resolve(f))
  let stopping = false
  let loopbackOnly = true
  // (the inspection routes' mode: a version's from its front, else known once listening)
  const told = isVersion ? process.env[INSPECTION] as InspectionMode | undefined : undefined
  let inspectionMode: InspectionMode | undefined = told === "open" || told === "module" || told === "off" ? told : undefined
  const inspection = inspectionGate(() => inspectionMode, app[appKey].inspection)
  const said = (url: string, address: AddressInfo, provider: string, info: unknown, memoryProvider: boolean, storeFile: unknown) => Effect.gen(function* () {
    yield* say("step", `serving ${shownModule(paths, modulePath)} at ${url} on ${provider}${typeof storeFile === "string" ? ` ${shownPath(storeFile)}` : ""} (Ctrl-C stops)`)
    if (memoryProvider) yield* say("note", "note: this application is on ShemProvider.memory: nothing it keeps outlives the server")
    if (!loopbackOnly) yield* say("note", `warning: serve verifies no request: anyone who can reach ${address.address} port ${address.port} can call every actor and function`)
    if (json) yield* Console.log(JSON.stringify(info))
  })

  // the application in this process: a version a front started, or an application given to `Cli.run` (no module to
  // start again, so no restart: the route refuses, 409)
  if (isVersion || Option.isNone(modulePath)) {
  // (--store <file> is --provider sqlite:<file>, --memory --provider memory: serve's default is sqlite; a module whose
  // Layer includes its provider is served on it, and each is refused for it)
  const storeFlagGiven = Option.isSome(store) ? "--store" : memory ? "--memory" : undefined
  const chosen = Option.isSome(store) ? Option.some(`sqlite:${paths.resolve(store.value)}`) : memory ? Option.some("memory") : shared.provider
  const run = yield* runOf({ ...shared, provider: chosen }, located, undefined, "sqlite", "serve's default")
  const refusal = storeFlagGiven === undefined ? undefined
    : `${storeFlagGiven} chooses the provider of a module that leaves it out, and this module's Layer includes its provider, which serve runs it on: leave out ${storeFlagGiven} (or choose the store in the Layer: ShemProvider.persistent over ShemProvider.sqliteStore(file))`
  let held: { readonly listening: (url: string) => void } | undefined
  return yield* Effect.scoped(Effect.gen(function* () {
    // (the first finalizer to run, on a stop: a second signal while stopping exits 130 at once)
    const arm = yield* secondSignalExits
    yield* hangupStops
    // (a launcher's Worker or agents are given the mode, `module` while it is not yet known: never open by mistake)
    const application = yield* started(app, run, { ...(refusal === undefined ? {} : { refusal }), hold: (file) => Effect.map(holdStore(file), (h) => { held = h }), inspection: inspection.verifier, inspectionMode: inspectionMode ?? "module" })
    // (a version answers its front's eviction of one actor (shem restart <actor> <key>), where its provider can: an
    // object evicted (cloudflare-local), or an agent restarted (golem-local, given its agent id: 200 with whether a turn
    // was cut)
    const evicting = (request: Request): Promise<Response> => request.json().then(
      async (b: { name?: unknown; agent?: unknown; crash?: unknown }) => {
        if (application.restartActor !== undefined && typeof b.agent === "string") {
          try {
            const r = await application.restartActor({ agent: b.agent, crash: b.crash === true })
            return new Response(JSON.stringify({ cut: r.cut, ...(r.status === undefined ? {} : { status: r.status }) }), { status: 200, headers: { "content-type": "application/json" } })
          } catch (e) { return new Response(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }), { status: 502, headers: { "content-type": "application/json" } }) }
        }
        if (application.evict === undefined || typeof b.name !== "string") return new Response(null, { status: 409 })
        const r = await application.evict(b.name)
        return new Response(JSON.stringify({ cut: r.cut }), { status: 200, headers: { "content-type": "application/json" } })
      }, () => new Response(null, { status: 400 }))
    const appHandle = inspection.gate(application.handle)
    const handle = isVersion ? (request: Request) => request.method === "POST" && new URL(request.url).pathname === EVICT_PATH ? evicting(request) : appHandle(request)
      : (request: Request) => request.method === "POST" && new URL(request.url).pathname === RESTART_PATH
      ? Promise.resolve(new Response(JSON.stringify({ error: "this serve runs an application given in process (Cli.run's app), not a module it can start again: serve the module (shem serve --app <module>) to restart it" }),
        { status: 409, headers: { "content-type": "application/json", [RESTART_HEADER]: "1" } }))
      : appHandle(request)
    const server = yield* listening(handle, port, host, () => loopbackOnly, () => stopping)
    const address = server.address() as AddressInfo
    loopbackOnly = isLoopback(address.address)
    inspectionMode ??= inspectionModeOf(loopbackOnly, noInspect)
    const url = urlOf(address)
    const provider = application.provider
    const info = { url, port: address.port, host: address.address, provider, store: application.store, app: Option.getOrNull(modulePath), pid: process.pid }
    held?.listening(url)
    yield* Effect.addFinalizer((exit) => Effect.andThen(Effect.sync(() => { stopping = true }), arm(exit)))
    yield* said(url, address, provider, info, application.memory, application.store)
    // (last: the ports file is the readiness signal, so what serve says at its start is said before it)
    // (with, on a store, the work it found kept there and took up: what a front's restart answers, ticket 72's kept)
    if (Option.isSome(ports)) yield* portsFileWritten(ports.value, application.kept === undefined ? info : { ...info, kept: application.kept() })
    // (until stopped; a server failing after it started is unforeseen, exit 1)
    return yield* Effect.callback<never>((resume) => { server.on("error", (e) => resume(Effect.die(e))) })
  })).pipe(stopsOnRequest)
  }

  // a module: the application in a process of its own (a version, versions.ts), which `shem restart` can stop, or kill,
  // and start again; this process holds the port and forwards each request to it
  const module = modulePath.value
  return yield* Effect.scoped(Effect.gen(function* () {
    const arm = yield* secondSignalExits
    yield* hangupStops
    const tmp = yield* Effect.acquireRelease(Effect.sync(() => mkdtempSync(join(tmpdir(), "shem-serve-"))),
      (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })))
    // (the front, made once listening: its finalizer, stopping the version running, runs before the listener closes)
    let forwarded = (_: Request): Promise<Response> => new Promise<never>(() => {})
    const server = yield* listening((r) => forwarded(r), port, host, () => loopbackOnly, () => stopping)
    const address = server.address() as AddressInfo
    loopbackOnly = isLoopback(address.address)
    const url = urlOf(address)
    yield* Effect.addFinalizer((exit) => Effect.andThen(Effect.sync(() => { stopping = true }), arm(exit)))
    // (each version holds the store (one process per store) in this front's name: its URL and pid, which a command
    // over the store is told)
    process.env[FRONT] = frontValue(url, located.home)
    // (and who may inspect, by where this front listens: each version listens on loopback behind it)
    process.env[INSPECTION] = inspectionModeOf(loopbackOnly, noInspect)
    let n = 0
    const flags = versionFlags(paths, store, memory, shared.provider, shared.golemServer)
    const jsonLines = yield* JsonMessages
    const start = () => startedVersion(module, tmp, ++n, flags, true, jsonLines)
    const f = yield* front({ start, command: "serve", until: "shem restart", json: jsonLines })
    forwarded = f.forwarded
    const first = yield* Effect.catch(start(), (why) => Effect.andThen(say("not-started", `${why}`), Effect.fail(new Done({ code: 3 }))))
    f.serving(first)
    const provider = first.info.provider as string
    const info = { url, port: address.port, host: address.address, provider, store: first.info.store ?? null, app: module, pid: process.pid }
    yield* said(url, address, provider, info, provider === "memory", first.info.store)
    if (Option.isSome(ports)) yield* portsFileWritten(ports.value, info)
    return yield* Effect.callback<never>((resume) => { server.on("error", (e) => resume(Effect.die(e))) })
  })).pipe(stopsOnRequest)
})).pipe(Command.withDescription("serve the application on a port until stopped, on a SQLite store by default; other commands reach it with --url"),
  Command.withExamples([
    { command: "shem serve", description: "serve on http://127.0.0.1:8787, on .shem/store.db; then, in another shell, SHEM_URL=http://127.0.0.1:8787 shem create counter start:=5" },
    { command: "shem serve --provider cloudflare-local", description: "Miniflare behind the same port, Durable Object storage in .shem/cloudflare/" },
    { command: "shem serve --port 0 --ports-file ports.json &", description: "for scripts: a free port, its URL in ports.json once listening" },
    { command: "shem serve --host 0.0.0.0 --port 8080", description: "in a container: reachable from outside (serve verifies no request; inspection only with the module's verifier)" },
    { command: "shem serve --no-inspect", description: "the inspection routes off (shem actors answers 403, exit 4), even on loopback" }
  ]))
