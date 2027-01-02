/**
 * Shem's own long-lived requests, sent without the time limits of Node's `fetch` (tickets 562 to 564).
 *
 * Node's global `fetch` is undici's, and its default dispatcher ends an answer whose headers take 300 s
 * (`UND_ERR_HEADERS_TIMEOUT`) and a body silent for 300 s (`UND_ERR_BODY_TIMEOUT`). Measured under Node v26.0.0 at
 * 301.3 s each (code/shem-console/evidence/ticket-559/). A Shem call may take longer than that and still be going: a
 * long agent turn, a slow tool, `?events` on a quiet application, a receiving call's stream between elements. Its
 * caller's own bounds end it (an Effect timeout, interruption, a CLI's `--for`, Ctrl-C), as do the server closing the
 * connection and a swap in `shem dev`, and undici's must not. So every Shem request that may last is sent through
 * `longFetch`, which gives Node's `fetch` one shared dispatcher: an undici `Agent` with neither limit
 * (`headersTimeout` and `bodyTimeout` 0) and undici's other defaults, its 4 s idle keep-alive among them
 * (internal/keep-alive.ts says why that must stay under the server's). A request with a bound of its own (`doctor`'s
 * probes, `deploy`'s answer check) keeps plain `fetch` and that bound.
 *
 * Outside Node (a browser, a Worker, Golem's runtime) `fetch` has no such limits, and `longFetch` is `fetch`. The
 * dispatcher is made on the first request, by importing `undici` then: no bundle for another runtime reaches it (the
 * import's name is not a literal), and a runtime where the import fails sends with plain `fetch`.
 */
type Fetch = typeof globalThis.fetch

const inNode = typeof process !== "undefined" && typeof process.versions?.node === "string" &&
  // (Cloudflare's nodejs_compat and Golem's runtime say they are Node too, with no undici to import: a navigator
  // that names Node, or none, is Node itself)
  (typeof navigator === "undefined" || String((navigator as { userAgent?: string }).userAgent ?? "").startsWith("Node.js"))

let made: Promise<unknown> | undefined
const UNDICI = "undici"
/** The dispatcher's limits: none on an answer's headers, none between a body's bytes (undici: 0 is no limit). */
export const LIMITS = { headersTimeout: 0, bodyTimeout: 0 } as const
/** The one dispatcher of Shem's long-lived requests in Node, or undefined where there is none to make. */
const dispatcher = (): Promise<unknown> => made ??= (async () => {
  try {
    const { Agent } = await import(UNDICI) as { Agent: new (o: Record<string, unknown>) => unknown }
    return new Agent({ ...LIMITS })
  } catch { return undefined }
})()

/** `fetch`, with no limit of its own on an answer's headers or between a body's bytes: the caller's bounds alone end it. */
export const longFetch: Fetch = inNode
  ? (async (input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]) => {
    const d = await dispatcher()
    return fetch(input, d === undefined ? init : { ...init, dispatcher: d } as RequestInit)
  }) as Fetch
  : ((input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]) => fetch(input, init)) as Fetch
