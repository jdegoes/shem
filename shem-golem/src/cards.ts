/**
 * Least-privilege Golem permission cards for Shem actors, derived from the
 * whole application's implementations.
 *
 * One actor's permissions say which actor types it requests and creates,
 * but a callee also answers its callers; across the application those are
 * known too: the implementations that request or create it. So each actor
 * type's agent may read its own id and metadata (restoring it from its
 * snapshot reads both), invoke `deliver` on exactly the types it requests,
 * creates or is requested by (and itself, for timers), the function worker
 * and its input agent (what it sends a running call, and interruption) only
 * if it calls functions, the inboxes' push, pushCall, pushAll, pushCallAll and waitRoom (it waits for room for
 * what a caller holds, `shem/internal/bounds.ts`) only if it streams, their
 * finish and finishCall (a router's call's end goes to its inbox, its own or a
 * pool inbox's), the reaper (`reap`: an agent that
 * holds no actor has itself deleted, ticket 24), the waker (`wake`: it brings
 * a timer's wake-up when it is due) and the settler (`settle`: an
 * earlier revision's router awaits its promise, which a settler completes). Helper
 * agents keep the default card. Pure: no Golem SDK, so it runs at build
 * time. A handler's trigger (`trigger.<call>`) names a declared call, so it is
 * in an actor's permissions; one made through the foundation (`Core`'s
 * `request(id).m(…).trigger()`, with no call to await it) is not: declare the
 * types such calls reach (`reaches`).
 */
import { Actor } from "shem"
import type { ActorImpl } from "shem/provider"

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
}
export interface Card { readonly lowerBound: { readonly positive: ReadonlyArray<string> } }

/** The `initialCard` of every actor agent type in the application, by agent type name. */
export const cards = (app: ReadonlyArray<Component>): Record<string, { readonly initialCard: Card }> => {
  const where = new Map<string, string>()                    // actor type -> component
  for (const c of app) for (const a of c.actors) where.set(a.definition.name, c.component)
  // what each actor reaches: its permissions, and the types its triggered calls reach (as declared)
  const perms = new Map(app.flatMap((c) => c.actors.map((a) => {
    const r = Actor.permissions(a)
    return [a.definition.name, { ...r, calls: [...r.calls, ...(c.reaches?.[a.definition.name] ?? [])] }] as const
  })))
  const agent = (component: string, type: string, verb: string) => `agent(?env/${component}/${type}(*)) @ ?agent : invoke : ${verb}`
  const prefix = (c: Component) => "Shem" + pascal(c.scope ?? "")
  const out: Record<string, { readonly initialCard: Card }> = {}
  for (const c of app) for (const a of c.actors) {
    const name = a.definition.name
    const r = perms.get(name)!
    const callers = [...perms].filter(([, x]) => x.calls.includes(name) || x.creates.includes(name)).map(([n]) => n)
    const peers = [...new Set([name, ...r.calls, ...r.creates, ...callers])].sort()
    const streams = Object.values(a.definition.methods as Record<string, { schemas: { emits: { ast: { _tag: string } } } }>).some((m) => m.schemas.emits.ast._tag !== "Never")
    const positive = [
      "env(?agent) @ ?agent : read : GOLEM_AGENT_ID",
      // (its own metadata: restoring it from its snapshot, `Snapshot.ref`, reads its id so; without it every load of a
      // snapshot is denied, a recovery and an automatic update of the agent to a later revision alike)
      "agent(?agent) @ ?agent : view : *",
      ...peers.filter((p) => where.has(p)).map((p) => agent(where.get(p)!, "Shem" + pascal(p), "deliver")),
      ...(r.functions.length > 0 ? ["run", "push", "cancel"].map((v, i) => agent(c.component, `${prefix(c)}${i === 0 ? "Function" : "FunctionInput"}`, v)) : []),
      ...(streams ? app.flatMap((k) => ["push", "pushCall", "pushAll", "pushCallAll", "waitRoom"].map((v) => agent(k.component, `${prefix(k)}Inbox`, v))) : []),
      // (a router's call's end goes to its inbox, in whichever component the router is, ticket 26: one of its own, or
      // one of the router's component's pool, by the call's handle)
      ...app.flatMap((k) => ["finish", "finishCall"].map((v) => agent(k.component, `${prefix(k)}Inbox`, v))),
      // (an agent that holds no actor, a created id never created, has itself deleted, ticket 24)
      agent(c.component, `${prefix(c)}Reaper`, "reap"),
      // (a timer's wake-up is brought by a waker that sleeps until it is due, as Golem's scheduler runs a scheduled one
      // up to 2 s late or more; and an agent cannot call itself)
      agent(c.component, `${prefix(c)}Waker`, "wake"),
      // (a router of an earlier revision awaits its promise: a settler, a durable helper, completes it, ticket 26)
      agent(c.component, `${prefix(c)}Settler`, "settle")
    ]
    out["Shem" + pascal(name)] = { initialCard: { lowerBound: { positive } } }
  }
  return out
}
