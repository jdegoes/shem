/**
 * The application in a process of its own, behind a listener that holds the port: what `shem serve` and `shem dev`
 * share (tickets 56, 58, 72). Each version of the application is a `shem serve` of its own (bin/shem.mjs, on a
 * loopback port it picks, with an IPC channel), and the front (serve's `listening`, on the port held for the whole
 * session) forwards each request to the version running. Only a process of its own can be stopped as a killed process
 * is (`shem restart --crash`: an in-process stop cannot cut fibers that would go on writing), and only a new process
 * loads new code (`dev`: Node caches ES modules).
 *
 * The front also answers the restart route, `POST /.shem/restart` (`shem restart`), which no deployment's router has:
 * two segments, a shape no Shem route has, so no actor or function can be shadowed by it. It stops the version
 * running (as `serve` stops, or killed with `"crash": true`), starts a new one over the same store, and answers once
 * the new one answers; requests meanwhile wait for it. Its answers carry `Shem-Restart: 1`, so `shem restart` tells
 * them from a deployment's 404.
 */
import { Effect, Semaphore } from "effect"
import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { canonicalKey } from "../internal/actor.js"
import { endStatus, unavailableEnd } from "../internal/end-status.js"
import { longFetch } from "../internal/fetch.js"
import { notStartedFields, Unavailable, type UnavailableKind } from "../internal/unavailable.js"
import { firstLine, lineOf, shemTextOf } from "./errors.js"
import { golemAgentId } from "./golem-agent.js"
import { Cut } from "./serve.js"

/** The `shem` command each version of the application is served by (dist/src/shem/cli/versions.js, four folders down). */
export const bin = fileURLToPath(new URL("../../../../bin/shem.mjs", import.meta.url))
/** Set in the environment of a version a front started whose own lines are JSON (`--json`), so the version's lines
 *  are JSON too (`main` reads it; its stdout stays the application's own printing, no `--json` document). */
export const JSON_MESSAGES = "SHEM_JSON_MESSAGES"
/** The environment of the processes started: this one's, less what would pick another application or deployment
 *  (they are given the module with --app); with `json`, `SHEM_JSON_MESSAGES=1`. */
export const childEnv = (json = false): NodeJS.ProcessEnv => {
  const env = { ...process.env }
  delete env.SHEM_APP; delete env.SHEM_URL; delete env.SHEM_TARGET; delete env[JSON_MESSAGES]
  if (json) env[JSON_MESSAGES] = "1"
  return env
}
export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
export const shemLine = (line: string) => shemTextOf(line) ?? line

/** One version of the application: a `shem serve` of its own, on a loopback port; what its ports file says. */
export interface Version {
  readonly child: ChildProcess
  readonly url: string
  readonly info: Record<string, unknown>
  readonly exited: Promise<number>
  /** Whether the front stopped it (a reload, a restart, or its own stop), not it itself. */
  stopped: boolean
}
/** A version started: `shem serve --port 0` with a ports file in `tmp`, over the module's store; it is ready (listening,
 *  its Layer built) when the file is there. Its stderr passes to this process's, less its start line and memory note
 *  (the front says its own), and, with `holdLines`, less its `shem:` lines before it is ready (the caller says why it
 *  did not start); its stdout (the application's own printing) to stderr too, as stdout is the front's results. Not
 *  ready, its first `shem:` line. It runs in its own process group (a terminal's Ctrl-C reaches the front alone, which
 *  stops it) and with an IPC channel (it stops when the front ends, even killed). With `json` its `shem:` lines are
 *  JSON, as the front's are. */
