// Moves a component's Shem agents to its current revision (ticket 13, decisions 409 and 509: an agent behind serves on its
// old code until this moves it; no router moves one). Golem keeps each
// agent on the revision it was made with until it is updated, one agent at a time, and has no update of all of them
// on the server: `golem component update-agents` lists them and asks for each in a loop (research note
// shem-deploys-golem-updates.md). So after a deploy, for each component, this:
//
// - lists the component's agents through Golem's REST API (`workers/find`, paged; never `golem agent list`), and
//   keeps those not on the component's revision in the deployment (below it after a deploy; above it after a rollback,
//   deploy.mjs's `rollback`, which moves them back);
// - asks for a manual update (Golem saves the agent's snapshot on its old code and loads it on the new) of every Shem
//   agent: each actor agent (an agent type with Shem's actor methods `deliver`, `exists` and `waiting`), each function
//   worker (`run`, "Runs one Shem function call"), and each of Shem's helper agents, found from the component's own types
//   (`helperKinds`): its inboxes (pool inboxes, records, per-call inboxes), senders, log and wakers. All with wake-up
//   disabled: an idle agent takes it at once, a running one at its next idle boundary, and a suspended one (a waker in
//   its sleep, a worker in its run) when its invocation ends, on the code it began with (that a suspended agent takes
//   it before the call that wakes it is Golem's documented rule, and the waker's re-arm relies on it: scripts/old-agents.mjs,
//   old-agent-waker-rearm-after-update). Every agent mid-invocation is named in the report. Never an automatic update
//   (`MANUAL_ONLY`, decision 669): Golem's automatic update replays the agent's history after its last snapshot on the
//   new code, and every Shem method checks its envelope's protocol before its handler runs, so across a protocol
//   change a replayed input is refused, the replay diverges at its first host call, and Golem fails the update
//   (UPDATE_REPLAY_FAILED; before, idle function workers were moved so);
// - waits (at most `bound`) for the updates of the agents that are not suspended, and reports, by component, how many
//   were asked, applied, still queued (suspended, applied when each wakes), and every one Golem refused or failed
//   (`FailedUpdate`: the agent stays on its old revision), loudly, and goes on: an agent Golem will not move is left
//   where it is, not a failed deploy for this script (decision 553; `shem deploy golem` exits 1 on it, decision 508).
//   An agent left behind serves on its old code, its calls and its own timers included, until it is moved (decision
//   509: Shem does not check a target's revision on the request path). Golem has no way to stop an agent short of
//   deleting it, so that is said too, as what deleting it (`golem agent delete`) would end.
//
// An owner and its wakers move as one unit (decision 672). A waker carries one owner's wake-ups: an actor's timers
// (its own wakers, keyed by its actor name, its key and an index) or a record's deadline (`rc:<handle>`). Each waker's
// owner is derived from the owner (`ownersOf`), never by elimination. The move asks every other agent's update first,
// owners included, waits for them, and then asks a waker's update only once its owner is on the revision: already, or
// its update applied. A waker whose owner stays behind (refused or failed) stays with it, named, agents-left. A waker
// whose owner's update is still queued (the owner mid-invocation), or which this move does not move (`only`, or
// `leave`, a check's stand-in for a failed update), is held, named, and moved by a later move once its owner is there.
// A waker no owner accounts for is not moved, and fails the move by name, agents-left.
//   Why the owner first: a split unit loses wake-ups across a protocol. An actor of one protocol sends `wake` to its
// waker, which refuses another protocol's envelope; a waker's refusal has no recovery hook (no ON_REFUSED, no origin to
// tell), so the timer is lost. The other way, a waker's old wake-up to a moved actor is refused by the actor, which
// arms its timers again from its own state (ON_REFUSED, decision 669), and is safe. Moving wakers first would split a
// unit whose owner's update then fails; owner first, a failed owner keeps its wakers.
//   Why nothing is lost between the owner's move and its wakers': within one protocol no envelope is refused either
// way, so a unit split for that moment loses nothing. Across a protocol the move runs only inside the deploy's gate
// (decision 670: shut, drained, switched, moved, then lifted with `moved`). While it is shut no owner takes a turn: the
// router admits no call (503 Deploying); the drain ended with no actor, record or worker running, suspended or with
// work pending; every waker holds its wake-up or expiry (`whileGated`), and a timer agent puts its call off into
// itself. So no owner sends its waker anything in that window. What crosses after it is a waker's held invocation
// ending on its old code once the gate lifts: its wake-up, of the old protocol, is refused by the moved owner, which
// arms it again from its state, and that `wake` runs after the waker's own update, on the new code; a duplicate
// (the waker's scheduled `wake`) refused by the moved waker is dropped, its wake-up being kept by the owner. So no nudge
// is needed. DG13's "timer due while the gate was shut" (scripts/deploys.mjs) is a moved actor's timer across the move
// firing once (mutant `actor-moves-alone`, receipt-retention-mutants.mjs: an actor moved, its wakers left), and
// scripts/old-agents.mjs's old-agent-behind-serves a left-behind actor's timer firing (mutant `waker-unowned`: every
// waker moved as a plain helper, as the move did before decision 672).
//
// Shem's reaper, creator and per-call agents (`<prefix>Call`) are ephemeral: nothing of them to move. A helper of another
// Shem protocol left behind is refused by every agent of this one (src/shem-golem.ts's protocol guard), so a move
// leaves none: its senders are moved by the deploy's step 4 already (the reaper's `pool`), and found on the revision
// here. A one-way wire an old helper sends after the move (a waker's wake-up at the end of a sleep begun on the old code)
// is refused by its receiver, which recovers it from its own state: an actor arms its timers again, and a record its
// expiry. An agent whose snapshot the new code's Schemas cannot read is still moved: its state is
// read at its next wire, where Shem refuses to host it (Unavailable to its callers), as on every provider; an agent
// whose snapshot the new code cannot load at all is failed by Golem, and left behind.
//
// Part of shem-golem's deploy library (`shem-golem/deploy`, deploy.mjs, its step 5); run on its own by
//   node scripts/update-agents.mjs <component id> [...]   (SHEM_GOLEM_API_URL, required: no fallback to
//   the main local server's port, as scripts/env.mjs has it; SHEM_GOLEM_API_TOKEN)
// which exits non-zero if any update was refused or failed (the agent left on its old code: the deploy's
// "agents-left", exit 1, decision 508), or if it could not do this (a listing or a REST call that failed). The listing is paged (`PAGE` agents a
// page, each its own REST call, bounded as every REST call is): Golem's scan of a component's agents takes time in
// proportion to them (G54, about 70 s for 4000), so one unpaged request cannot fit a bound; a page that fails ends the
// move, naming the page and the cursor it had reached, as what was listed is not all there is.

