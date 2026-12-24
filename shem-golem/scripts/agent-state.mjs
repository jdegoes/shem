// Failed is never kept or deleted (Invariant Q, ticket 32): a helper agent Golem has failed (status "Failed") runs no
// closing invocation, so it is never deleted, and no check that waits for it gone may wait on: it fails at once. The
// helper suites' gone and known samplers pass each metadata they read here (`notFailed`, on Golem's REST worker
// metadata, already fetched), or ask for it (`assertNotFailed`). 72ccb77b's record, whose `attach` triggered its own
// `leave` (Golem refuses an agent's RPC to itself), ended so: its reader heard InterruptError, and the record was kept.

/** Every agent seen Failed by this process, by name: a later sample that finds it gone does not undo it. */
export const everSeenFailed = new Set()

/** Throws, the agent noted in `everSeenFailed`, if Golem's metadata `meta` (parsed JSON, or its text) of the agent
 *  `name` says Failed; `meta` undefined or unparsable passes. */
export const notFailed = (name, meta) => {
  let m = meta
  if (typeof m === "string") { try { m = JSON.parse(m) } catch { m = undefined } }
  const status = m?.status ?? m?.metadata?.status
  if (status === "Failed") {
    everSeenFailed.add(name)
    const why = m?.lastError ?? m?.metadata?.lastError
    throw new Error(`${name} is Failed in Golem (never kept nor deleted: Invariant Q)${why ? `: ${String(why).slice(0, 300)}` : ""}`)
  }
}

/** Reads the agent `name` of `component` through Golem's REST API (`api`, its base URL; `token`) and throws if Golem
 *  has it Failed; whether Golem knows it. */
export const assertNotFailed = async (api, token, component, name) => {
  const r = await fetch(`${api.replace(/\/+$/, "")}/v1/components/${component}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` } })
  const text = await r.text()
  if (r.status === 404) return false
  if (r.status !== 200) throw new Error(`Golem's REST API answered ${r.status} for ${name}`)
  notFailed(name, text)
  return true
}

/** Throws if any agent was seen Failed by this process (a check's end: one seen Failed and then gone still fails). */
export const noneEverFailed = () => {
  if (everSeenFailed.size > 0) throw new Error(`seen Failed in Golem: ${[...everSeenFailed].slice(0, 3).join(", ")}`)
}
