// Long polls for the tests, the test's side (the Worker's side, and why, in long-poll-worker.mjs).
//
// A test's wait (`until`, or a loop that looks again) runs each look in `pollWith`: a request a look makes through
// `dispatch` that an earlier look of the same wait made too is sent as a long poll (`/__poll`), answered once its
// answer has changed, or after 1 s, rather than at once; so a wait makes a request about as often as the state it
// watches changes, at most one a second while it does not, and needs no sleep between looks. Its Worker's handler is
// wrapped in `withLongPoll`.
import { AsyncLocalStorage } from "node:async_hooks"
import { digest } from "./long-poll-worker.mjs"
import { send } from "./send.mjs"

const polls = new AsyncLocalStorage()

/** A wait's looks: `look()` run with what this wait has heard so far, so its requests seen before are long polls. */
export const pollWith = (heard, look) => polls.run(heard, look)

/** A new wait's memory of what it heard, for `pollWith`: each request's last answer's digest (`seen`), and how many
 *  requests its looks have made (`requests`: a look that made none, its condition on what the test holds, must wait on
 *  that instead). */
export const newPoll = () => ({ seen: new Map(), requests: 0 })

/** `mf.dispatchFetch(url, init)` over a connection kept open (`send`), its body read (a string body only); within a
 *  wait's look, a request that wait has made before is a long poll, answered once its answer has changed or 1 s has
 *  passed. Answers a Response whose body is the text heard. */
export const dispatch = async (mf, url, init = {}) => {
  const heard = polls.getStore()
  const method = init.method ?? "GET"
  const body = init.body === undefined ? undefined : String(init.body)
  const key = `${method} ${url} ${body ?? ""}`
  const after = heard?.seen.get(key)
  const r = after === undefined
    ? await send(mf, url, init)
    // (a GET, what it asks in its query: a poll is a read, the Worker making its request again and again until the
    // answer changes, so `send` sends it again if workerd closed its kept-open connection unread, ticket 576)
    : await send(mf, `${new URL("/__poll", url).href}?look=${encodeURIComponent(JSON.stringify({ url: String(url), method, body, after }))}`, init.signal !== undefined ? { signal: init.signal } : {})
  const text = await r.text()
  if (heard !== undefined) { heard.seen.set(key, await digest(r.status, text)); heard.requests++ }
  return new Response([101, 204, 205, 304].includes(r.status) ? null : text, { status: r.status, headers: r.headers })
}
