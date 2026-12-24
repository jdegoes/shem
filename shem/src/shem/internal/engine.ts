/**
 * The engine: turns an actor implementation (a tree of child actors) into
 * one pure decide / evolve / outputs over a tree-shaped state, plus Schema
 * codecs for its log. Semantics (research/shem-actor-function-model.md):
 *
 *   - Linked children start with their parent; a parent starts once they
 *     are open.
 *   - Removing a child actor removes its subtree deepest first; each started
 *     node gets one `Stopping` turn, which may send but not call; removal is
 *     forced, and every open invocation in the subtree is interrupted.
 *   - Every invocation ends exactly once, with an Exit: success (result),
 *     failure (error), or interruption. A child's end reaches its parent
 *     once: `Done` (or `Ended`) if unlinked; if linked, the parent ends too.
 *   - A request whose parent vanished is interrupted (the orphan rule).
 */
import { fromJson, fromJsonStrict, hash, schemaPrint, toJson } from "./json.js"
import { Schema } from "effect"
import { unavailableFields } from "./unavailable.js"
import type { ActorId } from "./actor.js"
import type { Exit } from "./function.js"
import { voidMember } from "./function.js"
import type { AnyDef, StopReason, Codec, In, Out, Slot, Slots } from "./node.js"
import { requestFor, ops, schemaCodec } from "./node.js"
import type { AnyMessage } from "./forms.js"
import { messageSchema } from "./forms.js"

export type Path = readonly string[] // [slot, key, slot, key, ...]; a `one` slot's key is ""
export interface NodeState {
  readonly handle?: { readonly id: string }
  /** an invocation node's idempotency key */
  readonly ikey?: string
  readonly state: unknown
  /** the argument it was created with, for a node that declares a state of its own (decision 373): a node without one
   *  holds its argument as its state */
  readonly argument?: unknown
  readonly started: boolean
  readonly children: Readonly<Record<string, Readonly<Record<string, NodeState>>>>
}

/** A node as it is created, from its argument: its first state is its `init`'s value as it is (undefined included),
 *  or null without one; a node that declares a state of its own remembers its argument beside it (decision 373). */
export const freshNode = (d: AnyDef, argument: unknown): NodeState => ({
  state: d.init ? d.init(argument as never) : null, started: false, children: {},
  // (a machine with a state and no argument remembers null: entered with nothing, it was refused as "Expected null")
  ...(d.remembers !== undefined ? { argument: argument === undefined && d.remembers === Schema.Null ? null : argument } : {})
})
/** What a node was created with: its remembered argument, or else (holding it) its state. */
export const argumentOf = (d: AnyDef, n: NodeState): unknown => (d.remembers !== undefined ? n.argument : n.state)

/** A request on the wire: a function (owner "") or an actor's method (owner, to). */
export interface Request {
  readonly name: string; readonly owner: string; readonly argument: unknown; readonly to?: ActorId<string>
  /** A triggered request's argument Schema, where the client knew it (a function's, an id's definition's method). */
  readonly argumentSchema?: Schema.Top
}

/** What a runtime delivers to an actor. An invocation of one of its methods
 *  arrives as a message (message form: `MessageOf<D>`) plus the handle the
 *  callee answers on; the engine's input is the message form of the actor. */
export type ActorIn<U extends AnyMessage = AnyMessage> =
  | { readonly _tag: "Invoked"; readonly message: U; readonly handle: { readonly id: string }; readonly idempotencyKey?: string }
  | { readonly _tag: "Opened"; readonly path: Path; readonly slot: string; readonly key: string; readonly handle: { readonly id: string }; readonly argument: unknown }
  | { readonly _tag: "Element"; readonly path: Path; readonly value: unknown }
  | { readonly _tag: "Closed"; readonly path: Path; readonly exit?: Exit } // the other end ended it (exit: how a requested invocation ended)
  // a request superseded before it opened (never sent): its maker hears it, interrupted, decision 385
  | { readonly _tag: "Dropped"; readonly path: Path; readonly slot: string; readonly key: string }
  /** Forced removal, running no handler (theirs crashed): every open
   *  invocation in the subtree is interrupted. */
  | { readonly _tag: "Remove"; readonly path: Path }
  /** A new actor begins (its linked children open, then its Start). */
  | { readonly _tag: "Began" }
/** What an actor asks of its runtime. */
export type ActorOut =
  // (`toCaller`: whether it travels to the caller (an invocation I serve) or to the callee (a request I made);
  // on a call to my own actor both ends hold one handle, so the side must be said)
  | { readonly _tag: "Send"; readonly to: { readonly id: string }; readonly value: unknown; readonly toCaller?: boolean }
  | { readonly _tag: "Request"; readonly path: Path; readonly slot: string; readonly key?: string; readonly request: Request; readonly trigger?: true }
  | { readonly _tag: "End"; readonly handle: { readonly id: string }; readonly exit: Exit; readonly toCaller?: boolean }
  | { readonly _tag: "Defect"; readonly message: string }
