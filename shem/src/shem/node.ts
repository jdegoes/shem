/**
 * `shem/node`: what only a Node program takes (ticket 563).
 *
 * `longFetch` is `fetch` with no time limit of its own: Node's global `fetch` cuts an answer whose headers take 300 s
 * and a body silent for 300 s, and `longFetch` sends through one shared undici dispatcher with neither limit, so a
 * call lasts as long as its caller's own bounds say. Give it to `Http.provider` in Node:
 *
 *     Http.provider(url, { fetch: longFetch })
 *
 * `Http.provider`'s default is the runtime's own `fetch`, which a Worker, a browser and Golem's QuickJS have with no
 * such limit; this entry imports undici, so it is for Node alone.
 */
export { longFetch } from "./internal/fetch.js"
