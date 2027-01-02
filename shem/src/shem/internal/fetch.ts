/**
 * Shem's own long-lived requests in Node, sent without the time limits of Node's `fetch` (tickets 562 to 564).
 *
 * Node's global `fetch` is undici's, and its default dispatcher ends an answer whose headers take 300 s
 * (`UND_ERR_HEADERS_TIMEOUT`) and a body silent for 300 s (`UND_ERR_BODY_TIMEOUT`). Measured under Node v26.0.0 at
 * 301.3 s each (code/shem-console/evidence/ticket-559/). A Shem call may take longer than that and still be going: a
 * long agent turn, a slow tool, `?events` on a quiet application, a receiving call's stream between elements. Its
 * caller's own bounds end it (an Effect timeout, interruption, a CLI's `--for`, Ctrl-C), as do the server closing the
 * connection and a swap in `shem dev`, and undici's must not. So every Shem request in Node that may last is sent
 * through `longFetch`: Node's global `fetch` with one shared dispatcher, an `Agent` of the npm package `undici` (core's
 * dependency, not Node's bundled copy) with neither limit (`headersTimeout` and `bodyTimeout` 0) and undici's other
 * defaults, its 4 s idle keep-alive among them (internal/keep-alive.ts says why that must stay under the server's).
 * Node's global `fetch` honours a dispatcher of the npm package (test/long-fetch.ts shows it cut by one with short
 * limits while its own has none). A request with a bound of its own (`doctor`'s probes, `deploy`'s answer check) keeps
 * plain `fetch` and that bound.
 *
 * Under Bun, whose `fetch` reads no dispatcher, it sends `timeout: false` instead (`runtime`, below; ticket 581).
 *
 * This module is Node's alone (and Bun's, which runs Node's programs): the CLI and `shem dev` import it, and `shem/node` exports `longFetch` for a Node
 * program's `Http.provider`. Nothing a Worker, a browser or Golem's QuickJS loads names it, so their bundles carry no
 * undici (shem-cloudflare's test/no-undici.mjs bundles for both targets; ticket 563).
 */
import { Agent } from "undici"

type Fetch = typeof globalThis.fetch

/** The dispatcher's limits: none on an answer's headers, none between a body's bytes (undici: 0 is no limit). */
export const LIMITS = { headersTimeout: 0, bodyTimeout: 0 } as const
let made: Agent | undefined
/** The one dispatcher of Shem's long-lived requests, made on the first. */
const dispatcher = (): Agent => made ??= new Agent({ ...LIMITS })

/**
 * The runtimes `longFetch` tells apart, by what each says it is (ticket 581), not by its user agent:
 * - `bun`: `process.versions.bun` is set. Bun also sets `process.versions.node`, but its `fetch` reads no dispatcher and
 *   ends a silent body at 300 s (`TimeoutError`) unless a request says `timeout: false` (Bun 1.3.14, measured by the
 *   console's lead: code/shem-console/evidence/ticket-559/bun-idle-stream*.out).
 * - `node`: `process.versions.node` is set and no other runtime claims it: Node's `fetch` reads a dispatcher.
 * - `other`: anything else (Deno, say), which sends with its plain `fetch`.
 */
export type Runtime = "node" | "bun" | "other"
const versions = (typeof process === "undefined" ? {} : process.versions ?? {}) as Record<string, string | undefined>
export const runtime: Runtime = typeof versions.bun === "string" ? "bun"
  : typeof versions.node === "string" && typeof versions.deno !== "string" ? "node" : "other"

/** `longFetch` over a given `fetch` for one runtime (the transport seam: tests inject the `fetch` it sends with). */
export const longFetchOver = (send: Fetch, on: Runtime): Fetch => ((input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]) =>
  on === "node" ? send(input, { ...init, dispatcher: dispatcher() } as RequestInit)
    : on === "bun" ? send(input, { ...init, timeout: false } as RequestInit)
    : send(input, init)) as Fetch

/** `fetch`, with no limit of its own on an answer's headers or between a body's bytes: the caller's bounds alone end it.
 *  It sends with the global `fetch` as it is at each call. */
export const longFetch: Fetch = ((input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]) =>
  longFetchOver(fetch, runtime)(input, init)) as Fetch