/** What an actor logs: tree operations, so replay rebuilds the tree. */
export type Op =
  | { readonly k: "put"; readonly path: Path; readonly node: NodeState }
  | { readonly k: "del"; readonly path: Path }
  | { readonly k: "start"; readonly path: Path }
  | { readonly k: "ev"; readonly path: Path; readonly d: unknown; readonly stop?: boolean }
  | { readonly k: "open"; readonly path: Path; readonly slot: string; readonly request: Request } // a linked child
  | { readonly k: "orphan"; readonly handle: { readonly id: string } }
  | { readonly k: "return"; readonly path: Path; readonly handle: { readonly id: string }; readonly exit: Exit; readonly method?: string }
  | { readonly k: "defect"; readonly message: string }

/** A child by slot and key: own entries only (keys are callers' data: "constructor", "__proto__"). */
export const childOf = (n: NodeState, slot: string, key: string): NodeState | undefined => {
  const kids = Object.hasOwn(n.children, slot) ? n.children[slot] : undefined
  return kids && Object.hasOwn(kids, key) ? kids[key] : undefined
}
export const get = (n: NodeState, path: Path): NodeState | undefined => {
  let cur: NodeState | undefined = n
  for (let i = 0; i < path.length && cur; i += 2) cur = childOf(cur, path[i]!, path[i + 1]!)
  return cur
}
export const nodePaths = (n: NodeState, path: Path = []): Path[] => [
  path,
  ...Object.entries(n.children).flatMap(([slot, kids]) => Object.entries(kids).flatMap(([key, c]) => nodePaths(c, [...path, slot, key])))
]
const postOrder = (n: NodeState, path: Path): Path[] => [...nodePaths(n, path)].reverse()
const updateAt = (n: NodeState, path: Path, f: (x: NodeState | undefined) => NodeState | undefined): NodeState => {
  if (path.length === 0) return f(n) ?? n
  const [slot, key, ...rest] = path as [string, string, ...string[]]
  const kids = Object.hasOwn(n.children, slot) ? n.children[slot]! : {}
  const child = childOf(n, slot, key)
  if (rest.length > 0 && child === undefined) return n
  const next = rest.length === 0 ? f(child) : updateAt(child!, rest, f)
  const nk: Record<string, NodeState> = { ...kids }
  if (next === undefined) delete nk[key]
  else Object.defineProperty(nk, key, { value: next, enumerable: true, writable: true, configurable: true })   // (a key "__proto__" is an entry, not the prototype)
  const children = { ...n.children }
  Object.defineProperty(children, slot, { value: nk, enumerable: true, writable: true, configurable: true })
  return { ...n, children }
}
const INTERRUPT: Exit = { _tag: "Interrupt" }
const outcomeOf = (exit: Exit) =>
  exit._tag === "Success" ? { ok: true, result: exit.value } : exit._tag === "Failure" ? { ok: false, error: exit.error }
    : exit._tag === "Unavailable" ? { ok: false, interrupted: true, unavailable: unavailableFields(exit) } : { ok: false, interrupted: true }

export interface Engine {
  readonly decide: (s: NodeState, i: ActorIn) => ReadonlyArray<Op> | undefined
  /** The codec of the actor's messages (`messageSchema` of its definition), for providers. */
  readonly messages: Codec
  readonly evolve: (ops: ReadonlyArray<Op>, s: NodeState) => NodeState
  readonly outputs: (s: NodeState, ops: ReadonlyArray<Op>) => ReadonlyArray<ActorOut>
  /** Encode and decode logged ops through each node's Schemas. */
  readonly encode: (op: Op) => unknown
  readonly decode: (x: unknown) => Op
  /** The whole state tree, encoded; and back. */
  readonly snapshot: (s: NodeState) => unknown
  /** `strict`: no key a node's Schema does not declare (a snapshot another revision of the code wrote, ticket 13). */
  readonly restore: (x: unknown, strict?: boolean) => NodeState
  /** A fingerprint of the Schemas the tree's nodes are written with (each node's state, and its remembered argument),
   *  as the code now running has them: kept with a snapshot, so a restore knows whether this code wrote it. */
  readonly print: (x: NodeState) => string
  /** The definition a request node at `path` targets (its Schemas, for the wire). */
  readonly targetAt: (path: Path) => import("./function.js").Definition<import("./function.js").Signature> | undefined
  readonly isModes: (path: Path, slot: string) => boolean
}

type Reason = { readonly kind: "exit"; readonly exit: Exit; readonly own: boolean } | { readonly kind: "ended" } | { readonly kind: "child"; readonly child: string }
type AnyCtx = { state: unknown; argument: unknown; caller: unknown; callee: unknown; children: Record<string, unknown>; serving: Record<string, unknown>; provided: Record<string, unknown>; request: unknown; self: ActorId<string> | undefined }

/**
 * Tests only, not API: told each input an engine decides on, with the actor it is of. (Every provider decides through
 * this engine, so the order its actors took their inputs in is the run's order; lifetimes' parity compares two
 * providers' traces where they took them in one order, test/properties/lifetimes.ts.)
 */
