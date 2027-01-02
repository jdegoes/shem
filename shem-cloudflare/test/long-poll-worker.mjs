// Long polls for the tests, the Worker's side (bundled into a test's Worker; see long-poll.mjs for the test's side).
//
// A test that waits for an object's state to change polled it over HTTP every 10 to 50 ms, and every request Miniflare
// dispatches is a TCP connection of its own, left in TIME_WAIT for 30 s: 16 such tests at once used up the machine's
// ephemeral ports (16,384), every request then failed to connect (EADDRNOTAVAIL), and the tests failed together. A
// long poll asks once and is answered as the state changes: the Worker makes the request again itself, in the runtime
// (no connection), until its answer differs from the one the test last heard, or 1 s has passed.

/** A digest of an answer, its status and its body: what the test last heard, sent back with its next look. */
export const digest = async (status, text) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${status} ${text}`))), (b) => b.toString(16).padStart(2, "0")).join("")

/** How long a long poll waits for its answer to change, and how often the Worker looks meanwhile. */
const WAIT = 1_000
const LOOK = 5

/** A Worker's handler that also answers `GET /__poll?look=`: the request it names (`url`, `method`, `body`) made again in the
 *  Worker every `LOOK` ms until its answer's digest differs from `after` (or at once, with none), or `WAIT` ms have
 *  passed; answered with that answer. */
export const withLongPoll = (handler) => ({
  ...handler,
  async fetch(request, env, ctx) {
    const asked = new URL(request.url)
    if (asked.pathname !== "/__poll") return handler.fetch(request, env, ctx)
    // (a GET, what it asks in its query: test/long-poll.mjs, ticket 576)
    const { url, method, body, after } = JSON.parse(asked.searchParams.get("look"))
    const until = Date.now() + WAIT
    for (;;) {
      const r = await handler.fetch(new Request(url, { method, ...(method === "GET" || method === "HEAD" ? {} : { body: body ?? "" }) }), env, ctx)
      const text = await r.text()
      if (after === undefined || Date.now() >= until || (await digest(r.status, text)) !== after) return new Response([101, 204, 205, 304].includes(r.status) ? null : text, { status: r.status, headers: r.headers })
      await new Promise((resume) => setTimeout(resume, LOOK))
    }
  }
})