/** The agents a page of the listing asks for (Golem's `workers/find` `count`). */
export const PAGE = 100
/** Ticket 104 (G54, a Golem TODO): how long a page of the listing may take. Golem's enumeration scans the
 *  environment's agents for every page, whatever its size or component: a full scan of 4000 agents took 69 s (G54), a
 *  page of a small component 25.6 s to 27.7 s, past the 30 s every other REST call has. So a page gets 120 s, a known
 *  server cost with its stated limit, not a bound raised to hide a race; past it the move fails, naming the page and
 *  the cursor reached. */
export const PAGE_BOUND = 120_000
// (`answerKind`, what a failed answer of Golem's is, transient or permanent: scripts/answer-kind.mjs, shared with the
// provider's metadata reads, decision 585's ruling)
import { answerKind } from "./scripts/answer-kind.mjs"
import { createHash } from "node:crypto"
import { actorOfTag } from "./dist/actor-tag.js"
export { answerKind }

/** Whether an agent type is a Shem actor's (by its methods) or a Shem function worker's. */
const kindOf = (t) => {
  const names = new Set((t.methods ?? []).map((m) => m.name))
  if (names.has("deliver") && names.has("exists") && names.has("waiting")) return "actor"
  // (a worker's: `run`, and a timed call's `arm`, `cancelTimed` and `timedLook`, decision 504)
  if (names.has("run") && [...names].every((n) => ["run", "arm", "cancelTimed", "timedLook"].includes(n)) && /Shem function call/.test(t.description ?? "")) return "function"
  return undefined
}
/** The helper types a manual update moves, as actors are (by its snapshot, waited for unless Suspended): a component's
 *  inboxes (pool inboxes, records, per-call inboxes), senders and log. */