export const started = (module: string, tmp: string, n: number, flags: ReadonlyArray<string>, holdLines = false, json = false) => Effect.callback<Version, string>((resume) => {
  const ports = join(tmp, `serve-${n}.json`)
  const child = spawn(process.execPath, [bin, "serve", "--port", "0", "--host", "127.0.0.1", "--ports-file", ports, "--app", module, ...flags],
    { env: childEnv(json), stdio: ["ignore", "pipe", "pipe", "ipc"], detached: true })
  const exited = new Promise<number>((done) => child.on("exit", (code, signal) => done(code ?? (signal === null ? -1 : 128))))
  let said: string | undefined, rest = "", ready = false
  child.stdout!.on("data", (b: Buffer) => process.stderr.write(b))
  child.stderr!.on("data", (b: Buffer) => {
    const lines = (rest + b.toString("utf8")).split("\n")
    rest = lines.pop() ?? ""
    for (const l of lines) {
      const text = shemTextOf(l)
      if (text !== undefined && (/^serving .* \(Ctrl-C stops\)$/.test(text) || text.startsWith("note: this application is on ShemProvider.memory"))) continue
      if (said === undefined && text !== undefined) said = text
      if (holdLines && !ready && text !== undefined) continue
      process.stderr.write(`${l}\n`)
    }
  })
  child.on("error", (e) => resume(Effect.fail(`could not start shem serve: ${firstLine(e)}`)))
  const timer = setInterval(() => {
    if (!existsSync(ports)) return
    clearInterval(timer)
    ready = true
    const info = JSON.parse(readFileSync(ports, "utf8")) as Record<string, unknown>
    resume(Effect.succeed({ child, url: info.url as string, info, exited, stopped: false }))
  }, 25)
  // (its failure before serving, which says its first `shem:` line, on "close", once its output is read to its end: at
  // "exit" its last lines may still be in the pipe, ticket 303)
  child.on("close", (code, signal) => {
    if (existsSync(ports)) return
    code = code ?? (signal === null ? -1 : 128)
    clearInterval(timer)
    resume(Effect.fail(said ?? `the application exited with code ${code} before it served`))
  })
  return Effect.promise(() => { clearInterval(timer); return stop({ child, exited } as Version) })
})
const gone = (v: Pick<Version, "child">) => v.child.exitCode !== null || v.child.signalCode !== null
/** A version stopped as `serve` stops (SIGTERM: its pending work kept, its exchanges cut, its finalizers run), once it
 *  has exited; killed if it has not within ten seconds. */
export const stop = async (v: Pick<Version, "child" | "exited"> & { stopped?: boolean }): Promise<void> => {
  v.stopped = true
  if (gone(v)) return
  v.child.kill("SIGTERM")
  const killed = setTimeout(() => v.child.kill("SIGKILL"), 10_000)
  await v.exited
  clearTimeout(killed)
}
/** A version stopped as a killed process is (`shem restart --crash`): SIGKILL to its process group, so nothing more
 *  of it runs or writes (no finalizer, no last write), once it has exited. */
export const crash = async (v: Pick<Version, "child" | "exited"> & { stopped?: boolean }): Promise<void> => {
  v.stopped = true
  if (gone(v)) return
  try { process.kill(-v.child.pid!, "SIGKILL") } catch { v.child.kill("SIGKILL") }
  await v.exited
}

/** What a request to `path` addresses, as `Http.handler` reads a path (its segments decoded): `/fn/<name>...` the
 *  function, `/<actor>...` the actor; else (no segment, or Shem's own `/.shem/...` routes, or a path that does not
 *  decode) Shem's own part answering it, the version switcher of `shem <command>` (decision 590: Shem's work named as
 *  what it is, never as an actor). */
export const addressedBy = (path: string, command: "serve" | "dev"): { readonly kind: UnavailableKind; readonly name: string } => {
  let parts: Array<string>
  try { parts = path.split("/").filter(Boolean).map(decodeURIComponent) } catch { parts = [] }
  if (parts[0] === "fn" && parts.length >= 2) return { kind: "function", name: parts[1]! }
  if (parts.length >= 1 && parts[0] !== "fn" && !parts[0]!.startsWith(".")) return { kind: "actor", name: parts[0]! }
  return { kind: "shem", name: `version switcher (shem ${command})` }
}

/** What answers a request now: a version, or none (why, for the 503). Pending while a version starts. */
type Answering = { readonly _tag: "Serving"; readonly version: Version } | { readonly _tag: "None"; readonly why: string }

