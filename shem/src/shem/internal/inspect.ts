/**
 * One actor, as `shem inspect` shows it (ticket 66, `GET /<actor>/<key>`, decision 495): what its snapshot holds, read
 * and never written. Every provider reads the parts where it keeps them (the snapshot, its timers, its stored sends)
 * and hands them to `inspectedOf`, which, having the implementation, splits the stored tree into the root's state and
 * its active mode; the routes (the requests it made, the invocations it serves) need no Schema. The state is printed
 * as stored, encoded by its Schemas: nothing is decoded but to learn whether the code now running can read it (ticket
 * 13: one it cannot is shown all the same, undivided, with the reason).
 *
 * Nothing here is Node's: Golem and Cloudflare bundle it.
 */
import type { ActorDefinitionBase, ActorId } from "./actor.js"
import { engine, type NodeState } from "./engine.js"
import type { Address, HostSnapshot, Wire } from "./host.js"
import { SnapshotUndecodable } from "./host.js"
import { MODES, type AnyDef, type Slots } from "./node.js"

/** The active mode: its name (the case entered), its state as stored (`null` for a mode that is a call), and the mode
 *  active within it, for a `Mode.make` with modes of its own. */
export interface InspectedMode { readonly name: string; readonly state: unknown; readonly mode: InspectedMode | null }
/** One actor (the `--json` document and the route's 200 body). */
export interface Inspected {
  readonly actor: string
  readonly key: string
  readonly turn: number
  /** Whether the code now running can read its snapshot; `reason`, why not. */
  readonly readable: boolean
  readonly reason?: string
  /** The root's state as stored (`null` for an actor with none); unreadable, the stored tree, undivided. */
  readonly state: unknown
  readonly mode: InspectedMode | null
  /** The requests it made that have not ended (a sleep is a timer): its slot and key (a mode that is a call: the mode's
   *  name, and ""), the callee, the request's handle. */
  readonly calls: ReadonlyArray<{ readonly slot: string; readonly key: string; readonly target: string; readonly handle: string }>
  /** The invocations it serves: their handle, method and caller (an actor's id, `fn/<name>`, or `external`). */
  readonly serving: ReadonlyArray<{ readonly handle: string; readonly method: string; readonly caller: string }>
  /** Its scheduled wires: when (ISO 8601), the wire, and the method for a call triggered at a time, with its timer's id
   *  where it can be cancelled (`shem timers cancel`, ticket 71). */
  readonly timers: ReadonlyArray<{ readonly at: string; readonly wire: string; readonly method?: string; readonly timer?: string }>
  /** Sends it made that the provider stores and has not delivered. */
  readonly outbox: ReadonlyArray<{ readonly to: string; readonly wire: string }>
  /** What it has spent against its limit, for an implementation that declares how to read it (a loop harness, ticket
   *  513: `declaringSpend`); left out for every other, and for a snapshot the running code cannot read. */
  readonly spend?: InspectedSpend
}
/** A harness's spend (ticket 513): `unit` what is counted (`steps`, model steps), `limit` how many one prompt may
 *  take (its `maxSteps`), and each running prompt's handle (as `serving` lists it) and what it has taken so far. */
export interface InspectedSpend {
  readonly unit: "steps"
  readonly limit: number
  readonly prompts: ReadonlyArray<{ readonly handle: string; readonly steps: number }>
}
/** How an implementation's spend is read from its snapshot as stored: its node, and the invocations it serves. */
export type SpendReader = (node: NodeState, incoming: Readonly<Record<string, { readonly path: ReadonlyArray<string> }>>) => InspectedSpend
const spendReaders = new WeakMap<object, SpendReader>()
/** Declare how `inspect` reads an implementation's spend (the implementation, unchanged). */
export const declaringSpend = <I extends object>(impl: I, reader: SpendReader): I => { spendReaders.set(impl, reader); return impl }

/** An address as `inspect` prints it: an actor's id, `fn/<name>`, or `external` (an HTTP caller, a receipt). */
export const addressText = (a: Address): string =>
  a.kind === "actor" ? `${a.actor}/${a.key}` : a.kind === "function" ? `fn/${a.name}` : "external"

