// The agents a request through Shem's router makes or waits on, for a bound net of Golem's creation of them
// (scripts/creations.mjs, decision 1081, ticket 494): the request's own router (its path and query, as sent) and, for
// an actor's method (`/shem/<actor>/<key>/<method>`, and its `/receipts` routes after it), the actor's agent,
// `Shem<Actor>("<key>")` as Golem's log names it (scripts/golem-log.mjs's `agentOf`). A function's call
// (`/shem/fn/<name>`, and its routes after it) and the router's own paths (`/shem/~...`) name the router only: which pooled worker runs a call is not known from its request. A key Golem
// maps to a hash (a long one, adversarial pass 83) names no agent here, so only the router counts for it, and the
// bound is never longer than for the router alone. Checked by scripts/route-own-check.mjs, with its mutants.
//   const r = await fetch(url, { ...init, signal: ownSignal(60_000, routeOwn(url)) })
import { ownOf } from "./creations.mjs"

const pascal = (s) => s.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join("")
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** The actor agent a router path names (`/shem/<actor>/<key>/<method>[/receipts...]`), as Golem's log names it, or
 *  undefined. */
export const actorAgentOf = (url) => {
  const segments = new URL(url).pathname.split("/").filter(Boolean)
  // (a component's mount: `/shem`, or another component's, `/shem-other`; its actors' agents are named alike)
  const at = segments.findIndex((x) => /^shem(-[a-z0-9]+)?$/.test(x))
  if (at < 0) return undefined
  const [actor, key, method] = segments.slice(at + 1)
  if (actor === undefined || key === undefined || method === undefined) return undefined
  if (actor === "fn" || actor.startsWith("~")) return undefined
  return `Shem${pascal(actor)}(${JSON.stringify(decodeURIComponent(key))})`
}
/** One agent, named as Golem's log names it (`agentOf`), as a wait's own (`ownOf`'s shape, no router): a check waiting
 *  on an agent its own calls made, such as a receipt's record (receipt-retention.mjs, ticket 494 part b). */
export const agentOwn = (name) => ({ uris: [], agents: new RegExp(`^${escape(name)}$`) })
/** A call run by a pooled worker, as a wait's own (`ownOf`'s shape, ticket 494 part c): nothing until `learn(name)`
 *  names its worker, from the first record that carries the call's id and names the worker running it (the call's own
 *  log entry, its start); from then on, that worker's records, as `agentOwn(name)`'s. The first record decides: a later
 *  `learn` of another name changes nothing. Answers the name it was given. */
export const workerOwn = () => {
  const own = { uris: [], agents: undefined, worker: undefined, learn: (name) => { if (own.worker === undefined && typeof name === "string" && name !== "") { own.worker = name; own.agents = new RegExp(`^${escape(name)}$`) } return name } }
  return own
}
/** A router request's own agents (`ownOf`'s shape): its router, and its actor's agent where the path names one. */
export const routeOwn = (url) => {
  const agent = actorAgentOf(url)
  return ownOf(url, agent === undefined ? undefined : new RegExp(`^${escape(agent)}$`))
}