/** A forward the version refused (no connection: nothing of the request reached it). */
const refused = (e: unknown): boolean => {
  const cause = (e as { cause?: { code?: unknown } } | null)?.cause
  return cause?.code === "ECONNREFUSED"
}
/** Tests only: a front that, between reading which version answers and forwarding to it, waits for that version to
 *  exit, so a swap always stops it first: the window a request can fall into, made certain (test/cli-dev.ts DEV13). */
const forwardAfterExit = process.env.SHEM_TEST_FORWARD_AFTER_EXIT === "1"

/** The restart route's path. */
export const RESTART_PATH = "/.shem/restart"
/** The path a front asks its version to evict one actor's object on (`{"name": "<actor>/<key>"}`), where its provider can
 *  (cloudflare-local): the version's own, on its loopback port; no front forwards a request to it. */
export const EVICT_PATH = "/.shem/evict"
/** The header every answer of the restart route carries. */
export const RESTART_HEADER = "shem-restart"

/** What a front needs from the command that runs it. */
export interface FrontOptions {
  /** A new version of the application, as its module is now. */
  readonly start: () => Effect.Effect<Version, string>
  /** The command (`serve` or `dev`), for its lines. */
  readonly command: "serve" | "dev"
  /** What a 503 says, and the line on stderr, when no application serves: what brings one back. */
  readonly until: string
  /** Whether Shem's own lines are JSON (`--json`). */
  readonly json: boolean
}

/**
 * The front: which version answers, the requests forwarded to it (waiting while one starts; if none is, 503, an
 * `Unavailable` `NotStarted` naming what the request addresses), the restart route, and `swap`, under which every change of version runs one at a time (a `dev` reload, a
 * restart). `serving` makes a version the one answering, `none` leaves none (the 503's reason).
 */
