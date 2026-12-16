// Moves a component's Shem agents to its current revision (ticket 13, decision 409: newest code wins). Golem keeps each
// agent on the revision it was made with until it is updated, one agent at a time, and has no update of all of them
// on the server: `golem component update-agents` lists them and asks for each in a loop (research note
// shem-deploys-golem-updates.md). So after a deploy, for each component, this:
//
// - lists the component's agents through Golem's REST API (`workers/find`, paged; never `golem agent list`), and
//   keeps those below the component's current revision;
// - asks for a manual update (Golem saves the agent's snapshot, Shem's whole host, and loads it on the new code) of
//   each actor agent (an agent type with Shem's actor methods `deliver`, `exists` and `waiting`), with wake-up
//   disabled: a suspended agent takes it when something next wakes it (a call, a timer, a message), a running one at
//   its next idle boundary (that a suspended one takes it before the call that wakes it is Golem's documented rule,
//   not yet checked here: scripts/deploys.mjs's agents are awake at the deploy, and take it within its wait);
// - asks for an automatic update of each function worker (`run`, "Runs one Shem function call") that is idle or
//   suspended: one waiting for its `triggerAt` has only its creation to replay, so the call runs on the new code. One
//   that runs finishes on the code it began with (a manual update would wait for it; an automatic one would replay a
//   run of the old code against the new);
// - waits (at most `bound`) for the updates of the agents that are not suspended, and reports, by component, how many
//   were asked, applied, still queued (suspended, applied when each wakes), and every one Golem refused or failed
//   (`FailedUpdate`: the agent stays on its old revision, so its old code still answers it: said loudly).
//
// Helper agents are Shem's plumbing and are left where they are: the pool inboxes and watchers, which deploy.mjs moves
// itself; movers, reapers, settlers and per-call inboxes and inputs, which live for one call or one deploy; and wakers,
// which sleep until their wake-up on the code they were made with and then are deleted. They speak Shem's wire, the
// same while Shem's version is (a deploy of your code); nothing yet refuses old helpers of another Shem version, as
// Cluster's protocol guard does (an open question, ticket 13's Log). An actor whose snapshot the new code's Schemas cannot read is still moved: its state is
// read at its next wire, where Shem refuses to host it (Unavailable to its callers), as on every provider.
//
//   node scripts/update-agents.mjs <component id> [...]   (SHEM_GOLEM_API_URL, required: no fallback to
//   the main local server's port, as scripts/env.mjs has it; SHEM_GOLEM_API_TOKEN)
// or, from scripts/deploy.mjs, `updateAgents(...)`. Exits non-zero if any update was refused or failed.

/** Whether an agent type is a Shem actor's (by its methods) or a Shem function worker's. */
const kindOf = (t) => {
  const names = new Set((t.methods ?? []).map((m) => m.name))
  if (names.has("deliver") && names.has("exists") && names.has("waiting")) return "actor"
  if (names.size === 1 && names.has("run") && /Shem function call/.test(t.description ?? "")) return "function"
  return undefined
}

/**
 * Moves the Shem agents of each of `components` (`{ name, id, revision, types }`: `types`, its agent types as Golem's
 * REST API or CLI lists them, `{ type_name, methods, description }`) to `revision`. `rest(path, init)` calls Golem's REST
 * API (`/v1/<path>`, JSON, throwing on a status that is not 2xx); `say` reports. Returns whether every update asked
 * was taken and none failed.
 */
