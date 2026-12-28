/**
 * Least-privilege Golem permission cards for Shem actors, derived from the
 * whole application's implementations.
 *
 * One actor's permissions say which actor types it requests and creates,
 * but a callee also answers its callers; across the application those are
 * known too: the implementations that request or create it. So each actor
 * type's agent may read its own id and metadata (restoring it from its
 * snapshot reads both), invoke `deliver` (and `cancelTimer`, a timed call's
 * cancel) on exactly the types it requests,
 * creates or is requested by (and itself, for timers), the function worker
 * (`run`; a timed call's `arm` and `cancelTimed`)
 * and its input agent (what it sends a running call, and its release once it
 * has handled the call's end, Invariant Q) only if it
 * calls functions, the inboxes' push, pushAll and waitRoom (it waits for room for
 * what a caller holds, `shem/internal/bounds.ts`) only if it streams, their
 * finish (a router's call's end goes to its inbox), their lease and letGo, a
 * record's admit and attached (a receipt's first look goes through the actor,
 * which admits its reader to the record and watches a re-attached router), and
 * `view` of the routers, waiters and function workers (Invariant Q, the writer watches
 * a call's reader: its agent's metadata, its lease, then its last word), its
 * peers' metadata (whether one is there), the reaper (`reap`: an agent that
 * holds no actor has itself deleted, ticket 24), the waker (`wake`: it brings
 * a timer's wake-up when it is due), the
 * creator (`create`: it makes an actor's agent passing it no environment), and
 * read the variables the component lists (`env`). Each component's creator gets
 * a card that lets it read no variable, and so do its senders (`deliver` on
 * every actor type: they send its callers' wires). Other helper agents keep the
 * default card. Pure: no Golem SDK, so it runs at build
 * time. A handler's trigger (`trigger.<call>`) names a declared call, so it is
 * in an actor's permissions; one made through the foundation (`Core`'s
 * `request(id).m(…).trigger()`, with no call to await it) is not: declare the
 * types such calls reach (`reaches`).
 */
import { Actor } from "shem"
import type { ActorImpl } from "shem/provider"
import { scopeSuffix, scopeSuffixes } from "./scope-suffix.js"

const pascal = (s: string) => s.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("")

/** One component of the application: its name in `golem.yaml`, its Shem
 *  `scope` (as given to `host`), and the actors it hosts. */
export interface Component {
  readonly component: string
  readonly scope?: string
  readonly actors: ReadonlyArray<ActorImpl<any, any, any, any>>
  /** Actor types an actor reaches by calls it triggers through the foundation (`.trigger()`, with no call
   *  to await them), which its permissions cannot show: by actor type, the types it reaches so. */
  readonly reaches?: Readonly<Record<string, ReadonlyArray<string>>>
  /** (tests only) Whether its actors may read the component's own test trace setting (`traceVariable(scope)`), so that
   *  the trace's hooks run in their agents as in the router's when the component's environment sets it. Off by
   *  default: a production component's cards grant no read of it, and its hooks, which read it as unset, stay inert. */
  readonly traced?: boolean
  /** The environment variables its actors may read (`process.env`), beyond the id Golem gives each: none by default.
   *  Each reads its own component's value, as on every other provider: Shem has every actor's agent made by its
   *  creator (`ShemCreator`, whose card lets it read no variable), so no caller's variables reach it. */
  readonly env?: ReadonlyArray<string>
}

/** The environment variable that turns on a component's test trace (`"1"`): named by its Shem `scope`, as its helper
 *  agent types are, its suffix `scopeSuffix(scope)` (src/scope-suffix.ts: `SHEM_GOLEM_TRACE` for none,
 *  `SHEM_GOLEM_TRACE_OTHER` for `other`). Golem gives an agent created
 *  by another the variables its creator may read, ahead of its own component's (README, Permission cards), so a name
 *  shared by every component would let an agent read its creator's component's setting; scopes differ between the
 *  components of an application, so each component's agents read only the setting their own component sets. */