export const MANUAL_HELPERS = ["Inbox", "Sender", "Log"]
/** The kinds of a component's Shem helper agent types, by name (`helper`, moved by a manual update; `waker`, by an
 *  automatic one, even when Suspended): found from the component's own types, with no scope, from its reaper
 *  (`<prefix>Reaper`, the type with the method `revision`), whose prefix gives `<prefix>Inbox`, `Sender`, `Log` and
 *  `Waker`. Its reaper, creator and per-call `<prefix>Call` are ephemeral: nothing of them to move. */
const helperKinds = (types) => {
  const named = new Set(types.map((t) => t.type_name))
  const kinds = new Map()
  for (const t of types) {
    if (!t.type_name.endsWith("Reaper") || !(t.methods ?? []).some((m) => m.name === "revision")) continue
    const prefix = t.type_name.slice(0, -"Reaper".length)
    for (const h of MANUAL_HELPERS) if (named.has(`${prefix}${h}`)) kinds.set(`${prefix}${h}`, "helper")
    if (named.has(`${prefix}Waker`)) kinds.set(`${prefix}Waker`, "waker")
  }
  return kinds
}
/** The names of a component's agent types (`types`, as `updateAgents` takes them) whose agents the move moves, Shem's
 *  own: its actors, function workers and helpers. A check of what was left behind reads these, not every durable type:
 *  an application's own agent (the test app's `TriggerLog`) is not Shem's to move. */
export const shemTypes = (types) => new Set([...types.filter((t) => kindOf(t) !== undefined).map((t) => t.type_name), ...helperKinds(types).keys()])
/** Decision 669: every Shem agent is moved by a manual update, never an automatic one (above). */
export const MANUAL_ONLY = true
/** What `only` may restrict a move to, for a check: `helpers`, Shem's helper agents alone (the actors left behind,
 *  with their own wakers: decision 672);
 *  `pool`, the pools alone: the pool inboxes (`ShemInbox("pool-<n>-<i>")`, the slots of every caller's awaited calls),
 *  the worker pool's claim agents (`ShemInbox("wpool-<n>-<j>")`) and its workers (`ShemFunction("w-<n>-<j>-<i>")`), the
 *  actors, records and timer agents left behind (scripts/old-agents.mjs's old-agent-skew-nested-refused). */
export const ONLY = { helpers: { kinds: new Set(["helper", "waker"]) }, pool: { kinds: new Set(["helper", "function"]), name: /^Shem[A-Za-z0-9]*(Inbox\("w?pool-\d+-\d+"\)|Function\("w-\d+-\d+-\d+"\))$/ } }

/** The Shem actor name an actor type's agents serve, from its `deliver` method's description, the actor's tag
 *  (src/actor-tag.ts, decision 672): the name its wakers' keys are derived from, which its agent type name, the name
 *  in Pascal case, does not give back. Undefined for a type whose code wrote no tag: its wakers fail the move by name. */