export const updateAgents = async ({ rest, say, components, bound = 60_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) => {
  let clean = true
  for (const c of components) {
    const t0 = Date.now()
    const kinds = new Map()
    for (const t of c.types) { const k = kindOf(t); if (k !== undefined) kinds.set(t.type_name, k) }
    if (kinds.size === 0) { say(`${c.name}: no Shem actor or function agent types; nothing to move`); continue }
    // (every agent of the component, paged, then those of Shem's actor and function types below the revision)
    const agents = []
    for (let cursor; ;) {
      const page = await rest(`components/${c.id}/workers/find`, { method: "POST", body: JSON.stringify({ count: 200, precise: true, ...(cursor ? { cursor } : {}) }) })
      agents.push(...(page?.workers ?? []))
      cursor = page?.cursor
      if (!cursor) break
    }
    const old = agents.flatMap((a) => {
      const name = a.agentId?.agentId ?? ""
      const type = name.slice(0, name.indexOf("("))
      const kind = kinds.get(type)
      return kind !== undefined && Number(a.componentRevision) < Number(c.revision) ? [{ name, kind, status: a.status }] : []
    })
    const asked = [], refused = [], skipped = [], already = []
    for (const a of old) {
      const fn = a.kind === "function"
      // (a function worker that runs finishes on its code)
      if (fn && a.status !== "Idle" && a.status !== "Suspended") { skipped.push(a.name); continue }
      try {
        await rest(`components/${c.id}/workers/${encodeURIComponent(a.name)}/update`, { method: "POST", body: JSON.stringify({ mode: fn ? "automatic" : "manual", targetRevision: Number(c.revision), disableWakeup: true }) })
        asked.push(a)
      } catch (e) {
        // (refused, read back: an agent at the revision already, moved between the listing and the update, is moved, not
        // refused. Seen: Golem answered 400 "Worker is already at the target version" for ShemHangs, listed below it, in
        // a handover-prompt run of 2026-12-16, and the deploy failed)
        let m
        try { m = await rest(`components/${c.id}/workers/${encodeURIComponent(a.name)}`) } catch {}
        if (Number(m?.componentRevision) === Number(c.revision)) already.push(a.name)
        else refused.push(`${a.name}: ${String(e?.message ?? e).split("\n")[0]}`)
      }
    }
    // (the updates of the agents not suspended, waited for; a suspended agent's waits for what wakes it)
    // (actors only, and not a suspended or interrupted one, whose update is applied when something next resumes it; a
    // function worker's automatic update is applied at its next invocation, its kept `triggerAt` call: scripts/deploys.mjs,
    // DG9, where waiting for it held the deploy 60 s)
    const watched = asked.filter((a) => a.kind === "actor" && a.status !== "Suspended" && a.status !== "Interrupted")
    const failed = [], applied = new Set()
    const until = Date.now() + bound
    while (watched.some((a) => !applied.has(a.name) && !failed.some((f) => f.startsWith(`${a.name}:`))) && Date.now() < until) {
      for (const a of watched) {
        if (applied.has(a.name) || failed.some((f) => f.startsWith(`${a.name}:`))) continue
        let m
        try { m = await rest(`components/${c.id}/workers/${encodeURIComponent(a.name)}`) } catch { continue }
        if (Number(m?.componentRevision) === Number(c.revision)) { applied.add(a.name); continue }
        const f = (m?.updates ?? []).find((u) => /fail/i.test(u.type ?? "") && Number(u.targetRevision) === Number(c.revision))
        // (the reason as Golem records it: its details, or the whole record)
        if (f !== undefined) failed.push(`${a.name}: ${f.details ?? f.message ?? f.reason ?? JSON.stringify(f)}`)
      }
      await sleep(500)
    }
    const waiting = asked.length - applied.size - failed.length
    // (one not suspended whose update neither applied nor failed within the bound: named, as it may still run old code)
    const late = watched.filter((a) => !applied.has(a.name) && !failed.some((f) => f.startsWith(`${a.name}:`))).map((a) => `${a.name} (${a.status})`)
    say(`${c.name}: ${old.length} Shem agents below revision ${c.revision}; ${asked.length} updates asked, ${applied.size} applied, ${waiting} queued (applied as each wakes), in ${Date.now() - t0} ms` +
      (skipped.length > 0 ? `; ${skipped.length} running function calls left to finish on their code` : "") +
      (already.length > 0 ? `; ${already.length} at the revision already when asked (${already.join(", ")})` : ""))
    if (late.length > 0) console.error(`shem-golem update-agents: ${c.name}: not yet on revision ${c.revision} after ${bound} ms (queued, applied at its next idle moment): ${late.join(", ")}`)
    if (refused.length > 0 || failed.length > 0) {
      clean = false
      for (const r of refused) console.error(`shem-golem update-agents: ${c.name}: refused: ${r}`)
      for (const f of failed) console.error(`shem-golem update-agents: ${c.name}: failed, so it stays on its old code: ${f}`)
    }
  }
  return clean
}

// ---- run on its own
if (import.meta.url === `file://${process.argv[1]}`) {
  const { need } = await import("./env.mjs")
  const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
  // (the local server's well-known admin token, public, as the other scripts have it; elsewhere, a token from a secret)
  const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
  const rest = async (path, init = {}) => {
    const r = await fetch(`${api}/v1/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(30_000) })
    const text = await r.text()
    if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${text.slice(0, 300)}`)
    return text === "" ? undefined : JSON.parse(text)
  }
  const ids = process.argv.slice(2)
  if (ids.length === 0) { console.error("usage: node scripts/update-agents.mjs <component id> [...]"); process.exit(2) }
  const components = []
  for (const id of ids) {
    const c = await rest(`components/${id}`)
    const meta = await rest(`components/${id}/revisions/${c.revision}`)
    components.push({ name: c.componentName ?? id, id, revision: c.revision, types: (meta?.metadata?.agentTypes ?? []).map((t) => ({ ...t, type_name: t.type_name ?? t.typeName })) })
  }
  const ok = await updateAgents({ rest, say: (s) => console.log(`shem-golem update-agents: ${s}`), components })
  process.exit(ok ? 0 : 1)
}