export const traceVariable = (scope?: string): string => (scope ?? "") === "" ? "SHEM_GOLEM_TRACE" : `SHEM_GOLEM_TRACE_${scopeSuffix(scope!)}`
/** The environment variable that turns on a component's creation times (`"1"`, tests only): its senders log each
 *  creation's trigger-to-visible time naming the agent made (`x-shem-test-create-visible-ms`, creator-checks.mjs's
 *  creation-under-load). Apart from the trace, so that a component can log its times untraced (the other component,
 *  router-cancel-untraced); named by scope as `traceVariable` is, for the same reason, by `scopeSuffix`:
 *  SHEM_GOLEM_TEST_TIMES_OTHER. */
export const testTimesVariable = (scope?: string): string => (scope ?? "") === "" ? "SHEM_GOLEM_TEST_TIMES" : `SHEM_GOLEM_TEST_TIMES_${scopeSuffix(scope!)}`
export interface Card { readonly lowerBound: { readonly positive: ReadonlyArray<string> } }

/** What an actor's card grants by: whether it calls functions (a function's worker, its input agent, its sender's
 *  `run`), whether it streams (the inboxes' `push`, `pushAll` and `waitRoom`), and whether it receives (the inboxes'
 *  `applied`: its answer to a sender's `~inwait`, ticket 111's input bound). */
const capabilitiesOf = (a: ActorImpl<any, any, any, any>): { readonly functions: boolean; readonly streams: boolean; readonly receives: boolean } => ({
  functions: Actor.permissions(a).functions.length > 0,
  receives: Object.values(a.definition.methods as Record<string, { schemas: { receives: { ast: { _tag: string } } } }>).some((m) => m.schemas.receives.ast._tag !== "Never"),
  streams: Object.values(a.definition.methods as Record<string, { schemas: { emits: { ast: { _tag: string } } } }>).some((m) => m.schemas.emits.ast._tag !== "Never")
})

/** Each actor agent type's capabilities (`capabilitiesOf`), by agent type name: what scripts/cards-calls-check.mjs
 *  reads to know which of the provider's capability-gated calls an actor's agent can reach. */
export const capabilities = (app: ReadonlyArray<Component>): Record<string, { readonly functions: boolean; readonly streams: boolean; readonly receives: boolean }> =>
  Object.fromEntries(app.flatMap((c) => c.actors.map((a) => ["Shem" + pascal(a.definition.name), capabilitiesOf(a)] as const)))

