/**
 * The web backend, `shem console --web`: a first form of #191's local server. It serves the page, its bundle and an
 * API only the page uses, and proxies Shem's inspection routes with the credentials added here, so the browser never
 * holds them (decision 915; the go rule of `research/console-ui-architecture.md`):
 *
 * - **Loopback only.** It binds `127.0.0.1` and answers only a `Host` of `127.0.0.1`, `localhost` or `[::1]` with its
 *   port (403 otherwise, against DNS rebinding).
 * - **The per-session secret.** Printed once, in the URL; the first load exchanges it for an `HttpOnly` cookie named
 *   for the session (`shem_console_<id>`) and redirects to the same path without it. Every other request needs the
 *   cookie (401 without). Browsers send `localhost` cookies to every port, so the guard against another local page
 *   is the `Origin` check: a request whose `Origin` is not this server's is refused (403), as is one a browser marks
 *   `Sec-Fetch-Site: cross-site`.
 * - **The token held here.** `/connections/<name>/shem/<route>` is that connection's Shem `<route>` (`/shem/<route>`
 *   the first connection's), sent with the connection's headers (the bearer token); the answer goes back with its
 *   status, its content type and `Cache-Control: no-store`, and no other upstream header. A `GET`, or a `POST` of JSON
 *   (the writes, ticket 190); nothing else.
 *
 * Ticket 191 makes it the web host's whole backend (sessions.ts holds its pure rules):
 *
 * - **Connections.** The one `shem console` names, then those of `$SHEM_CONSOLE_CONNECTIONS`, then the modules it
 *   hosts (hosted.ts). A tab's connection is the one its address names, so each tab is its own session.
 * - **Live views.** `/connections/<name>/events` serves Shem's events as server-sent events that resume and hold a
 *   slow reader to a bound (feeds.ts).
 * - **The model proxy.** `POST /console/model` forwards to the model with its key added here, every secret the
 *   backend holds redacted both ways, so neither the key nor a token reaches the page (or the token the model).
 * - **What-if's host.** `POST /console/whatif` runs one turn in a private in-memory copy of the module, a process
 *   that holds neither a token nor the model's key (hosted.ts).
 * - **Jobs.** The job service is #266's: until then `/console/jobs` answers "not served" (501).
 */