type Impl = AnyDef & { readonly definition: ActorDefinitionBase<any, any, any> }
/** A request a provider answers itself (a sleep: its timer is listed in `timers`). */
const isSleep = (r: { readonly name: string; readonly owner: string }) => r.owner === "" && r.name === "shem.sleep"
const kidsOf = (n: NodeState, slot: string): Array<[string, NodeState]> => {
  const kids = n.children !== null && typeof n.children === "object" && Object.hasOwn(n.children, slot) ? n.children[slot]! : {}
  return Object.entries(kids)
}
/** The active mode of a node of definition `d`: in its first slot of modes that holds one (the one started, or else the
 *  place a mode entered holds until its call opens). */
const modeOf = (d: AnyDef, n: NodeState): InspectedMode | null => {
  for (const [slot, sl] of Object.entries((d.children ?? {}) as Slots)) {
    if (sl.kind !== "modes") continue
    const kids = kidsOf(n, slot)
    const active = kids.find(([, c]) => c.started) ?? kids[0]
    if (active === undefined) continue
    const [name, child] = active
    const c = Object.hasOwn(sl.cases, name) ? sl.cases[name] : undefined
    return { name, state: c === undefined || c.role === "request" ? null : child.state ?? null, mode: c === undefined ? null : modeOf(c, child) }
  }
  return null
}

/**
 * The document of an actor of `impl` from its snapshot as stored, its timers (the wires scheduled to it) and the sends
 * the provider stores for it. Reads only.
 */
export const inspectedOf = (impl: Impl, id: ActorId<string>, snapshot: HostSnapshot,
  timers: ReadonlyArray<{ readonly at: number; readonly wire: Wire; readonly timer?: string }>, outbox: ReadonlyArray<{ readonly to: Address; readonly wire: Wire }>): Inspected => {
  // (whether the code now running reads it, as `ActorHost`'s restore decides: invocations of methods the definition no
  // longer has left out, strictly unless this code's Schemas wrote it)
  let reason: string | undefined
  try {
    const e = engine(impl, id)
    const methods = impl.definition.methods as Record<string, unknown>
    let raw = snapshot.node as NodeState
    const gone = new Set(Object.values(snapshot.incoming ?? {}).map((i) => i.path[0]!).filter((m) => !Object.hasOwn(methods, m)))
    if (gone.size > 0) {
      const children: Record<string, Readonly<Record<string, NodeState>>> = { ...raw.children }
      for (const m of gone) delete children[m]
      raw = { ...raw, children }
    }
    let reads: string | undefined
    try { reads = e.print(raw) } catch { reads = undefined }
    try { e.restore(raw, snapshot.schemas === undefined || snapshot.schemas !== reads) }
    catch (x) { reason = new SnapshotUndecodable(id, x instanceof Error ? x.message : String(x), snapshot.schemas, reads).message }
  } catch (x) { reason = x instanceof Error ? x.message : String(x) }
  const node = snapshot.node as NodeState
  const readable = reason === undefined
  return {
    actor: id.actor, key: id.key, turn: snapshot.turn, readable, ...(readable ? {} : { reason: reason! }),
    state: readable ? node.state ?? null : snapshot.node ?? null,
    mode: readable ? modeOf(impl, node) : null,
    calls: Object.entries(snapshot.outgoing ?? {}).filter(([, o]) => !isSleep(o.request))
      .map(([handle, o]) => {
        const slot = o.path[o.path.length - 2] ?? "", key = o.path[o.path.length - 1] ?? ""
        return { ...(slot === MODES ? { slot: key, key: "" } : { slot, key }), target: addressText(o.callee), handle }
      }),
    serving: Object.entries(snapshot.incoming ?? {}).map(([handle, i]) => ({ handle, method: i.path[0] ?? "", caller: addressText(i.caller) })),
    timers: [...timers].sort((a, b) => a.at - b.at).map((t) => ({ at: new Date(t.at).toISOString(), wire: t.wire.t, ...(t.wire.t === "invoke" ? { method: t.wire.method } : {}),
      ...(t.timer !== undefined && t.wire.t === "invoke" ? { timer: t.timer } : {}) })),
    outbox: outbox.map((o) => ({ to: addressText(o.to), wire: o.wire.t })),
    ...(readable && spendReaders.has(impl) ? { spend: spendReaders.get(impl)!(node, snapshot.incoming ?? {}) } : {})
  }
}