/** The `initialCard` of every actor agent type in the application, by agent type name. */
export const cards = (app: ReadonlyArray<Component>): Record<string, { readonly initialCard: Card }> => {
  // (refused by name, as the application is defined, if two components' scopes name their variables alike)
  scopeSuffixes(app.map((c) => c.scope ?? ""))
  const where = new Map<string, string>()                    // actor type -> component
  for (const c of app) for (const a of c.actors) where.set(a.definition.name, c.component)
  // what each actor reaches: its permissions, and the types its triggered calls reach (as declared)
  const perms = new Map(app.flatMap((c) => c.actors.map((a) => {
    const r = Actor.permissions(a)
    return [a.definition.name, { ...r, calls: [...r.calls, ...(c.reaches?.[a.definition.name] ?? [])] }] as const
  })))
  const agent = (component: string, type: string, verb: string) => `agent(?env/${component}/${type}(*)) @ ?agent : invoke : ${verb}`
  const prefix = (c: Component) => "Shem" + pascal(c.scope ?? "")
  const view = (component: string, type: string) => `agent(?env/${component}/${type}(*)) @ ?agent : view : *`
  const out: Record<string, { readonly initialCard: Card }> = {}
  for (const c of app) for (const a of c.actors) {
    const name = a.definition.name
    const r = perms.get(name)!
    const callers = [...perms].filter(([, x]) => x.calls.includes(name) || x.creates.includes(name)).map(([n]) => n)
    const peers = [...new Set([name, ...r.calls, ...r.creates, ...callers])].sort()
    const { streams, receives } = capabilitiesOf(a)
    const positive = [
      "env(?agent) @ ?agent : read : GOLEM_AGENT_ID",
      // (a component traced for tests, `traced`: the provider's test trace, which its hooks read; without the grant an
      // actor's agent read it as unset, and its hooks did nothing, while the router's and the worker's, which carry no
      // card, ran: decision 462's router-stream-late-element. Its own component's only, `traceVariable`)
      ...(c.traced === true ? [`env(?agent) @ ?agent : read : ${traceVariable(c.scope)}`] : []),
      // (the variables the application lets its actors read, `env`: each its own component's, `ShemCreator`)
      ...(c.env ?? []).map((v) => `env(?agent) @ ?agent : read : ${v}`),
      // (its own metadata: restoring it from its snapshot, `Snapshot.ref`, reads its id so; without it every load of a
      // snapshot is denied, a recovery and an automatic update of the agent to a later revision alike)
      "agent(?agent) @ ?agent : view : *",
      ...peers.filter((p) => where.has(p)).map((p) => agent(where.get(p)!, "Shem" + pascal(p), "deliver")),
      // (a call it refused, from a caller of another Shem protocol, told to the call's origin: a calling peer's agent, or
      // any component's inbox, by its fixed `refused`, decision 569)
      ...peers.filter((p) => where.has(p)).map((p) => agent(where.get(p)!, "Shem" + pascal(p), "refused")),
      ...app.map((k) => agent(k.component, `${prefix(k)}Inbox`, "refused")),
      // (a timed call to a peer, kept among the peer's own timers, cancelled by `Invocation.cancelTimer`: the peer's
      // `cancelTimer`, decision 504)
      ...peers.filter((p) => where.has(p)).map((p) => agent(where.get(p)!, "Shem" + pascal(p), "cancelTimer")),
      // (each peer's metadata: before a wire goes to a peer's agent, whether it is there is read, so that an agent not
      // there is never called, Invariant R (a wire to one is sent to no one))
      ...peers.filter((p) => where.has(p)).map((p) => `agent(?env/${where.get(p)!}/Shem${pascal(p)}(*)) @ ?agent : view : *`),
      // (a function call: its worker's run; a timed one's arm and cancel, `keepTimed`, decision 504; its input slot's
      // push, a slot of its component's pool inbox (decision 591, F2; a function that receives: its cancel goes to its
      // worker's promise, A.4), and its release, the actor's last word toward it once it has handled the call's end,
      // Invariant Q; its worker's slot, claimed from a claim agent, and let go if its run is not sent, decision 598)
      ...(r.functions.length > 0 ? [...["run", "arm", "cancelTimed"].map((v) => agent(c.component, `${prefix(c)}Function`, v)), ...["inPush", "inRelease", "wClaim", "wUnsent"].map((v) => agent(c.component, `${prefix(c)}Inbox`, v))] : []),
      ...(streams ? app.flatMap((k) => ["push", "pushAll", "waitRoom"].map((v) => agent(k.component, `${prefix(k)}Inbox`, v))) : []),
      // (an actor with a method that receives answers its senders' `~inwait` in their calls' inboxes, ticket 111)
      ...(receives ? app.map((k) => agent(k.component, `${prefix(k)}Inbox`, "applied")) : []),
      // (a router's call's end goes to its inbox, in whichever component the router is, ticket 26: one of its own; the
      // writer watches the call's reader, Invariant Q: its lease, read from the inbox, and its release, `letGo`; a
      // submitted invocation's record, in whichever component it was submitted from: its readers admitted, `admit`, the
      // routers re-attached to it watched, `attached`, and its release, `letGo`, Invariant Q's step 2d)
      ...app.flatMap((k) => ["finish", "lease", "letGo", "admit", "attached"].map((v) => agent(k.component, `${prefix(k)}Inbox`, v))),
      // (the writer's watch reads the metadata of the call's reader, a router, an outside caller's waiter or a caller in a
      // function's worker, and of no other type, Invariant Q: the narrowest view that lets it act on a reader gone)
      ...app.flatMap((k) => ["Http", "Call", "Function"].map((t) => `agent(?env/${k.component}/${prefix(k)}${t}(*)) @ ?agent : view : *`)),
      // (a timer's wake-up is brought by a waker that sleeps until it is due, as Golem's scheduler runs a scheduled one
      // up to 2 s late or more; and an agent cannot call itself)
      agent(c.component, `${prefix(c)}Waker`, "wake"),
      // (traced only: an agent whose component's deployment cannot be read is listed in `/~held` while it lasts, by
      // the component's log "held-back", `upToDate`)
      agent(c.component, `${prefix(c)}Log`, "record"),
      // (traced only, as the trace's grant: a wire that says `x-shem-test-gate: <name>;` is applied once the log
      // `<name>` has an entry, which the actor's `deliver` reads by the log's `recentJson`, for tests (ticket 111's
      // IB-G1); without it Golem denied the read, and the actor failed for good, ib-all, 2026-12-27)
      ...(c.traced === true ? [agent(c.component, `${prefix(c)}Log`, "recentJson")] : []),
      // (an actor's agent it sends a wire to first is made by its creator, which passes it no environment, asked by its
      // component's sender, which this actor awaits and the sender never does the creator: `Sender`'s `create`; and
      // another component's inbox it answers to, `inboxMade`)
      agent(c.component, `${prefix(c)}Sender`, "create"),
      ...(app.length > 1 ? [agent(c.component, `${prefix(c)}Sender`, "makeInbox")] : []),
      // (a function call's run, sent by its component's sender, so that a dispatch Golem does not end holds the
      // sender, not this actor's turn: `Sender`'s `run`)
      ...(r.functions.length > 0 ? [agent(c.component, `${prefix(c)}Sender`, "run")] : [])
    ]
    out["Shem" + pascal(name)] = { initialCard: { lowerBound: { positive } } }
  }
  // Each component's creator (`ShemCreator`), which makes actors' agents: it may read no variable but the id Golem
  // gives each agent (and sets afresh for each it makes), so the agents it makes get no environment from it, only
  // their own component's. It touches any actor type of the application, and deletes nothing, itself included.
  for (const c of app) out[`${prefix(c)}Creator`] = {
    initialCard: {
      lowerBound: {
        positive: [
          "env(?agent) @ ?agent : read : GOLEM_AGENT_ID",
          ...[...where].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([type, component]) => agent(component, "Shem" + pascal(type), "touch")),
          // (another component's inbox, made before this component's actors push to it: `inboxMade`)
          ...app.filter((k) => k !== c).map((k) => agent(k.component, `${prefix(k)}Inbox`, "read"))
        ]
      }
    }
  }
  // Each component's senders (`ShemSender`), which send its callers' wires to actors' agents, in order: they may read
  // no variable but their id (and the component's test trace and creation times, where they are on), as the creator, so an agent a send makes
  // gets nothing from them; they invoke `deliver` on any actor type of the application, and `run` on their component's
