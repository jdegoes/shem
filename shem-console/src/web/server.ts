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
 * - **The token held here.** `/shem/<route>` is Shem's `<route>`, `GET` only, sent with the session's headers (the
 *   bearer token); the answer goes back with its status, its content type and `Cache-Control: no-store`, and no other
 *   upstream header.
 */
import { randomBytes, timingSafeEqual } from "node:crypto"
import { readFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { dirname, join } from "node:path"
import { Readable } from "node:stream"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import type { Connection } from "../core/client.ts"
import { copy } from "../core/copy.ts"
import { fontFiles, stylesheet } from "./style.ts"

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
  /** The deep link to open (routes.ts): the printed URL opens on it. */
  readonly path?: string | undefined
}

export interface Running {
  /** The URL to open, with the session's secret: printed once. */
  readonly url: string
  readonly origin: string
  readonly port: number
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
  const connection: Connection = { url: options.url, types: options.types, name: options.name, production: options.production }
  let port = options.port
  const hosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])
  const origins = () => new Set([...hosts()].map((h) => `http://${h}`))

  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" })
    res.end(body)
  }
  const refuse = (res: ServerResponse, status: number, error: string) => send(res, status, "application/json", JSON.stringify({ error }))

  const proxy = async (req: IncomingMessage, res: ServerResponse, rest: string) => {
    const controller = new AbortController()
    res.on("close", () => controller.abort())
    let upstream: Response
    try {
      upstream = await fetch(`${options.url}${rest}`, {
        method: "GET",
        headers: { accept: req.headers.accept ?? "application/json", ...options.headers },
        signal: controller.signal
      })
    } catch (e) {
      return refuse(res, 502, copy.web.backend.didNotAnswer(options.url, String((e as { cause?: unknown }).cause ?? e).split("\n")[0]!))
    }
    res.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    })
    if (upstream.body === null) return res.end()
    res.flushHeaders()
    // (a stream starts with a blank line, which the client skips: Firefox holds a fetch's answer until its first byte,
    // and the events stream has none until the first event; decision 927)
    if (upstream.status === 200 && (upstream.headers.get("content-type") ?? "").includes("ndjson")) res.write("\n")
    Readable.fromWeb(upstream.body as never).on("error", () => res.destroy()).pipe(res)
  }

  const server = createServer((req, res) => {
    const host = req.headers.host ?? ""
    if (!hosts().has(host)) return refuse(res, 403, copy.web.backend.loopbackOnly)
    const origin = req.headers.origin
    if (origin !== undefined && !origins().has(origin)) return refuse(res, 403, copy.web.backend.otherOrigin)
    if (req.headers["sec-fetch-site"] === "cross-site") return refuse(res, 403, copy.web.backend.crossSite)
    if (req.method !== "GET") return refuse(res, 405, copy.web.backend.getOnly)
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
    const held = cookieOf(req, cookie)
    if (held === undefined || !sameSecret(held, secret)) return refuse(res, 401, copy.web.backend.noSession)
    if (url.pathname === "/app.js") return send(res, 200, "text/javascript; charset=utf-8", script)
    if (url.pathname === "/console.css") return send(res, 200, "text/css; charset=utf-8", stylesheet)
    const font = fontsByPath.get(url.pathname)
    if (font !== undefined) return send(res, 200, "font/woff2", font)
    if (url.pathname === "/console/connection") return send(res, 200, "application/json", JSON.stringify(connection))
    if (url.pathname === "/shem" || url.pathname.startsWith("/shem/")) {
      void proxy(req, res, `${url.pathname.slice("/shem".length) || "/"}${url.search}`)
      return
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
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) })
  }
}

/** `link` with the session's secret added to its query (the backend takes it off on the way in). */
const withSecret = (link: string, secret: string): string => {
  const url = new URL(link)
  url.searchParams.set("secret", secret)
  return url.toString()
}