export const decided: { observer?: ((self: ActorId<string> | undefined, input: ActorIn) => void) | undefined } = {}
export const engine = (root: AnyDef, self?: ActorId<string>): Engine => {
  const defAt = (path: Path): AnyDef => {
    let d = root
    for (let i = 0; i < path.length; i += 2) {
      const sl = d.children[path[i]!] as Slot
      d = sl.kind === "modes" ? sl.cases[path[i + 1]!]! : sl.def
    }
    return d
  }
  /** A node's path as a defect says it, the same on every provider and every run: an invocation's key is its handle,
   *  which its caller's host made (each provider its own, fresh per call), so it shows as `<invocation>` (decision 391's
   *  parity of what is said; a request's or a mode's key is the implementation's, shown as it is). */
  const shownPath = (path: Path): string =>
    `/${path.map((s, i) => i % 2 === 1 && defAt(path.slice(0, i + 1)).role === "invocation" ? "<invocation>" : s).join("/")}`
  const slotOf = (path: Path): Slot => defAt(path.slice(0, -2)).children[path[path.length - 2]!] as Slot
  const views = (n: NodeState, d: AnyDef, served: boolean): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const [name, sl] of Object.entries(d.children as Slots)) {
      if (d.served.includes(name) !== served) continue
      const kids = Object.entries(n.children[name] ?? {}).filter(([, c]) => c.started)
      out[name] = sl.kind === "many" ? Object.fromEntries(kids.map(([k, c]) => [k, c.handle]))
        // (a mode's view carries its state, read-only: what a Schema mode holds, or a Mode.make's state or argument;
        // a mode that is a call has none to show)
        : sl.kind === "modes" ? (kids[0] ? { mode: kids[0][0], handle: kids[0][1].handle,
            ...(sl.cases[kids[0][0]]?.role === "request" ? {} : { state: kids[0][1].state }) } : undefined)
        : kids[0]?.[1].handle
    }
    return out
  }
  const ctxAt = (s: NodeState, path: Path): AnyCtx => {
    let n = s, d = root, provided: Record<string, unknown> = {}
    const mk = (): AnyCtx => ({
      state: n.state,
      argument: argumentOf(d, n),
      caller: d.role === "invocation" ? n.handle : undefined,
      callee: d.role === "request" ? n.handle : undefined,
      children: views(n, d, false), serving: views(n, d, true), provided,
      request: requestFor(d.children), self
    })
    for (let i = 0; i < path.length; i += 2) {
      provided = { ...provided, ...(d.provides?.(mk() as never) ?? {}) }
      n = n.children[path[i]!]![path[i + 1]!]!
      d = defAt(path.slice(0, i + 2))
    }
    return mk()
  }
  const decideAt = (path: Path, ctx: AnyCtx, input: unknown) => defAt(path).decide({ ...ctx, input } as never)
  const evolveAt = (path: Path, d: unknown, v: unknown, ctx: () => AnyCtx) => { const f = defAt(path).evolve; return f ? f(v, d, ctx() as never) : v }
  const outputsAt = (path: Path, ctx: AnyCtx, d: unknown): ReadonlyArray<Out> => defAt(path).outputs?.({ ...ctx, decision: d, ...ops } as never) ?? []
  const requestOf = (d: AnyDef, argument: unknown, to?: ActorId<string>) => ({ name: d.target!.name, owner: d.target!.owner, argument, ...(to ? { to } : {}) })
  const applyOp = (s: NodeState, op: Op): NodeState => {
    switch (op.k) {
      case "put": return updateAt(s, op.path, () => op.node)
      case "del": return updateAt(s, op.path, () => undefined)
      case "start": return updateAt(s, op.path, (n) => n && { ...n, started: true })
      case "ev": return updateAt(s, op.path, (n) => n && { ...n, state: evolveAt(op.path, op.d, n.state, () => ctxAt(s, op.path)) })
      default: return s
    }
  }

  const decide = (s: NodeState, input: ActorIn): ReadonlyArray<Op> | undefined => {
    decided.observer?.(self, input)
    let cur = s
    const log: Op[] = []
    // (the first end this turn gave each handle: what its caller hears, so what its parent hears, adversarial pass 77)
    const returned = new Map<string, Exit>()
    const apply = (op: Op) => {
      cur = applyOp(cur, op); log.push(op)
      if (op.k === "return" && !returned.has(op.handle.id)) returned.set(op.handle.id, op.exit)
    }
    const parentOf = (path: Path) => path.slice(0, -2)
    const slotName = (path: Path) => path[path.length - 2]!
    const keyOf = (path: Path) => path[path.length - 1]!
    const isLinked = (path: Path) => { const sl = slotOf(path); return sl.kind === "one" && sl.required }
    let turn: { method: string; handle: { id: string }; ended: boolean; parked: boolean } | undefined

    const react = (path: Path, m: In<any, any>): void => {
      const n = get(cur, path)
      if (!n || !n.started) return
      const ctx = ctxAt(cur, path)
      const d = decideAt(path, ctx, m)
      if (d === undefined) return
      const outs = outputsAt(path, ctx, d)
      apply({ k: "ev", path, d })
      for (const o of outs) structural(path, o)
    }
    // (`role`: only nodes of that role; on a call to my own actor a request and the invocation it opened hold one handle)
    const childByHandle = (path: Path, id: string, role?: "invocation" | "request"): Path | undefined => {
      for (const [slot, kids] of Object.entries(get(cur, path)?.children ?? {}))
        for (const [key, c] of Object.entries(kids)) if (c.handle?.id === id && (role === undefined || defAt([...path, slot, key]).role === role)) return [...path, slot, key]
      return undefined
    }
    /** The node holding a handle: among my children, or an ancestor's (what my ancestors serve or made is mine to end) */
    const holderOf = (path: Path, id: string, role?: "invocation" | "request"): Path | undefined => {
      for (let q = path; ; q = parentOf(q)) {
        const c = childByHandle(q, id, role)
        // (not the node itself: its own caller or callee is its own to end, as it ends, and its parent hears)
        if (c && !(c.length === path.length && c.every((x, n) => path[n] === x))) return c
        if (q.length === 0) return undefined
      }
    }
    /** Whether `outer` encloses `path` (an ancestor of it). */
    const within = (outer: Path, path: Path): boolean => outer.length < path.length && outer.every((x, n) => path[n] === x)
    const structural = (path: Path, o: Out): void => {
      switch (o._tag) {
        case "End": {
          if (!o.handle) return end(path, { kind: "exit", exit: o.exit, own: true })   // my own invocation
          // my own caller, named by its handle (`succeedFor(caller, …)`): mine, as above
          if (get(cur, path)?.handle?.id === o.handle.id && defAt(path).role === "invocation") return end(path, { kind: "exit", exit: o.exit, own: true })
          // (an invocation I serve: `succeedFor`/`failFor` end those only, not a request of mine holding the same handle)
          const c = holderOf(path, o.handle.id, "invocation")
          // an enclosing node's own handle (a node inside an invocation ending it): it ends as itself, and its parent hears
          if (c && within(c, path)) return end(c, { kind: "exit", exit: o.exit, own: true })
          if (c) { apply({ k: "return", path: c, handle: o.handle, exit: o.exit }); remove(c, { kind: "parent" }, true); return }
          if (turn && turn.handle.id === o.handle.id && !turn.ended) {       // the one-turn method's invocation
            turn.ended = true
            apply({ k: "return", path: [], handle: o.handle, exit: o.exit, method: turn.method })
          }
          return
        }
        case "Interrupt": {
          const c = holderOf(path, o.handle.id)
          if (c && within(c, path)) return end(c, { kind: "exit", exit: INTERRUPT, own: true })   // as above
          if (c) { remove(c, { kind: "parent" }, true); return }
          // an invocation interrupting its own caller: it ends, as interrupted
          if (get(cur, path)?.handle?.id === o.handle.id) return end(path, { kind: "exit", exit: INTERRUPT, own: true })
          // so does a one-turn method's
          if (turn && turn.handle.id === o.handle.id && !turn.ended) {
            turn.ended = true
            apply({ k: "return", path: [], handle: o.handle, exit: INTERRUPT, method: turn.method })
          }
          return
        }
        case "Enter": {
          for (const key of Object.keys(get(cur, path)?.children[o.child] ?? {})) remove([...path, o.child, key], { kind: "parent" }, true)
          // (the mode's stopping turn may have ended the invocation this node belongs to, removing this node: then
          // there is nothing to enter, and the mode's request, made by this turn, is purged with it)
          if (!get(cur, path)) return
          const p = [...path, o.child, o.mode]
          // a request mode is opened by the runtime (see outputs); meanwhile its place is held, so the
          // latest Enter is the mode: another Enter removes the placeholder, and its Opened is an orphan
          if (defAt(p).role === "request") return apply({ k: "put", path: p, node: freshNode(defAt(p), o.argument) })
          return create(p, freshNode(defAt(p), o.argument))
        }
        case "Park":
          // (a one-turn method's own invocation, in its turn: `park` is offered there only)
          if (turn && path.length === 0) {
            if (turn.ended || turn.parked) apply({ k: "defect", message: `method ${turn.method} ${turn.ended ? "parked an invocation it ended" : "parked its invocation twice"}` })
            else turn.parked = true
          } else apply({ k: "defect", message: `park outside a one-turn method's turn, at ${shownPath(path)}` })
          return
        case "Emit":
          if (path.length > 0 && defAt(path).role !== "invocation") react(parentOf(path), { _tag: "Yielded", child: slotName(path), key: keyOf(path), value: o.value } as never)
          return
        default: return
      }
    }
    const create = (path: Path, node: NodeState): void => {
      apply({ k: "put", path, node })
      begin(path, node)
    }
    /** A node's beginning: its linked children open (it starts once they have), or it starts. */
    const begin = (path: Path, node: NodeState): void => {
      const d = defAt(path)
      const linkedSlots = Object.entries(d.children as Slots).filter(([, sl]) => sl.kind === "one" && sl.required)
      for (const [name, sl] of linkedSlots) {
        // (the types ask a `startWith` entry of every linked child they see; one hidden from them (children typed with
        // fewer slots, a documented limit) has none: a defect naming it, not a TypeError, adversarial pass 121)
        const from = d.startWith !== undefined && Object.hasOwn(d.startWith, name) ? d.startWith[name] : undefined
        if (typeof from !== "function") throw new Error(`the linked child ${name} has no startWith entry (its children's type does not show it): give startWith.${name}, a function of the argument that says how it starts`)
        const start = from(d.startsFromArgument ? argumentOf(d, node) : node.state) as { to?: ActorId<string>; argument?: unknown } | unknown
        const child = (sl as Slot & { def: AnyDef }).def
        const req = child.target!.owner === "" ? requestOf(child, start) : requestOf(child, (start as { argument: unknown }).argument, (start as { to: ActorId<string> }).to)
        apply({ k: "open", path, slot: name, request: req })
      }
      if (linkedSlots.length === 0) start(path)
    }
    const start = (path: Path): void => {
      apply({ k: "start", path })
      react(path, { _tag: "Start" })
      if (path.length === 0 || !isLinked(path)) return
      const parent = parentOf(path), p = get(cur, parent)
      if (!p || p.started) return
      const ready = Object.entries(defAt(parent).children as Slots).every(([name, x]) =>
        !(x.kind === "one" && x.required) || get(cur, [...parent, name, ""])?.started)
      if (ready) start(parent)
    }
    /** The Schemas an invocation node's ends and elements travel through: its method's (as the host's `endOn` and
     *  `elementOn` encode them), and its own (as its logged `return` encodes them). */
    const wireSchemas = (path: Path): ReadonlyArray<{ readonly result: Schema.Top; readonly error: Schema.Top; readonly emits: Schema.Top }> => {
      const d = defAt(path)
      const own = { result: d.schemas.result, error: d.schemas.error, emits: d.schemas.emit }
      const method = path.length === 2 ? (root as { readonly definition?: { readonly methods: Record<string, { readonly schemas: { result: Schema.Top; error: Schema.Top; emits: Schema.Top } }> } }).definition?.methods[path[0]!] : undefined
      return method ? [own, method.schemas] : [own]
    }
    const exitCheck = (path: Path, exit: Exit): void => {
      for (const sc of wireSchemas(path)) {
        if (exit._tag === "Success") toJson(sc.result, exit.value)
        else if (exit._tag === "Failure") toJson(sc.error, exit.error)
      }
    }
    /** Throws if what a stopping turn at `p` sends does not encode (an end, an element to its caller or callee). */
    const wireCheck = (p: Path, o: Out): void => {
      const node = get(cur, p)
      const role = defAt(p).role
      if (o._tag === "End") {
        const own = !o.handle || (node?.handle?.id === o.handle.id && role === "invocation")
        if (own) { if (role === "invocation") exitCheck(p, o.exit); return }
        const c = holderOf(p, o.handle!.id, "invocation")
        if (c) exitCheck(c, o.exit)
        return
      }
      if (o._tag === "Emit") {
        if (role === "invocation") for (const sc of wireSchemas(p)) toJson(sc.emits, o.value)
        return
      }
      if (o._tag === "Send") {
        // the node holding the handle: a request (its callee receives) unless sent to a caller, else an invocation
        const holders = nodePaths(cur).filter((q) => get(cur, q)?.handle?.id === o.to.id)
        const req = o.toCaller === true ? undefined : holders.find((q) => defAt(q).role === "request")
        if (req) { const t = defAt(req).target; if (t) toJson(t.schemas.receives, o.value); return }
        const inv = o.toCaller === false ? undefined : holders.find((q) => defAt(q).role === "invocation")
        if (inv) for (const sc of wireSchemas(inv)) toJson(sc.emits, o.value)
      }
    }
    // (it returns the end the node's own stopping turn gave itself, which its parent hears in place of an interruption;
    // and invocations a stopping turn ended outside the removed subtree end, as outside a stopping turn, decision 259)
    const remove = (path: Path, reason: StopReason, stopSelf: boolean): Exit | undefined => {
      const n = get(cur, path)
      if (!n) return undefined
      let ownExit: Exit | undefined
      const later: Array<readonly [Path, Exit]> = []
      for (const p of postOrder(n, path)) {
        const self = p.length === path.length
        if ((self && !stopSelf) || !get(cur, p)!.started) continue
        const ctx = ctxAt(cur, p)
        // a stopping handler that throws (or whose decision does not encode) is a defect of that node alone: its turn
        // is skipped and the removal goes ahead, interrupting what it holds (decision 167); it no longer crashes the
        // turn that removes it (a root's one-turn method interrupting it was undone, and the node stayed, adversarial pass 77)
        let d: unknown, outs: ReadonlyArray<Out>
        try {
          d = decideAt(p, ctx, { _tag: "Stopping", reason: self ? reason : { kind: "parent" } })
          if (d === undefined) continue
          defAt(p).decisions.encode(d)
          outs = outputsAt(p, ctx, d)
          // (what it sends must encode too, through the Schemas the host encodes it with: an end or an element its
          // Schema refuses is that node's defect, not a crash of the turn removing it, adversarial pass 78)
          for (const o of outs) wireCheck(p, o)
          apply({ k: "ev", path: p, d, stop: true })
        } catch (e) {
          apply({ k: "defect", message: `a stopping handler crashed at ${shownPath(p)}: ${e instanceof Error ? e.message : String(e)}` })
          continue
        }
        // a stopping turn may end invocations (the model's lifetimes): its own, or one it serves, before its removal
        // interrupts what is left (that interruption then finds them ended, decision 258)
        for (const o of outs) {
          if (o._tag !== "End") continue
          const node = get(cur, p)
          const own = !o.handle || (node?.handle?.id === o.handle.id && defAt(p).role === "invocation")
          if (own) {
            if (node?.handle && defAt(p).role === "invocation") apply({ k: "return", path: p, handle: node.handle, exit: o.exit })
            if (self && ownExit === undefined) ownExit = o.exit
            continue
          }
          const c = holderOf(p, o.handle!.id, "invocation")
          const held = c ? get(cur, c)?.handle : undefined
          if (c && held) {
            apply({ k: "return", path: c, handle: held, exit: o.exit })
            if (!(c.length >= path.length && path.every((x, i) => c[i] === x))) later.push([c, o.exit])
          }
        }
      }
      apply({ k: "del", path })
      // (as `succeedFor` outside a stopping turn removes the invocation it ends: one enclosing the removed node ends as
      // itself, its parent hearing it; another, an ancestor's, is removed, as the parent that ends it hears nothing,
      // adversarial pass 77)
      for (const [c, exit] of later) if (get(cur, c)) {
        if (within(c, path)) end(c, { kind: "exit", exit, own: false })
        else remove(c, { kind: "parent" }, true)
      }
      return ownExit
    }
    /** A node ends: by its own exit, because the other end ended, or
     *  because a linked child ended. Its parent hears once. */
    const end = (path: Path, reason: Reason): void => {
      if (path.length === 0) return
      const n = get(cur, path)
      if (!n) return
      const wasStarted = n.started
      const exit: Exit = reason.kind === "exit" ? reason.exit : INTERRUPT
      if (reason.kind === "exit" && reason.own && n.handle && defAt(path).role === "invocation") apply({ k: "return", path, handle: n.handle, exit })
      const stopped = reason.kind === "exit" ? remove(path, { kind: "ended" }, false) : remove(path, reason.kind === "child" ? reason : { kind: "ended" }, true)
      // an invocation's parent hears the first end it gave its caller this turn, from its own turn or a descendant's
      // stopping turn (adversarial pass 77); else the end its own stopping turn gave it (decision 259), or the exit
      const answered = n.handle && defAt(path).role === "invocation" ? returned.get(n.handle.id) : undefined
      const heard = answered ?? stopped ?? exit
      const parent = parentOf(path)
      if (!get(cur, parent)) return
      if (isLinked(path)) return end(parent, { kind: "child", child: slotName(path) })
      // (a node that never started is not heard of, but an invocation that answered its caller before it started,
      // while its linked children opened, is: its caller heard an end, so does its parent, adversarial pass 77)
      if (!wasStarted && answered === undefined) return
      const served = defAt(parent).served.includes(slotName(path))
      const m = served ? { _tag: "Ended", method: slotName(path) } : { _tag: "Done", child: slotName(path) }
      react(parent, { ...m, key: keyOf(path), ...outcomeOf(heard) } as never)
    }

    switch (input._tag) {
      case "Invoked": {
        const method = input.message._tag, value = input.message.argument
        // (own turns only: a method named like an Object member, `toString`, handled by an invocation child, decision 264)
        const m = Object.hasOwn(root.turns, method) ? root.turns[method] : undefined
        if (m) {
          turn = { method, handle: input.handle, ended: false, parked: false }
          react([], { _tag: "Invoked", method, key: input.handle.id, argument: value, caller: input.handle } as never)
          if (turn.parked) {
            // (parked, then ended in the same turn: the end stands, and the park is a defect)
            if (turn.ended) apply({ k: "defect", message: `method ${method} ended an invocation it parked` })
            // it goes on as an invocation that handles nothing (its slot is the method's, decision 348)
            else { const p = [method, input.handle.id]; create(p, { handle: input.handle, ...(input.idempotencyKey ? { ikey: input.idempotencyKey } : {}), ...freshNode(defAt(p), value) }) }
          } else if (!turn.ended) {
            // (by the AST: an annotated `Schema.Void` is another object, and is void; so is a union of void beside
            // members with no values, or a suspension of void, as the types read it, decision 253)
            // (any result with a void member: `succeed()` takes no argument for it, decision 255)
            if (voidMember(m.schemas.result.ast as never)) apply({ k: "return", path: [], handle: input.handle, exit: { _tag: "Success", value: undefined }, method })
            else { apply({ k: "defect", message: `method ${method} did not end its invocation` }); apply({ k: "return", path: [], handle: input.handle, exit: INTERRUPT, method }) }
          }
          break
        }
        const p = [method, input.handle.id]
        create(p, { handle: input.handle, ...(input.idempotencyKey ? { ikey: input.idempotencyKey } : {}), ...freshNode(defAt(p), value) })
        break
      }
      case "Opened": {
        if (!get(cur, input.path)) { apply({ k: "orphan", handle: input.handle }); break }
        const p = [...input.path, input.slot, input.key]
        // a call again on a busy slot (a `one`'s single key) replaces the request there (interrupted)
        // a mode's request opens in the place its Enter held, if no later Enter took it (an orphan otherwise)
        const isModes = (defAt(input.path).children as Slots)[input.slot]?.kind === "modes"
        const held = get(cur, p)
        if (isModes && (!held || held.handle !== undefined)) { apply({ k: "orphan", handle: input.handle }); break }
        // (a replaced request is heard: its `response` runs, interrupted, before the new one opens, so every request a
        // machine makes gets one response and none waits for an answer that never comes, decision 385; a mode's
        // placeholder, which made no request, goes unheard)
        if (held) { if (isModes) remove(p, { kind: "parent" }, true); else end(p, { kind: "ended" }) }
        // (the replaced request's stopping turn may have ended the invocation the parent belongs to, removing the
        // parent: the request, sent already, is an orphan, interrupted, adversarial pass 77)
        if (!get(cur, input.path)) { apply({ k: "orphan", handle: input.handle }); break }
        create(p, { handle: input.handle, ...freshNode(defAt(p), input.argument) })
        break
      }
      case "Element": react(input.path, { _tag: "Received", value: input.value as never }); break
      case "Dropped": {
        if (!get(cur, input.path)) break
        const served = defAt(input.path).served.includes(input.slot)
        const m = served ? { _tag: "Ended", method: input.slot } : { _tag: "Done", child: input.slot }
        react(input.path, { ...m, key: input.key, ...outcomeOf(INTERRUPT) } as never)
        break
      }
      case "Closed": if (get(cur, input.path)) end(input.path, input.exit ? { kind: "exit", exit: input.exit, own: false } : { kind: "ended" }); break
      case "Remove": if (input.path.length > 0 && get(cur, input.path)) apply({ k: "del", path: input.path }); break
      // a new actor begins: its own linked children open, then its Start (once, never on restore)
      case "Began": if (!cur.started) begin([], cur); break
    }
    return log.length > 0 ? log : undefined
  }

  const evolve = (log: ReadonlyArray<Op>, s: NodeState): NodeState => log.reduce(applyOp, s)

  // Replays the ops on the pre-state, so each node's outputs see the view
  // its decide saw; removals interrupt every open invocation in the subtree.
  const outputs = (s: NodeState, log: ReadonlyArray<Op>): ReadonlyArray<ActorOut> => {
    let cur = s
    const res: ActorOut[] = []
    // (handles ended in this turn: a removal after does not interrupt them again)
    const returned = new Set<string>()
    for (const op of log) {
      switch (op.k) {
        case "ev": {
          const outs = outputsAt(op.path, ctxAt(cur, op.path), op.d)
          // of several modes of one slot entered in one turn, the last is the mode: an earlier request mode never opens
          const lastEnter = new Map<string, number>()
          outs.forEach((o, i) => { if (o._tag === "Enter") lastEnter.set(o.child, i) })
          for (const [i, o] of outs.entries()) {
            if (o._tag === "Send") res.push({ _tag: "Send", to: o.to, value: o.value, ...(o.toCaller !== undefined ? { toCaller: o.toCaller } : {}) })
            else if (o._tag === "Emit" && defAt(op.path).role === "invocation") { const h = get(cur, op.path)?.handle; if (h) res.push({ _tag: "Send", to: h, value: o.value, toCaller: true }) }
            // (only an invocation's stopping turn emits, to its caller: a request's or a mode's parent hears its end, not
            // its elements, decision 259; one that emits anyway, a Core node's `outputs`, is a defect, adversarial pass 77)
            else if (op.stop && o._tag !== "End") res.push({ _tag: "Defect", message: `${o._tag} while stopping at ${shownPath(op.path)}` })
            else if (op.stop) continue
            else if (o._tag === "Call") {
              const sl = defAt(op.path).children[o.child] as Slot & { def: AnyDef }
              res.push({ _tag: "Request", path: op.path, slot: o.child, ...(sl.kind === "one" ? { key: "" } : o.key !== undefined ? { key: o.key } : {}), request: requestOf(sl.def, o.argument, o.to) })
            } else if (o._tag === "Trigger") {
              res.push({ _tag: "Request", path: op.path, slot: "", trigger: true, request: o.request })
            } else if (o._tag === "Enter") {
              if (lastEnter.get(o.child) !== i) continue
              const c = defAt([...op.path, o.child, o.mode])
              if (c.role === "request") res.push({ _tag: "Request", path: op.path, slot: o.child, key: o.mode, request: requestOf(c, o.argument, o.to) })
            }
          }
          break
        }
        case "open": res.push({ _tag: "Request", path: op.path, slot: op.slot, key: "", request: op.request }); break
        case "orphan": res.push({ _tag: "End", handle: op.handle, exit: INTERRUPT, toCaller: false }); break
        case "return": returned.add(op.handle.id); res.push({ _tag: "End", handle: op.handle, exit: op.exit, toCaller: true }); break
        case "defect": res.push({ _tag: "Defect", message: op.message }); break
        case "del": {
          // a node removed in the turn that made its requests never makes them: they open nowhere (a mode replaced
          // in the same turn, an invocation that ended); a triggered one has gone already, its own
          for (let i = res.length - 1; i >= 0; i--) {
            const r = res[i]!
            if (r._tag === "Request" && !r.trigger && op.path.length <= r.path.length && op.path.every((x, n) => r.path[n] === x)) res.splice(i, 1)
          }
          const n = get(cur, op.path)
          if (n) for (const p of postOrder(n, op.path)) { const h = get(cur, p)!.handle; if (h && !(defAt(p).role === "invocation" && returned.has(h.id))) res.push({ _tag: "End", handle: h, exit: INTERRUPT, toCaller: defAt(p).role === "invocation" }) }
          break
        }
        default: break
      }
      cur = applyOp(cur, op)
    }
    return res
  }

  // Logged ops carry node states (at creation), decisions and exits; all go
  // through the Schemas of the node (or method) they belong to.
  const codec = (s: Schema.Top) => ({
    encode: (v: unknown) => toJson(s, v),
    decode: (v: unknown) => fromJson(s, v)
  })
  const strictCodec = (s: Schema.Top) => ({ encode: (v: unknown) => toJson(s, v), decode: (v: unknown) => fromJsonStrict(s, v) })
  const exitSchemas = (op: Op & { k: "return" }) => op.method ? root.turns[op.method]!.schemas : defAt(op.path).schemas
  const mapExit = (exit: Exit, f: (s: Schema.Top) => (v: unknown) => unknown, sc: { result: Schema.Top; error: Schema.Top }): Exit =>
    exit._tag === "Success" ? { _tag: "Success", value: f(sc.result)(exit.value) } : exit._tag === "Failure" ? { _tag: "Failure", error: f(sc.error)(exit.error) } : exit
  const encode = (op: Op): unknown => {
    switch (op.k) {
      case "put": return { ...op, node: argumentCoded(defAt(op.path), { ...op.node, state: codec(defAt(op.path).schemas.state).encode(op.node.state) }, "encode") }
      case "ev": return { ...op, d: defAt(op.path).decisions.encode(op.d) }
      case "return": return { ...op, exit: mapExit(op.exit, (s) => codec(s).encode, exitSchemas(op)) }
      default: return op
    }
  }
  const decode = (x: unknown): Op => {
    const op = x as Op
    switch (op.k) {
      case "put": return { ...op, node: argumentCoded(defAt(op.path), { ...op.node, state: codec(defAt(op.path).schemas.state).decode(op.node.state) }, "decode") }
      case "ev": return { ...op, d: defAt(op.path).decisions.decode(op.d) }
      case "return": return { ...op, exit: mapExit(op.exit, (s) => codec(s).decode, exitSchemas(op)) }
      default: return op
    }
  }

  /** The whole tree, every node's state encoded through its Schema: an O(1)
   *  restore point (Golem snapshots, durable stores). */
  const stateCodec = (path: Path, strict = false) => { const sc = defAt(path).schemas?.state; return sc ? (strict ? strictCodec : codec)(sc) : { encode: (x: unknown) => x, decode: (x: unknown) => x } }
  const argumentCoded = (d: AnyDef, n: NodeState, way: "encode" | "decode", strict = false): NodeState =>
    d.remembers !== undefined && "argument" in n ? { ...n, argument: (strict ? strictCodec : codec)(d.remembers)[way](n.argument) } : n
  const mapTree = (n: NodeState, path: Path, f: (path: Path) => (v: unknown) => unknown, way: "encode" | "decode", strict = false): NodeState => ({
    ...argumentCoded(defAt(path), n, way, strict),
    state: f(path)(n.state),
    children: Object.fromEntries(Object.entries(n.children).map(([slot, nodes]) =>
      [slot, Object.fromEntries(Object.entries(nodes).map(([key, c]) => [key, mapTree(c, [...path, slot, key], f, way, strict)]))]))
  })
  const snapshot = (n: NodeState): unknown => mapTree(n, [], (p) => stateCodec(p).encode, "encode")
  const restore = (x: unknown, strict = false): NodeState => mapTree(x as NodeState, [], (p) => stateCodec(p, strict).decode, "decode", strict)
  // (each kind of node the tree holds, by its place with instance keys left out (a mode's case kept), with its Schemas'
  // prints; sorted, so the order nodes were made in does not matter)
  const print = (x: NodeState): string => {
    const kinds = new Set<string>()
    const walk = (n: NodeState, path: Path, place: string): void => {
      const d = defAt(path)
      kinds.add(`${place}=${d.schemas?.state ? schemaPrint(d.schemas.state) : "-"}/${d.remembers !== undefined ? schemaPrint(d.remembers) : "-"}`)
      for (const [slot, nodes] of Object.entries(n.children)) {
        const sl = (d.children as Slots)[slot]
        for (const key of Object.keys(nodes)) walk(nodes[key]!, [...path, slot, key], `${place}/${slot}${sl?.kind === "modes" ? `:${key}` : ""}`)
      }
    }
    walk(x, [], "")
    return hash([...kinds].sort().join("\n"))
  }

  const definition = (root as { readonly definition?: Parameters<typeof messageSchema>[0] }).definition
  const messages: Codec = definition ? schemaCodec(messageSchema(definition)) : { encode: (x) => x, decode: (x) => x }
  const targetAt = (path: Path) => { try { return defAt(path).target } catch { return undefined } }
  /** Whether a node's slot holds modes (a request mode's place is held by a placeholder until it opens). */
  const isModes = (path: Path, slot: string): boolean => { try { return (defAt(path).children as Slots)[slot]?.kind === "modes" } catch { return false } }
  return { decide, messages, evolve, outputs, encode, decode, snapshot, restore, print, targetAt, isModes }
}