import { randomBytes, timingSafeEqual } from "node:crypto"
import { readFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { userInfo } from "node:os"
import { dirname, join } from "node:path"
import { Readable } from "node:stream"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { conn } from "../core/connections.ts"
import { copy } from "../core/copy.ts"
import { RESTART_HEADER } from "../core/domain.ts"
import type { Provider } from "../core/live.ts"
import { FEED_DEFAULTS, type FeedOptions, feeds } from "./feeds.ts"
import { host, type Hosted, type HostedSpec } from "./hosted.ts"
import { connectBackend, type SettingsPlace } from "./connect-backend.ts"
import { duplicateNames, type Held, heldFor, identityAt, infosOf, redact, secretsOf, targetOf } from "./sessions.ts"
import { fontFiles, stylesheet } from "./style.ts"
import { readViews, viewsOf, writeViews } from "./views-file.ts"
import type { SavedViews } from "../core/saved-views.ts"

export interface ServerOptions {
  /** The application's base URL. */
  readonly url: string
  readonly types: ReadonlyArray<string>
  /** Sent with every proxied request: the token. */
  readonly headers: Readonly<Record<string, string>>
  readonly port: number
  /** The page's entry module (default `browser.ts`); the test build's harness page passes its own. */
  readonly entry?: string | undefined
  /** The connection's name and whether it is production (`--name`, `--production`). */
  readonly name?: string | undefined
  readonly production?: boolean | undefined
  /** Its provider (`--provider`): the cost notice (C11, ticket 200). */
  readonly provider?: Provider | undefined
  /** The deep link to open (routes.ts): the printed URL opens on it. */
  readonly path?: string | undefined
  /** More connections, after the first (`$SHEM_CONSOLE_CONNECTIONS`), each with its own headers. */
  readonly connections?: ReadonlyArray<Held> | undefined
  /** Modules to host in memory (`$SHEM_CONSOLE_HOSTED`): connections (C1), a rollback preview (C20), What-if (C28). */
  readonly hosted?: ReadonlyArray<HostedSpec> | undefined
  /** The model the agent talks to (`$SHEM_CONSOLE_MODEL_URL`, `$SHEM_CONSOLE_MODEL_KEY`), its key held here. */
  readonly model?: { readonly url: string; readonly key: string } | undefined
  /** Where the saved views are kept (views-file.ts, `viewsFile`): main.ts names the user's file; absent, they are
   *  kept in memory for the server's life (a test's backend writes nothing to the user's folder). */
  readonly viewsFile?: string | undefined
  /** The live views' bounds (feeds.ts); tests shrink them. */
  readonly feeds?: Partial<FeedOptions> | undefined
  /** Where Connect reads the user's and the project's files and writes the user's (connect-backend.ts): `shem
   *  console --web` passes its environment and working folder; without it (a test's backend) none is touched. */
  readonly settings?: SettingsPlace | undefined
}

export interface Running {
  /** The URL to open, with the session's secret: printed once. */
  readonly url: string
  readonly origin: string
  readonly port: number
  /** The live views' feeds as they stand (feeds.ts): for the tests' bound checks. */
  readonly feeds: () => ReturnType<ReturnType<typeof feeds>["stats"]>
  /** The modules it hosts, with their PIDs. */
  readonly hosted: ReadonlyArray<Hosted>
  readonly close: () => Promise<void>
}

const HERE = dirname(fileURLToPath(import.meta.url))

/** The page's bundle: `browser.ts` and what it imports, built once per server. */
export const bundle = async (entry = join(HERE, "browser.ts")): Promise<string> => {
  const out = await build({
    entryPoints: [entry], bundle: true, write: false, format: "esm", platform: "browser",
    target: "es2022", minify: true, legalComments: "none", logLevel: "silent"
  })
  return out.outputFiles[0]!.text
}


const page = (title: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${title}</title><link rel="stylesheet" href="/console.css"></head>
<body><div id="console"></div><script type="module" src="/app.js"></script></body></html>`

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

const cookieOf = (req: IncomingMessage, name: string): string | undefined => {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=")
    if (k === name) return v.join("=")
  }
  return undefined
}

/** Starts the backend on loopback. */
export const start = async (options: ServerOptions): Promise<Running> => {
  const secret = randomBytes(24).toString("base64url")
  const cookie = `shem_console_${randomBytes(4).toString("hex")}`
  const script = await bundle(options.entry)
  // (the page's faces, bundled in src/web/fonts/ with their licences: the page fetches nothing beyond this server)
  const fontsByPath = new Map<string, Buffer>(fontFiles.map((f) => [`/fonts/${f.file}`, readFileSync(join(HERE, "fonts", f.file))] as const))
  const given: readonly [Held, ...Array<Held>] = [
    { url: options.url, types: options.types, name: options.name, production: options.production, headers: options.headers,
      ...(options.provider === undefined ? {} : { provider: options.provider }) },
    ...(options.connections ?? [])
  ]
  // (every secret the backend holds: kept out of what it hosts, and redacted from what the model sees and says)
  const secrets = [...secretsOf(given, options.model?.key)]
  // (and, later, those Connect hosts for a module added from its form: all stopped with the backend)
  const hosted: Array<Hosted> = []
  const stopHosted = () => Promise.all(hosted.map((h) => h.stop()))
  try { for (const spec of options.hosted ?? []) hosted.push(await host(spec, secrets)) } catch (e) { await stopHosted(); throw e }
  // (Connect appends to it: a connection added from its form, a saved one the first time a tab names it)
  const held: [Held, ...Array<Held>] = [...given, ...hosted.filter((h) => h.spec.role !== "whatif").map((h) => h.held)]
  const twice = duplicateNames(held)
  if (twice.length > 0) { await stopHosted(); throw new Error(copy.web.backend.sameName(twice)) }
  const roles = new Map(hosted.map((h) => [h.spec.name, h.spec.role ?? "connection"] as const))
  // (who the console acts as on each: found here, where the credentials are, and only the result told to the page)
  const user = (() => { try { return userInfo().username } catch { return undefined } })()
  const listed = await Promise.all(infosOf(held).map(async (c, i) =>
    ({ ...c, role: roles.get(c.name) ?? "connection", ...(await identityAt(held[i]!.headers, user)) })))
  const whatIf = hosted.find((h) => h.spec.role === "whatif")
  const connect = connectBackend({
    held, given: held.length, hosted, secrets,
    sources: new Map(hosted.filter((h) => h.spec.role === undefined || h.spec.role === "connection").map((h) => [h.spec.name, "hosted"] as const))
  }, options.settings)
  const live = feeds({ ...FEED_DEFAULTS, ...options.feeds })
  let port = options.port
  const hosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])
  const origins = () => new Set([...hosts()].map((h) => `http://${h}`))

  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" })
    res.end(body)
  }
  const refuse = (res: ServerResponse, status: number, error: string) => send(res, status, "application/json", JSON.stringify({ error }))

  /** A request's body, at most 1 MiB: past that `undefined`, the rest read and dropped, so the 413 can be answered. */
  const bodyOf = (req: IncomingMessage) => new Promise<string | undefined>((resolve) => {
    let text = "", size = 0
    req.on("data", (b: Buffer) => {
      size += b.length
      if (size > 1 << 20) { text = ""; resolve(undefined) } else text += b
    })
    req.on("end", () => resolve(size > 1 << 20 ? undefined : text))
    req.on("error", () => resolve(undefined))
  })

  const proxy = async (req: IncomingMessage, res: ServerResponse, to: Held, rest: string) => {
    const controller = new AbortController()
    res.on("close", () => controller.abort())
    const post = req.method === "POST"
    const body = post ? await bodyOf(req) : undefined
    if (post && body === undefined) return refuse(res, 413, copy.web.backend.tooLarge)
    let upstream: Response
    try {
      upstream = await fetch(`${to.url}${rest}`, {
        method: post ? "POST" : "GET",
        headers: { accept: req.headers.accept ?? "application/json", ...(post ? { "content-type": "application/json" } : {}), ...to.headers },
        ...(body === undefined ? {} : { body }),
        signal: controller.signal
      })
    } catch (e) {
      return refuse(res, 502, copy.web.backend.didNotAnswer(to.url, String((e as { cause?: unknown }).cause ?? e).split("\n")[0]!))
    }
    // (Shem answered: a stream of this connection waiting to be asked again is asked now; ticket 575)
    live.wake(conn(to).name)
    res.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      // (the restart route's mark, no secret: the page tells a serve or dev's answer by it, as `shem restart` does)
      ...(upstream.headers.get(RESTART_HEADER) === null ? {} : { [RESTART_HEADER]: upstream.headers.get(RESTART_HEADER)! })
    })
    if (upstream.body === null) return res.end()
    res.flushHeaders()
    // (a stream starts with a blank line, which the client skips: Firefox holds a fetch's answer until its first byte,
    // and the events stream has none until the first event; decision 927)
    if (upstream.status === 200 && (upstream.headers.get("content-type") ?? "").includes("ndjson")) res.write("\n")
    Readable.fromWeb(upstream.body as never).on("error", () => res.destroy()).pipe(res)
  }

  /** The model proxy: the page's request forwarded with the key, and the answer back, each with every secret
   *  redacted. */
  const model = async (req: IncomingMessage, res: ServerResponse) => {
    if (options.model === undefined) return refuse(res, 501, copy.web.backend.notServed(copy.web.backend.served.model))
    const body = await bodyOf(req)
    if (body === undefined) return refuse(res, 413, copy.web.backend.tooLarge)
    let upstream: Response
    try {
      upstream = await fetch(options.model.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${options.model.key}` },
        body: redact(body, secrets)
      })
    } catch (e) {
      return refuse(res, 502, copy.web.backend.didNotAnswer(copy.web.backend.served.model, String((e as { cause?: unknown }).cause ?? e).split("\n")[0]!))
    }
    const text = await upstream.text().catch(() => undefined)
    if (text === undefined) return refuse(res, 502, copy.web.backend.didNotAnswer(copy.web.backend.served.model, copy.client.streamEnded))
    send(res, upstream.status, upstream.headers.get("content-type") ?? "application/json", redact(text, secrets))
  }

  /** What-if: one turn in the private copy of the module, `{type, argument, method, input}`: a fresh actor made with
   *  `argument`, then `method` called with `input`; its answer, the actor's turn and its state after. */
  const whatIfTurn = async (req: IncomingMessage, res: ServerResponse) => {
    if (whatIf === undefined) return refuse(res, 501, copy.web.backend.notServed(copy.web.backend.served.whatIf))
    const body = await bodyOf(req)
    let asked: { type?: unknown; argument?: unknown; method?: unknown; input?: unknown }
    try { asked = JSON.parse(body ?? "") } catch { return refuse(res, 400, copy.web.backend.notJson) }
    const { type, method } = asked
    if (typeof type !== "string" || typeof method !== "string" || !whatIf.held.types.includes(type))
      return refuse(res, 400, copy.web.backend.whatIfShape(whatIf.held.types))
    const at = whatIf.held.url, json = { "content-type": "application/json" }
    try {
      const made = await fetch(`${at}/${encodeURIComponent(type)}`, { method: "POST", headers: json, body: JSON.stringify(asked.argument ?? null) })
      if (made.status !== 200) return send(res, made.status, "application/json", await made.text())
      const { key } = await made.json() as { key: string }
      const path = `${at}/${encodeURIComponent(type)}/${encodeURIComponent(key)}`
      const called = await fetch(`${path}/${encodeURIComponent(method)}`, { method: "POST", headers: json, body: JSON.stringify(asked.input ?? null) })
      const text = await called.text()
      let answer: unknown
      try { answer = JSON.parse(text || "null") } catch { answer = text }
      const after = await (await fetch(path)).json() as { turn: number; state: unknown }
      send(res, 200, "application/json", JSON.stringify({ key, status: called.status, answer, turn: after.turn, state: after.state }))
    } catch (e) {
      refuse(res, 502, copy.web.backend.whatIfFailed(String((e as { cause?: unknown }).cause ?? e).split("\n")[0]!))
    }
  }

  /** The saved views (C7): `GET` the list, `POST` the whole list in its place. */
  let inMemory: SavedViews = []
  const views = async (req: IncomingMessage, res: ServerResponse) => {
    const file = options.viewsFile
    try {
      if (req.method === "GET") return send(res, 200, "application/json", JSON.stringify(file === undefined ? inMemory : readViews(file)))
      const body = await bodyOf(req)
      if (body === undefined) return refuse(res, 413, copy.web.backend.tooLarge)
      const next = viewsOf(body)
      if (next === undefined) return refuse(res, 400, copy.web.backend.notViews)
      if (file === undefined) inMemory = next
      else writeViews(file, next)
      send(res, 200, "application/json", JSON.stringify(next))
    } catch (e) {
      refuse(res, 500, (e as Error).message)
    }
  }

  const server = createServer((req, res) => {
    const host = req.headers.host ?? ""
    if (!hosts().has(host)) return refuse(res, 403, copy.web.backend.loopbackOnly)
    const origin = req.headers.origin
    if (origin !== undefined && !origins().has(origin)) return refuse(res, 403, copy.web.backend.otherOrigin)
    if (req.headers["sec-fetch-site"] === "cross-site") return refuse(res, 403, copy.web.backend.crossSite)
    if (req.method !== "GET" && req.method !== "POST") return refuse(res, 405, copy.web.backend.getOnly)
    if (req.method === "POST" && !(req.headers["content-type"] ?? "").startsWith("application/json")) return refuse(res, 415, copy.web.backend.jsonOnly)
    const url = new URL(req.url ?? "/", `http://${host}`)
    const given = url.searchParams.get("secret")
    if (given !== null) {
      if (!sameSecret(given, secret)) return refuse(res, 401, copy.web.backend.wrongSecret)
      url.searchParams.delete("secret")
      res.writeHead(303, {
        location: `${url.pathname}${url.search}`,
        "set-cookie": `${cookie}=${secret}; HttpOnly; SameSite=Strict; Path=/`,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer"
      })
      return res.end()
    }
    const session = cookieOf(req, cookie)
    if (session === undefined || !sameSecret(session, secret)) return refuse(res, 401, copy.web.backend.noSession)
    const target = targetOf(url.pathname, url.search)
    if (url.pathname === "/console/settings" || url.pathname.startsWith("/console/settings/"))
      return void connect.route(req, res, url, () => bodyOf(req)).then((done) => { if (!done) refuse(res, 404, copy.web.backend.connect.noRoute) })
    if (url.pathname === "/console/views") return void views(req, res)
    if (req.method === "POST") {
      if (url.pathname === "/console/model") return void model(req, res)
      if (url.pathname === "/console/whatif") return void whatIfTurn(req, res)
      if (target?.kind !== "shem") return refuse(res, 405, copy.web.backend.getOnly)
    }
    if (url.pathname === "/app.js") return send(res, 200, "text/javascript; charset=utf-8", script)
    if (url.pathname === "/console.css") return send(res, 200, "text/css; charset=utf-8", stylesheet)
    const font = fontsByPath.get(url.pathname)
    if (font !== undefined) return send(res, 200, "font/woff2", font)
    if (url.pathname === "/console/connections") return send(res, 200, "application/json", JSON.stringify(connect.infos(listed)))
    if (url.pathname === "/console/connection") {
      const name = url.searchParams.get("connection") ?? undefined
      const named = connect.resolve(name)
      if (named === null) return refuse(res, 401, copy.web.backend.connect.noToken(connect.tokenEnvOf(name!) ?? ""))
      return named === undefined ? refuse(res, 404, copy.web.backend.noConnection(name!))
        : send(res, 200, "application/json", JSON.stringify(listed.find((c) => c.name === conn(named).name) ?? conn(named)))
    }
    if (url.pathname === "/console/jobs" || url.pathname.startsWith("/console/jobs/")) return refuse(res, 501, copy.web.backend.notServed(copy.web.backend.served.jobs))
    if (target !== undefined) {
      const to = connect.resolve(target.connection)
      if (to === null) return refuse(res, 401, copy.web.backend.connect.noToken(connect.tokenEnvOf(target.connection!) ?? ""))
      if (to === undefined) return refuse(res, 404, copy.web.backend.noConnection(target.connection!))
      if (target.kind === "events") return live.follow(req, res, to, conn(to).name, target.query)
      return void proxy(req, res, to, target.route)
    }
    return send(res, 200, "text/html; charset=utf-8", page(copy.product))
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(options.port, "127.0.0.1", () => resolve())
  })
  port = (server.address() as AddressInfo).port
  const base = `http://127.0.0.1:${port}`
  return {
    url: withSecret(`${base}${options.path === undefined || !options.path.startsWith("/") ? "/" : options.path}`, secret),
    origin: base,
    port,
    feeds: live.stats,
    hosted,
    close: async () => {
      live.close()
      await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) })
      await stopHosted()
    }
  }
}

/** `link` with the session's secret added to its query (the backend takes it off on the way in). */
const withSecret = (link: string, secret: string): string => {
  const url = new URL(link)
  url.searchParams.set("secret", secret)
  return url.toString()
}