const actorNameOf = (t) => actorOfTag((t.methods ?? []).find((m) => m.name === "deliver")?.description)
const sha256 = (text) => createHash("sha256").update(text).digest("hex")
const keyOf = (name) => { try { return JSON.parse(name.slice(name.indexOf("(") + 1, -1)) } catch { return undefined } }
/**
 * Each waker of a component's listing (`agents`, as `workers/find` answers them) by its owner's agent name, decision
 * 672, derived from the owner, never by elimination: an actor's wakers are keyed by its actor name, its agent's key and
 * an index (`sha256([actor, key, i])`, src/shem-golem.ts's `wake`), so each actor's are found at i = 0, 1, ... in the
 * listing, the indices given out in order and never deleted by Shem; and, past a gap (one deleted by hand), up to the
 * component's count of wakers, should any be left unaccounted for after the first pass. A record's expiry waker is
 * keyed by the record's handle (`rc:<handle>`, or `rc:<handle>:p<protocol>` when armed again), naming its owner. A waker
 * neither accounts for is left out: the move does not move it, and says so (`updateAgents`).
 */
export const ownersOf = (agents, types) => {
  const names = agents.map((a) => a.agentId?.agentId ?? "")
  const typeOf = (n) => n.slice(0, n.indexOf("("))
  const kinds = helperKinds(types)
  const wakerTypes = new Set([...kinds].filter(([, k]) => k === "waker").map(([t]) => t))
  const wakers = new Map()
  for (const n of names) if (wakerTypes.has(typeOf(n))) { const k = keyOf(n); if (typeof k === "string") wakers.set(`${typeOf(n)}\u0000${k}`, n) }
  const owners = new Map()
  // (a record's waker: its owner named in its key, the inbox type of the waker's prefix)
  for (const [at, n] of wakers) {
    const [type, k] = at.split("\u0000")
    const r = /^rc:(.*?)(:p\d+)?$/.exec(k)
    if (r !== null) owners.set(n, `${type.slice(0, -"Waker".length)}Inbox(${JSON.stringify(r[1])})`)
  }
  // (an actor's: its component's waker types, `<prefix>Waker`, the one its agents use being the component's own)
  const actors = new Map(types.filter((t) => kindOf(t) === "actor").map((t) => [t.type_name, actorNameOf(t)]))
  const derive = (cap) => {
    for (const n of names) {
      const actor = actors.get(typeOf(n)), key = keyOf(n)
      if (actor === undefined || typeof key !== "string") continue
      for (const wt of wakerTypes) for (let i = 0; cap === 0 || i < cap; i++) {
        const w = wakers.get(`${wt}\u0000${sha256(JSON.stringify([actor, key, i]))}`)
        if (w !== undefined) owners.set(w, n)
        else if (cap === 0) break
      }
    }
  }
  derive(0)
  if (owners.size < wakers.size) derive(wakers.size)
  return owners
}
/** Each of the components named by id (`ids`) as `updateAgents` takes it, its current revision and that revision's agent
 *  types read through Golem's REST API (`rest`, as `updateAgents`'s). */
export const componentsFor = async (rest, ids) => {
  const components = []
  for (const id of ids) {
    const c = await rest(`components/${id}`)
    const meta = await rest(`components/${id}/revisions/${c.revision}`)
    components.push({ name: c.componentName ?? id, id, revision: c.revision, types: (meta?.metadata?.agentTypes ?? []).map((t) => ({ ...t, type_name: t.type_name ?? t.typeName })) })
  }
  return components
}
/**
 * Moves the Shem agents of each of `components` (`{ name, id, revision, types }`: `types`, its agent types as Golem's
 * REST API or CLI lists them, `{ type_name, methods, description }`) to `revision`. `rest(path, init)` calls Golem's REST
 * API (`/v1/<path>`, JSON, throwing on a status that is not 2xx); `say` reports, `err` says what went wrong. Returns
 * `{ clean, moved, failed, actors, behind }`: whether every update asked was taken and none failed, how many updates were asked,
 * each agent left on its old revision, Golem having refused or failed its update, `{ component, agent, reason }`
 * (each also said on `err`, loudly), and each actor agent whose update was asked and has not failed,
 * `{ component, agent }` (`rollback` asks each whether its code reads its state), and every agent left off the
 * revision, queued, failed or held, `{ component (its id), agent, revision }` (decision 677: the gate's `kept`).
 */