// function workers. Each views itself, as an actor's
  // agent does: a sender is kept and updated by snapshot, and without that every load of its snapshot is denied, so a
  // deploy could not move the pool's senders to its revision (deploy-loads).
  for (const c of app) out[`${prefix(c)}Sender`] = {
    initialCard: {
      lowerBound: {
        positive: [
          "env(?agent) @ ?agent : read : GOLEM_AGENT_ID",
          ...(c.traced === true ? [`env(?agent) @ ?agent : read : ${traceVariable(c.scope)}`, `env(?agent) @ ?agent : read : ${testTimesVariable(c.scope)}`] : []),
          "agent(?agent) @ ?agent : view : *",
          ...[...where].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([type, component]) => agent(component, "Shem" + pascal(type), "deliver")),
          // (a relayed call it refused, of another Shem protocol, told to the call's origin, by its fixed `refused`, decision 569)
          ...[...where].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([type, component]) => agent(component, "Shem" + pascal(type), "refused")),
          ...app.map((k) => agent(k.component, `${prefix(k)}Inbox`, "refused")),
          // (a function call's run, by trigger, for a router or an actor of its component: `Sender`'s `run`)
          agent(c.component, `${prefix(c)}Function`, "run"),
          // (a router's touch failure handed to it, written in its component's log off the router's call, ticket 145:
          // `Sender`'s `keep`)
          agent(c.component, `${prefix(c)}Log`, "record"),
          // (an actor's agent, or another component's inbox, made by its component's creator, by trigger, then looked
          // for in Golem's metadata: `Sender`'s `create` and `makeInbox`)
          agent(c.component, `${prefix(c)}Creator`, "create"),
          ...(app.length > 1 ? [agent(c.component, `${prefix(c)}Creator`, "makeInbox")] : []),
          ...[...where].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([type, component]) => view(component, "Shem" + pascal(type))),
          ...app.filter((k) => k !== c).map((k) => view(k.component, `${prefix(k)}Inbox`))
        ]
      }
    }
  }
  return out
}
