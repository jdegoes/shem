// Ticket 508: no test's fetch keeps its connection alive. A setup file for the integration and system projects
// (vitest.config.ts) and a preload for the TUI frames under Bun (test/system/tui/run.mjs), so it holds for every
// fetch in a test's process: the test's own, the fixture's, and the core client's and web backend's when they run in
// it. A test that blocks its event loop (the fixture's sync `dev.shem`, between fetches) past a server's 5 s
// keep-alive cannot see that server close an idle pooled connection, and its next fetch would be sent on that closed
// socket, a `read ECONNRESET` (tickets 396, 398, 498). With each request on a connection of its own, closed after
// its answer, there is no pooled connection to go stale. test/integration/stale-socket.test.ts plants the hazard.
//
// `connection: close` closes the connection after the answer under Node's fetch (undici); `keepalive: false` is
// Bun's switch for the same. What a test passes in its own headers is kept, `connection` aside.
// (Set once: a worker that runs this again for its next file finds the one it set, which holds the runtime's own.)
const ORIGINAL = Symbol.for("shem-console.fetch-pooled")
type Closing = typeof globalThis.fetch & { readonly [ORIGINAL]?: typeof globalThis.fetch }
const current = globalThis.fetch as Closing

/** The runtime's own `fetch`, which pools: only for a test of what a pooled connection does (keep-alive.test.ts). */
export const fetchPooled: typeof globalThis.fetch = current[ORIGINAL] ?? current

/** `fetch`, with every request on a connection of its own. */
export const fetchClosing = ((input: RequestInfo | URL, init?: RequestInit) => {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  headers.set("connection", "close")
  return fetchPooled(input, { ...init, headers, keepalive: false })
}) as typeof globalThis.fetch

if (current[ORIGINAL] === undefined) globalThis.fetch = Object.assign(fetchClosing, { [ORIGINAL]: fetchPooled })
