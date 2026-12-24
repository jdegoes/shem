/**
 * A call's origin, for its envelope's `refuseTo` (decision 569; decision 581): a pure function of the wire the call
 * carries, derived again at every hop (a sender's relay included), never copied from the call that brought it. For a
 * wire that carries a call someone waits for (an `invoke` of an actor's method, a `call` of a function, `~keyed` or
 * not) it names that wire's origin, by its `replyTo` and `handle`: a client's inbox (a router's, ShemCall's or a worker's
 * caller's, with the promise a worker's caller waits by), or the calling actor's agent. For every other wire (a tell,
 * `replyTo` `void`; `init`, an `element`, an `end`; a control wire, `~tick` and the rest) it is "": no one waits.
 * `names`: how an actor's agent type and agent id are spelled (shem-golem's `agentName` and `agentKey`).
 * scripts/refuse-to-check.mjs checks it, one case for each kind of wire.
 */
export const refuseToOf = (wireText: unknown, callee: string, names: { readonly agentName: (actor: string) => string; readonly agentKey: (actor: string, key: string) => string }): string => {
  if (typeof wireText !== "string") return ""
  let w: any
  try { w = JSON.parse(wireText) } catch { return "" }
  if (w?.t === "~keyed" && typeof w.wire === "string") { try { w = JSON.parse(w.wire) } catch { return "" } }
  if ((w?.t !== "invoke" && w?.t !== "call") || typeof w.handle !== "string" || w.replyTo === undefined) return ""
  const kind = w.t === "call" ? "function" : "actor", name = w.t === "call" ? String(w.name) : callee
  const r = w.replyTo
  if (r.kind === "actor") return JSON.stringify({ type: names.agentName(r.actor), kind: "actor", id: names.agentKey(r.actor, r.key), callId: JSON.stringify({ handle: w.handle, kind, name }) })
  if (r.kind === "client") {
    let c: any
    try { c = JSON.parse(r.id) } catch { return "" }
    if (typeof c?.inbox !== "string" || typeof c?.inboxType !== "string") return ""
    // (a slot of a pool inbox, decision 591: the origin is the pool agent, and the slot is named in the call's id, so
    // that a callee of any protocol reaches the agent itself, and the refusal acts on that slot only if that call holds
    // it still)
    const s = /^(pool-3-\d+)~([^~]+)~(\d+)~(\d+)~(.+)$/s.exec(c.inbox)
    const slot = s === null ? undefined : { inc: s[2], i: Number(s[3]), gen: Number(s[4]), handle: s[5] }
    return JSON.stringify({ type: c.inboxType, kind: "inbox", id: s === null ? c.inbox : s[1], callId: JSON.stringify({ handle: w.handle, kind, name, ...(c.promise !== undefined ? { promise: c.promise } : {}), ...(slot !== undefined ? { slot } : {}) }) })
  }
  return ""
}