export const updateAgents = async ({ rest, say, err = (s) => console.error(s), components, bound = 60_000, pageBound = PAGE_BOUND, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), only, leave: leaving = [] }) => {
  const leave = new Set(leaving)
  const kept = only === undefined ? undefined : ONLY[only]
  if (only !== undefined && kept === undefined) throw new Error(`update-agents: no restriction ${only} (the restrictions: ${Object.keys(ONLY).join(", ")})`)
  let moved = 0
  const left = [], actors = [], behind = []
  for (const c of components) {
    const t0 = Date.now()
    const kinds = new Map()
    for (const t of c.types) { const k = kindOf(t); if (k !== undefined) kinds.set(t.type_name, k) }
    for (const [type, k] of helperKinds(c.types)) kinds.set(type, k)
    if (kept !== undefined) for (const [type, k] of [...kinds]) if (!kept.kinds.has(k)) kinds.delete(type)
    if (kinds.size === 0) { say(`${c.name}: no Shem agent types${only === undefined ? "" : ` (only ${only})`}; nothing to move`); continue }
    // (every agent of the component, paged, then those of Shem's actor and function types below the revision)
    const agents = []
    for (let cursor, n = 1; ; n++) {
      let page
      const t = Date.now()
      try { page = await rest(`components/${c.id}/workers/find`, { method: "POST", body: JSON.stringify({ count: PAGE, precise: true, ...(cursor ? { cursor } : {}) }), signal: AbortSignal.timeout(pageBound) }) }
      catch (e) { throw new Error(`${c.name}: the listing of its agents failed at page ${n} (cursor ${cursor === undefined ? "none, the first" : JSON.stringify(cursor)}, ${agents.length} agents listed before it), so nothing is moved: ${String(e?.message ?? e).split("\n")[0]}`) }
      agents.push(...(page?.workers ?? []))
      say(`${c.name}: listing page ${n}: ${agents.length} agents so far, in ${((Date.now() - t) / 1000).toFixed(1)} s`)
      // (a cursor that does not advance would list the same page for good: refused, as the listing cannot be complete)
      if (page?.cursor && JSON.stringify(page.cursor) === JSON.stringify(cursor)) throw new Error(`${c.name}: the listing of its agents answered page ${n}'s own cursor (${JSON.stringify(cursor)}) as the next, so nothing is moved`)
      cursor = page?.cursor
      if (!cursor) break
    }
    const old = agents.flatMap((a) => {
      const name = a.agentId?.agentId ?? ""
      const type = name.slice(0, name.indexOf("("))
      const kind = kinds.get(type)
      // (not on the revision: below it after a deploy, above it after a rollback, `rollback`)
      return kind !== undefined && (kept?.name === undefined || kept.name.test(name)) && Number(a.componentRevision) !== Number(c.revision) ? [{ name, kind, status: a.status, revision: Number(a.componentRevision), above: Number(a.componentRevision) > Number(c.revision) }] : []
    })
    // (each waker's owner, decision 672: the actor or record whose wake-ups it carries, derived from the owner, never by
    // elimination, `ownersOf`; a waker moves only once its owner is on the revision, and stays with an owner that stays)
    const owners = ownersOf(agents, c.types)
    const asked = [], refused = [], already = [], pendingAlready = []
    // (an agent mid-invocation (a function worker in its run, a waker in its sleep, or any agent Running or Suspended):
    // its update queued behind that invocation, which ends on the code it began with; named in the report)
    const mid = old.filter((a) => a.status === "Running" || a.status === "Suspended").map((a) => `${a.name} (${a.status})`)
    const failed = [], applied = new Set()
    const ask = async (list) => {
      for (const a of list) {
        try {
          // (every Shem agent by a manual update, never an automatic one: `MANUAL_ONLY`)
          await rest(`components/${c.id}/workers/${encodeURIComponent(a.name)}/update`, { method: "POST", body: JSON.stringify({ mode: "manual", targetRevision: Number(c.revision), disableWakeup: true }) })
          asked.push(a)
        } catch (e) {
          // (refused, read back: an agent at the revision already, moved between the listing and the update, is moved, not
          // refused. Seen: Golem answered 400 "Worker is already at the target version" for ShemHangs, listed below it, in
          // a handover-prompt run of 2026-12-16 (a check since replaced by watch-moved), and the deploy failed)
          let m
          try { m = await rest(`components/${c.id}/workers/${encodeURIComponent(a.name)}`) } catch {}
          const why = String(e?.message ?? e).split("\n")[0]
          if (Number(m?.componentRevision) === Number(c.revision)) already.push(a.name)
          // (a 400 for an agent whose metadata shows its update to this same revision pending: queued already, by an
          // earlier move, and applied when it wakes, so counted queued, not refused; anything else stays a refusal.
          // Seen: Golem answered 400 "The same update is already in progress" for a waker asleep in a record's 24 h
          // retention, deploys-1 and deploys-2 of 2026-12-22, DG17, decision 676)
          else if (/: 400 /.test(why) && (m?.updates ?? []).some((u) => u.type === "PendingUpdate" && Number(u.targetRevision) === Number(c.revision))) { asked.push(a); pendingAlready.push(a.name) }
          else { refused.push(`${a.name}: ${why}`); left.push({ component: c.name, agent: a.name, reason: why }) }
        }
      }
      // (the updates of the agents not suspended, waited for, of every kind; a suspended or interrupted agent's update is
      // applied when something next resumes it: a sleeping waker's when its sleep ends, a suspended worker's when its run does)
      const watched = list.filter((a) => asked.includes(a) && a.status !== "Suspended" && a.status !== "Interrupted")
      const until = Date.now() + bound
      while (watched.some((a) => !applied.has(a.name) && !failed.some((f) => f.startsWith(`${a.name}:`))) && Date.now() < until) {
        for (const a of watched) {
          if (applied.has(a.name) || failed.some((f) => f.startsWith(`${a.name}:`))) continue
          let m
          // (a permanent answer ends this agent's wait at once, named; a transient one is asked again, `answerKind`)
          try { m = await rest(`components/${c.id}/workers/${encodeURIComponent(a.name)}`) } catch (e) {
            const said = String(e?.message ?? e).split("\n")[0]
            if (answerKind(said) === "permanent") {
              const why = `its metadata answered permanently (not retried): ${said}`
              failed.push(`${a.name}: ${why}`)
              left.push({ component: c.name, agent: a.name, reason: why })
            }
            continue
          }
          if (Number(m?.componentRevision) === Number(c.revision)) { applied.add(a.name); continue }
          const f = (m?.updates ?? []).find((u) => /fail/i.test(u.type ?? "") && Number(u.targetRevision) === Number(c.revision))
          // (the reason as Golem records it: its details, or the whole record)
          if (f !== undefined) {
            const why = f.details ?? f.message ?? f.reason ?? JSON.stringify(f)
            failed.push(`${a.name}: ${why}`)
            left.push({ component: c.name, agent: a.name, reason: String(why) })
          }
        }
        await sleep(500)
      }
      return watched
    }
    // (first every agent but the wakers, owners included; then each waker whose owner is on the revision)
    const owned = old.filter((a) => a.kind === "waker")
    const watched = await ask(old.filter((a) => a.kind !== "waker" && !leave.has(a.name)))
    const onRevision = new Set(agents.filter((a) => Number(a.componentRevision) === Number(c.revision)).map((a) => a.agentId?.agentId ?? ""))
    const listed = new Set(agents.map((a) => a.agentId?.agentId ?? ""))
    const follow = [], held = [], gone = []
    for (const w of owned) {
      const owner = owners.get(w.name)
      if (owner === undefined) {
        // (a waker no owner accounts for: not moved, as which agent it keeps in step with is not known; the move fails
        // by name, agents-left)
        const why = "no actor or record of this component accounts for it (its owner deleted, or of a type this revision no longer has), so it is not moved: which agent's protocol it must keep is not known"
        refused.push(`${w.name}: ${why}`); left.push({ component: c.name, agent: w.name, reason: why })
      } else if (!listed.has(owner)) { gone.push(w.name); follow.push(w) }
      else if (onRevision.has(owner) || applied.has(owner) || already.includes(owner)) follow.push(w)
      else if (left.some((l) => l.agent === owner)) {
        const why = `its owner ${owner} stays on its old revision, so it stays with it`
        refused.push(`${w.name}: ${why}`); left.push({ component: c.name, agent: w.name, reason: why })
      } else held.push(`${w.name} (with ${owner})`)
    }
    watched.push(...await ask(follow))
    const waiting = asked.length - applied.size - failed.length
    for (const a of asked) if (a.kind === "actor" && !failed.some((f) => f.startsWith(`${a.name}:`))) actors.push({ component: c.name, agent: a.name })
    // (one not suspended whose update neither applied nor failed within the bound: named, as it may still run old code)
    const late = watched.filter((a) => !applied.has(a.name) && !failed.some((f) => f.startsWith(`${a.name}:`))).map((a) => `${a.name} (${a.status})`)
    const above = old.filter((a) => a.above).length
    say(`${c.name}: ${old.length} Shem agents ${above === 0 ? "below" : `off (${above} above it)`} revision ${c.revision}; ${asked.length} updates asked, ${applied.size} applied, ${waiting} queued (applied as each wakes), in ${Date.now() - t0} ms` +
      (mid.length > 0 ? `; ${mid.length} mid-invocation, each finishing on its code and moved when it ends (${mid.join(", ")})` : "") +
      (already.length > 0 ? `; ${already.length} at the revision already when asked (${already.join(", ")})` : "") +
      (pendingAlready.length > 0 ? `; ${pendingAlready.length} with their update to it pending already when asked, queued (${pendingAlready.join(", ")})` : "") +
      (held.length > 0 ? `; ${held.length} wakers held with their owner, not on the revision yet (its update queued, or not moved by this move): a later move moves them (${held.join(", ")})` : "") +
      (gone.length > 0 ? `; ${gone.length} wakers whose record is gone, moved (${gone.join(", ")})` : "") +
      (leave.size > 0 ? `; left by the caller with their wakers (${[...leave].join(", ")})` : ""))
    moved += asked.length
    // (decision 677: every agent this move leaves off the revision, queued mid-invocation, failed or held, by its
    // component and the revision it is on: the gate's `kept`, which lets each finish on its own code)
    for (const a of old.filter((a) => !applied.has(a.name) && !already.includes(a.name))) behind.push({ component: c.id, agent: a.name, revision: a.revision })
    if (late.length > 0) err(`shem-golem update-agents: ${c.name}: not yet on revision ${c.revision} after ${bound} ms (queued, applied at its next idle moment): ${late.join(", ")}`)
    for (const r of refused) err(`shem-golem update-agents: ${c.name}: refused, so it stays on its old revision: ${r}`)
    for (const f of failed) err(`shem-golem update-agents: ${c.name}: failed, so it stays on its old revision: ${f}`)
  }
  if (left.length > 0) err(`shem-golem update-agents: ${left.length} Shem agents left on their old revision (above), not moved: each serves on its old code, its calls and its own timers included, until it is moved. Golem cannot stop an agent short of deleting it (golem agent delete)`)
  return { clean: left.length === 0, moved, failed: left, actors, behind }
}