export const front = (options: FrontOptions) => Effect.gen(function* () {
  const lock = yield* Semaphore.make(1)
  let current: Version | undefined
  let closing = false
  let settle: (a: Answering) => void = () => {}
  let answering = new Promise<Answering>((go) => { settle = go })
  const hold = () => { answering = new Promise<Answering>((go) => { settle = go }) }
  const none = (why: string) => { current = undefined; settle({ _tag: "None", why }) }
  const serving = (v: Version) => {
    current = v
    settle({ _tag: "Serving", version: v })
    // (a version that exits on its own: said, and none serves until what brings one back)
    void v.exited.then((code) => {
      if (v.stopped || v !== current || closing) return
      process.stderr.write(`${lineOf(options.json, "failed", `the application stopped (exit ${code}); no application is serving until ${options.until}`)}\n`)
      hold()
      none(`shem ${options.command}: the application stopped (exit ${code}); it serves again at ${options.until}`)
    })
  }
  /** The version running stopped (killed with `crash`), none answering; requests wait. */
  const stopCurrent = (how: "stop" | "crash") => Effect.promise(async () => {
    hold()
    const old = current
    current = undefined
    if (old !== undefined) await (how === "crash" ? crash(old) : stop(old))
  })
  const swap = <A, E, R>(e: Effect.Effect<A, E, R>) => lock.withPermits(1)(e)

  // ---------------------------------------------------------------- the restart route
  const answer = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", [RESTART_HEADER]: "1" } })
  /** A request no version serves: an `Unavailable` `NotStarted`, `ran: false` (nothing of it reached an application),
   *  naming what its path addresses, answered by core's mapping (decision 635: a 503 is only ever `endStatus`'s). */
  const notServing = (path: string, detail: string, extra: Record<string, string> = {}) => {
    const { kind, name } = addressedBy(path, options.command)
    const end = unavailableEnd(new Unavailable(notStartedFields(kind, name, detail)))
    const { status, headers } = endStatus(end)
    return new Response(JSON.stringify(end), { status, headers: { "content-type": "application/json", ...headers, ...extra } })
  }
  const provider = () => current?.info.provider as string | undefined
  /** A restart of the whole application: the version stopped (or killed) and a new one started; its answer. */
  const restart = (isCrash: boolean) => swap(Effect.gen(function* () {
    const began = Date.now()
    yield* stopCurrent(isCrash ? "crash" : "stop")
    const next = yield* Effect.result(options.start())
    if (next._tag === "Failure") {
      process.stderr.write(`${lineOf(options.json, "not-started", `restart failed: ${next.failure}; no application is serving until ${options.until}`)}\n`)
      none(`shem ${options.command}: the application did not start again (${next.failure}); it serves again at ${options.until}`)
      return notServing(RESTART_PATH, `the application did not start again: ${next.failure}`, { [RESTART_HEADER]: "1" })
    }
    serving(next.success)
    const ms = Date.now() - began
    process.stderr.write(`${lineOf(options.json, "step", `restarted${isCrash ? " after a crash" : ""} in ${seconds(ms)}`)}\n`)
    // (what the new application found kept in its store and took up, as its ports file says: ticket 72's kept)
    const kept = next.success.info.kept
    return answer(200, { restarted: true, crash: isCrash, ms, ...(kept !== null && typeof kept === "object" ? { kept } : {}) })
  }))
  const restartRoute = async (request: Request): Promise<Response> => {
    let body: { crash?: unknown; actor?: unknown; key?: unknown }
    try { body = JSON.parse(await request.text() || "{}") as typeof body } catch { return answer(400, { error: "the restart route takes {\"crash\": boolean, \"actor\"?, \"key\"?}" }) }
    if (body === null || typeof body !== "object" || (body.crash !== undefined && typeof body.crash !== "boolean")
      || (body.actor !== undefined && typeof body.actor !== "string") || (body.key !== undefined && typeof body.key !== "string") || ((body.actor === undefined) !== (body.key === undefined)))
      return answer(400, { error: "the restart route takes {\"crash\": boolean, \"actor\"?, \"key\"?}" })
    // (what runs now: wait for a version starting, so the provider is known)
    const now = await answering
    const p = now._tag === "Serving" ? provider() : undefined
    if (p === "memory") return answer(409, { error: "this application is on ShemProvider.memory: it keeps nothing to restart over" })
    if (body.actor !== undefined && p === "cloudflare-local" && now._tag === "Serving") {
      // (one actor's object evicted, graceful or not alike: what it had not committed is lost; its callers reconnect)
      const began = Date.now()
      let name: string
      try { name = `${body.actor}/${canonicalKey(body.key as string)}` } catch { return answer(400, { error: `the key ${JSON.stringify(body.key)} is not a key (arg:<json>, create:...)` }) }
      const e = await fetch(`${now.version.url}${EVICT_PATH}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) })
        .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) as { cut?: unknown } }), () => ({ status: 0, body: {} as { cut?: unknown } }))
      if (e.status !== 200 || typeof e.body.cut !== "boolean") return notServing(RESTART_PATH, `the application did not evict ${name} (${e.status === 0 ? "not reached" : `answered ${e.status}`})`, { [RESTART_HEADER]: "1" })
      const ms = Date.now() - began
      process.stderr.write(`${lineOf(options.json, "step", `evicted ${name} in ${seconds(ms)}${e.body.cut ? "" : ": no turn was under way, so the eviction cut nothing"}`)}\n`)
      return answer(200, { restarted: true, crash: body.crash === true, actor: body.actor, key: body.key, cut: e.body.cut, ms })
    }
    if (body.actor !== undefined && p === "golem-local" && now._tag === "Serving") {
      // (one actor's agent restarted on the version's Golem server: interrupted and resumed, or a simulated crash; the
      // answer's cut is what Golem's oplog records after it, null for a simulated crash, decision 708)
      const began = Date.now()
      let agent: string
      try { agent = golemAgentId(body.actor as string, canonicalKey(body.key as string)) } catch { return answer(400, { error: `the key ${JSON.stringify(body.key)} is not a key (arg:<json>, create:...)` }) }
      const r = await fetch(`${now.version.url}${EVICT_PATH}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent, crash: body.crash === true }) })
        .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) as { cut?: unknown; status?: unknown; error?: unknown } }), () => ({ status: 0, body: {} as { cut?: unknown; status?: unknown; error?: unknown } }))
      if (r.status !== 200 || (typeof r.body.cut !== "boolean" && r.body.cut !== null))
        // (502: the server behind refused or failed the restart; never a 503, which is only core's mapping's, decision 635)
        return answer(502, { error: `the application did not restart ${agent} (${r.status === 0 ? "not reached" : typeof r.body.error === "string" ? r.body.error : `answered ${r.status}`})` })
      const ms = Date.now() - began
      process.stderr.write(`${lineOf(options.json, "step", `restarted ${agent}${body.crash === true ? " (a simulated crash)" : ""} in ${seconds(ms)}${r.body.cut === true ? "" : r.body.cut === null ? ": Golem keeps no record of a simulated crash, so whether it cut an invocation cannot be told" : ": Golem's oplog records no interruption, so it cut nothing"}`)}\n`)
      return answer(200, { restarted: true, crash: body.crash === true, actor: body.actor, key: body.key, cut: r.body.cut, ms })
    }
    if (body.actor !== undefined) {
      if (p === "persistent")
        return answer(409, { error: `one provider holds every actor here (SQLite): restart the whole application (shem restart --url <url>, without <actor> <key>)` })
      return answer(409, { error: `restarting one actor is not offered on ${p ?? "this server"}: restart the whole application (shem restart --url <url>, without <actor> <key>)` })
    }
    return Effect.runPromise(restart(body.crash === true))
  }

  /** A request: the restart route answered here; any other forwarded to the version running (waiting while one
   *  starts); if none is, 503, an `Unavailable` `NotStarted` (`notServing`). */
  const forwarded = async (request: Request): Promise<Response> => {
    const at = new URL(request.url)
    if (request.method === "POST" && at.pathname === RESTART_PATH) return restartRoute(request)
    // (the version's eviction path is its front's alone: from outside, no route)
    if (at.pathname === EVICT_PATH) return new Response(JSON.stringify({ error: `no route ${at.pathname}` }), { status: 404, headers: { "content-type": "application/json" } })
    const headers = new Headers(request.headers)
    for (const h of ["host", "connection", "keep-alive", "transfer-encoding"]) headers.delete(h)
    let body = request.body
    for (let attempt = 0; ; attempt++) {
      const now = await answering
      if (now._tag === "None") return notServing(at.pathname, now.why)
      const v = now.version
      if (forwardAfterExit && attempt === 0) await v.exited
      // (the body teed until the version answers, so a request it refused can go to the next one whole)
      const [sent, spare] = body === null ? [null, null] : body.tee()
      try {
        // (with no time limit of Node's: a relayed stream or slow answer lasts as long as its client and the version, ticket 564)
        const response = await longFetch(`${v.url}${at.pathname}${at.search}`, { method: request.method, headers, body: sent, duplex: "half", signal: request.signal, redirect: "manual" } as RequestInit)
        void spare?.cancel().catch(() => undefined)
        return response
      } catch (e) {
        // (refused: the request never reached that version. Stopped by a swap (a reload, a restart) after this request
        // read which version answers, or exited on its own: the request waits for the next, as one arriving during the
        // swap does, rather than being cut as one the version had taken)
        if (refused(e) && !request.signal.aborted) {
          if (!v.stopped && v === current) await Promise.race([v.exited, new Promise((go) => setTimeout(go, 1000))])
          if (v.stopped || v !== current || gone(v)) { body = spare; continue }
        }
        void spare?.cancel().catch(() => undefined)
        throw new Cut(firstLine(e))
      }
    }
  }

  // the version running, stopped when the front's scope closes (and when this process exits, however it does)
  const backstop = () => { if (current !== undefined && current.child.exitCode === null) current.child.kill("SIGTERM") }
  process.on("exit", backstop)
  yield* Effect.addFinalizer(() => Effect.promise(async () => {
    closing = true
    process.off("exit", backstop)
    if (current !== undefined) await stop(current)
  }))
  return { forwarded, hold, none, serving, stopCurrent, swap, current: () => current }
})
