/**
 * Server-side actor interception (decision 349): `Actor.intercept(D, { m: { before, after } })(implementation)` is an
 * implementation of D whose method m runs between two functions, installed with it, so every caller, a turn's
 * request included, goes through them.
 *
 * - `before` (`Actor.before(D, "m", name)`, a function from m's argument to m's argument, failing as m fails) runs
 *   first: its success is the argument m's turn runs with; its failure answers the call.
 * - `after` (`Actor.after(D, "m", name)`, a function from m's argument and outcome to m's answer) runs on the answer
 *   m gives, in that turn or a later one (a parked invocation's), and answers the call in its place.
 *
 * Both are ordinary functions, implemented with `Fn.implement` and hosted beside the actor on any provider; their
 * answers come back as any request's do, logged, so a restart replays them. While one runs, the call is parked
 * (decision 348); the implementation sees nothing of it: its state, children and `serving` are its own, and it hears
 * by `on.ended` only invocations it parked itself.
 *
 * Laws: the identity functions (`before` answering its argument, `after` answering the outcome) change nothing; an
 * implementation intercepted twice runs the outer `before` first and the outer `after` last.
 */
import { Schema } from "effect"
import type { ActorDefinitionBase } from "./actor.js"
import type { Definition, Signature } from "./function.js"
import { define } from "./function.js"
import { isImplementation } from "./implement.js"
import type { AnyDef, Out } from "./node.js"
import { many, ops, parkOut, schemaCodec } from "./node.js"

/** A method's interception: its functions, which take its argument, or (`sum`, `Actor.interceptAll`) its message. */
export interface Spec { readonly before?: Definition<Signature>; readonly after?: Definition<Signature>; readonly sum?: true }
type Schemas = { readonly argument: Schema.Top; readonly result: Schema.Top; readonly error: Schema.Top; readonly yields: Schema.Top; readonly receives: Schema.Top }
const never = (s: Schema.Top) => s.ast._tag === "Never"
const methodsOf = (d: ActorDefinitionBase<any, any, any>) => d.methods as unknown as Record<string, { readonly schemas: Schemas }>

/** A method's `before`: a function from its argument to its argument, failing as it fails. */
export const before = (d: ActorDefinitionBase<any, any, any>, method: string, name: string): unknown => {
  const m = check("Actor.before", d, method)
  return define(name, { argument: m.schemas.argument, result: m.schemas.argument, error: m.schemas.error } as never)
}
/** The argument of a method's `after`: the argument the method ran with, and its outcome. */
export const afterArgument = (m: { readonly schemas: Schemas }) => Schema.Struct({
  argument: m.schemas.argument,
  ok: Schema.Boolean,
  result: Schema.optionalKey(m.schemas.result),
  error: Schema.optionalKey(m.schemas.error)
})
/** A method's `after`: a function from its argument and outcome to its answer. */
export const after = (d: ActorDefinitionBase<any, any, any>, method: string, name: string): unknown => {
  const m = check("Actor.after", d, method)
  if (!never(m.schemas.yields) || !never(m.schemas.receives)) throw new Error(`Actor.after: ${d.name}.${method} streams; after sees one answer`)
  return define(name, { argument: afterArgument(m), result: m.schemas.result, error: m.schemas.error } as never)
}
const streams = (m: { readonly schemas: Schemas }) => !never(m.schemas.yields) || !never(m.schemas.receives)
const unionOf = (xs: ReadonlyArray<Schema.Top>): Schema.Top => { const ys = xs.filter((x) => !never(x)); return ys.length === 0 ? Schema.Never : ys.length === 1 ? ys[0]! : Schema.Union(ys as never) }
const messagesOf = (d: ActorDefinitionBase<any, any, any>, which: ReadonlyArray<string>) =>
  unionOf(which.map((m) => Schema.Struct({ _tag: Schema.Literal(m), argument: methodsOf(d)[m]!.schemas.argument })))
/** The methods `afterAll` answers: those answering one value. */
export const oneValueMethods = (d: ActorDefinitionBase<any, any, any>) => Object.keys(d.methods).filter((m) => !streams(methodsOf(d)[m]!))
/** Every message's `before` (the sum form): a function from a message to a message of the same method, failing as
 *  any method fails. */
export const beforeAll = (d: ActorDefinitionBase<any, any, any>, name: string): unknown => {
  if ((d as { kind?: string } | null)?.kind !== "actor") throw new Error("Actor.beforeAll: give an actor's definition")
  const all = Object.keys(d.methods)
  return define(name, { argument: messagesOf(d, all), result: messagesOf(d, all), error: unionOf(all.map((m) => methodsOf(d)[m]!.schemas.error)) } as never)
}
/** Every one-value message's `after` (the sum form): from a message and its outcome to the method's answer. */
export const afterAll = (d: ActorDefinitionBase<any, any, any>, name: string): unknown => {
  if ((d as { kind?: string } | null)?.kind !== "actor") throw new Error("Actor.afterAll: give an actor's definition")
  const ms = oneValueMethods(d)
  if (ms.length === 0) throw new Error(`Actor.afterAll: every method of ${d.name} streams; after sees one answer`)
  const results = unionOf(ms.map((m) => methodsOf(d)[m]!.schemas.result)), errors = unionOf(ms.map((m) => methodsOf(d)[m]!.schemas.error))
  return define(name, { argument: Schema.Struct({ message: messagesOf(d, ms), ok: Schema.Boolean, result: Schema.optionalKey(results), error: Schema.optionalKey(errors) }), result: results, error: errors } as never)
}
const check = (where: string, d: ActorDefinitionBase<any, any, any>, method: string) => {
  if ((d as { kind?: string } | null)?.kind !== "actor") throw new Error(`${where}: give an actor's definition`)
  if (typeof method !== "string" || !Object.hasOwn(d.methods, method)) throw new Error(`${where}: ${d.name} has no method ${String(method)}`)
  return methodsOf(d)[method]!
}

type Phase = { readonly p: "before" } | { readonly p: "method"; readonly argument: unknown } | { readonly p: "after" }
type Own = Readonly<Record<string, Readonly<Record<string, Phase>>>>
type Wrapped = { readonly inner: unknown; readonly own: Own }
type Exit = { readonly _tag: "Success"; readonly value: unknown } | { readonly _tag: "Failure"; readonly error: unknown } | { readonly _tag: "Interrupt" }
type Decision =
  | { readonly k: "inner"; readonly d: unknown }
  | { readonly k: "before"; readonly m: string; readonly key: string; readonly argument: unknown }
  // (`invoked`: m's turn runs in the turn that received the call, which may park it; else the call is parked already)
  | { readonly k: "run"; readonly m: string; readonly key: string; readonly argument: unknown; readonly invoked: boolean; readonly d?: unknown }
  | { readonly k: "answer"; readonly m: string; readonly key: string; readonly exit: Exit }
  | { readonly k: "cancel"; readonly m: string; readonly key: string }

/** Intercept an implementation's methods by their `before` and `after` functions: an implementation. */
export const interceptImplementation = (where: string, d: ActorDefinitionBase<any, any, any>, specs: Readonly<Record<string, Spec>>, impl: unknown): unknown => {
  if (!isImplementation(impl)) throw new Error(`${where}: give an actor's client, or an implementation Actor.implement made`)
  const inner = impl as AnyDef & { readonly definition: ActorDefinitionBase<any, any, any> } & Record<symbol, unknown>
  if (inner.definition !== d) throw new Error(`${where}: the implementation is ${inner.definition.name}'s, not ${d.name}'s`)
  const methods = methodsOf(d)
  // each interception its own slots: an implementation intercepted again keeps the inner one's
  const layer = 1 + Math.max(0, ...Object.keys(inner.children).map((k) => /^~(\d+):/.exec(k)).filter((x) => x !== null).map((x) => Number(x![1])))
  const slot = (kind: "before" | "after", m: string) => `~${layer}:${kind}:${m}`
  const children: Record<string, unknown> = { ...inner.children }
  const mine = new Set<string>()
  for (const [m, spec] of Object.entries(specs)) {
    if (!Object.hasOwn(inner.turns, m)) throw new Error(`${where}: ${d.name}.${m} is handled by an invocation child; server-side interception wraps a method's turn (intercept the invocation child's clients, or handle ${m} in one turn)`)
    for (const kind of ["before", "after"] as const) {
      const f = spec[kind]
      if (f === undefined) continue
      const s = slot(kind, m)
      if (Object.hasOwn(children, s)) throw new Error(`${where}: ${d.name} has a child named ${s}`)
      children[s] = many(f as never); mine.add(s)
    }
  }
  const intercepted = (m: string) => Object.hasOwn(specs, m)
  const argCodec = (m: string) => schemaCodec(methods[m]!.schemas.argument)
  const resultVoid = (m: string) => { const r = methods[m]!.schemas.result.ast; return r._tag === "Void" || r._tag === "Undefined" }

  // the state: the implementation's, and the phase of each call this interception holds, through each method's
  // argument Schema (as the log and snapshots encode it)
  const phaseSchema = (m: string) => Schema.Union([
    Schema.Struct({ p: Schema.Literal("before") }),
    Schema.Struct({ p: Schema.Literal("method"), argument: methods[m]!.schemas.argument }),
    Schema.Struct({ p: Schema.Literal("after") })
  ])
  const wrappedSchema = Schema.Struct({
    inner: inner.schemas.state,
    own: Schema.Struct(Object.fromEntries(Object.keys(specs).map((m) => [m, Schema.optionalKey(Schema.Record(Schema.String, phaseSchema(m)))])))
  })

  const phaseOf = (s: Wrapped, m: string, key: string): Phase | undefined => s.own[m]?.[key]
  const setPhase = (s: Wrapped, m: string, key: string, ph: Phase | undefined): Wrapped => {
    const ks = { ...(s.own[m] ?? {}) }
    if (ph === undefined) delete ks[key]; else ks[key] = ph
    const own = { ...s.own }
    if (Object.keys(ks).length === 0) delete own[m]; else own[m] = ks
    return { ...s, own }
  }
  /** What the implementation sees: its own state and children, and of `serving` only the calls it holds. */
  const innerCtx = (ctx: Record<string, unknown>): Record<string, unknown> => {
    const s = ctx["state"] as Wrapped
    const kids = { ...(ctx["children"] as Record<string, unknown>) }
    for (const k of mine) delete kids[k]
    const serving = { ...(ctx["serving"] as Record<string, Record<string, unknown>>) }
    for (const m of Object.keys(specs)) {
      const held = serving[m] ?? {}
      serving[m] = Object.fromEntries(Object.entries(held).filter(([k]) => { const ph = phaseOf(s, m, k); return ph === undefined || ph.p === "method" }))
    }
    // (a machine holding its argument holds it inside the wrapped state; one remembering it keeps it beside, unwrapped)
    return { ...ctx, state: s.inner, ...(inner.remembers === undefined ? { argument: s.inner } : {}), children: kids, serving }
  }
  const invoked = (m: string, key: string, argument: unknown) => ({ _tag: "Invoked", method: m, key, argument, caller: { id: key } })
  const innerDecide = (ctx: Record<string, unknown>, input: unknown) => inner.decide({ ...innerCtx(ctx), input } as never)
  const innerOutputs = (ctx: Record<string, unknown>, dd: unknown): ReadonlyArray<Out> => inner.outputs?.({ ...innerCtx(ctx), decision: dd, ...ops } as never) ?? []
  const handleOf = (o: Out): string | undefined => (o as { _tag: string; handle?: { id: string } })._tag === "End" ? (o as { handle?: { id: string } }).handle?.id : undefined
  const exitOf = (o: Out): Exit => (o as unknown as { exit: Exit }).exit
  /** The calls `outs` answer that this interception's `after` answers in their place: their keys and outcomes. */
  const captured = (s: Wrapped, outs: ReadonlyArray<Out>): Array<{ m: string; key: string; argument: unknown; exit: Exit; at: number }> => {
    const found: Array<{ m: string; key: string; argument: unknown; exit: Exit; at: number }> = []
    outs.forEach((o, at) => {
      const key = handleOf(o)
      if (key === undefined) return
      for (const m of Object.keys(specs)) {
        const ph = phaseOf(s, m, key)
        if (ph?.p === "method" && specs[m]!.after !== undefined && !found.some((f) => f.key === key)) found.push({ m, key, argument: ph.argument, exit: exitOf(o), at })
      }
    })
    return found
  }
  const afterCall = (m: string, key: string, argument: unknown, exit: Exit): Out =>
    ops.call(slot("after", m), { ...(specs[m]!.sum ? { message: { _tag: m, argument } } : { argument }), ...(exit._tag === "Success" ? { ok: true, result: exit.value } : exit._tag === "Failure" ? { ok: false, error: exit.error } : { ok: false }) }, { key } as never)
  const raw = ops as unknown as Record<"succeedFor" | "failFor" | "interrupt", (...a: Array<unknown>) => Out>
  const answer = (key: string, exit: Exit): Out => exit._tag === "Success" ? raw.succeedFor({ id: key }, exit.value) : exit._tag === "Failure" ? raw.failFor({ id: key }, exit.error) : raw.interrupt({ id: key })
  /** A run of m's turn: how its call ends here, when its turn gives no end (as the engine ends a one-turn method). */
  const runOutcome = (dd: Decision & { k: "run" }, outs: ReadonlyArray<Out>): { readonly parked: boolean; readonly exit?: Exit } => {
    const parked = outs.some((o) => (o as { _tag: string })._tag === "Park")
    const end = outs.find((o) => handleOf(o) === dd.key)
    if (end) return { parked, exit: exitOf(end) }
    if (parked) return { parked }
    return { parked, exit: resultVoid(dd.m) ? { _tag: "Success", value: undefined } : { _tag: "Interrupt" } }
  }

  const decide = (ctx: Record<string, unknown> & { input: { _tag: string } & Record<string, unknown> }): Decision | undefined => {
    const i = ctx.input
    const s = ctx["state"] as Wrapped
    if (i._tag === "Invoked" && intercepted(i["method"] as string)) {
      const m = i["method"] as string, key = i["key"] as string
      if (specs[m]!.before !== undefined) return { k: "before", m, key, argument: i["argument"] }
      return { k: "run", m, key, argument: i["argument"], invoked: true, d: innerDecide(ctx, i) }
    }
    if (i._tag === "Done" && mine.has(i["child"] as string)) {
      const [, kind, ...rest] = (i["child"] as string).split(":"), m = rest.join(":"), key = i["key"] as string
      // (its call ended meanwhile, its caller gone: nothing to answer)
      if (phaseOf(s, m, key) === undefined) return undefined
      const exit: Exit = i["ok"] === true ? { _tag: "Success", value: i["result"] } : i["interrupted"] === true ? { _tag: "Interrupt" } : { _tag: "Failure", error: i["error"] }
      if (kind === "before" && exit._tag === "Success") {
        // (the sum form's before answers a message: of the same method, whose argument m runs with; another method's
        // interrupts the call, as a before cannot redirect it)
        if (specs[m]!.sum) {
          const msg = exit.value as { _tag: string; argument: unknown }
          if (msg._tag !== m) return { k: "answer", m, key, exit: { _tag: "Interrupt" } }
          return { k: "run", m, key, argument: msg.argument, invoked: false, d: innerDecide(ctx, invoked(m, key, msg.argument)) }
        }
        return { k: "run", m, key, argument: exit.value, invoked: false, d: innerDecide(ctx, invoked(m, key, exit.value)) }
      }
      return { k: "answer", m, key, exit }
    }
    if (i._tag === "Ended" && intercepted(i["method"] as string)) {
      const m = i["method"] as string, key = i["key"] as string, ph = phaseOf(s, m, key)
      if (ph !== undefined && ph.p !== "method") return { k: "cancel", m, key }
    }
    const dd = innerDecide(ctx, i)
    return dd === undefined ? undefined : { k: "inner", d: dd }
  }

  const evolve = (st: Wrapped, dd: Decision, ctx: Record<string, unknown>): Wrapped => {
    const withInner = (x: unknown): Wrapped => {
      if (x === undefined) return st
      const v = inner.evolve ? inner.evolve(st.inner, x as never, innerCtx(ctx) as never) : st.inner
      return { ...st, inner: v }
    }
    // the calls this turn answers that `after` answers in their place go to after
    const capture = (s: Wrapped, x: unknown): Wrapped => {
      if (x === undefined) return s
      let out = s
      for (const c of captured(st, innerOutputs(ctx, x))) out = setPhase(out, c.m, c.key, { p: "after" })
      return out
    }
    switch (dd.k) {
      case "inner": {
        let s = capture(withInner(dd.d), dd.d)
        // an invocation it parked ended by its caller: no longer held
        const i = (ctx as { input?: Record<string, unknown> }).input
        if (i?.["_tag"] === "Ended") s = setPhase(s, i["method"] as string, i["key"] as string, undefined)
        return s
      }
      case "before": return setPhase(st, dd.m, dd.key, { p: "before" })
      case "run": {
        let s = withInner(dd.d)
        const outs = dd.d === undefined ? [] : innerOutputs(ctx, dd.d)
        const r = runOutcome(dd, outs)
        const hasAfter = specs[dd.m]!.after !== undefined
        s = setPhase(s, dd.m, dd.key, !hasAfter ? undefined : r.exit !== undefined && r.exit._tag !== "Interrupt" ? { p: "after" } : r.exit === undefined ? { p: "method", argument: dd.argument } : undefined)
        for (const c of captured(st, outs)) if (c.key !== dd.key) s = setPhase(s, c.m, c.key, { p: "after" })
        return s
      }
      case "answer": case "cancel": return setPhase(st, dd.m, dd.key, undefined)
    }
  }

  const outputs = (ctx: Record<string, unknown> & { decision: Decision }): ReadonlyArray<Out> => {
    const dd = ctx.decision
    const s = ctx["state"] as Wrapped
    const route = (outs: ReadonlyArray<Out>, except?: string): Array<Out> => {
      const cs = captured(s, outs).filter((c) => c.key !== except)
      return outs.flatMap((o, at) => { const c = cs.find((x) => x.at === at); return c ? [afterCall(c.m, c.key, c.argument, c.exit)] : [o] })
    }
    switch (dd.k) {
      case "inner": {
        return route(innerOutputs(ctx, dd.d))
      }
      case "before": return [ops.call(slot("before", dd.m), specs[dd.m]!.sum ? { _tag: dd.m, argument: dd.argument } : dd.argument, { key: dd.key } as never), parkOut()]
      case "run": {
        const outs = dd.d === undefined ? [] : innerOutputs(ctx, dd.d)
        const r = runOutcome(dd, outs)
        const hasAfter = specs[dd.m]!.after !== undefined
        // its own end: to after, or as it is; a park: kept in the turn that received the call (else parked already)
        const rest = route(outs.filter((o) => handleOf(o) !== dd.key && !((o as { _tag: string })._tag === "Park" && !dd.invoked)), dd.key)
        const end: Array<Out> = r.exit === undefined ? [] : hasAfter && r.exit._tag !== "Interrupt" ? [afterCall(dd.m, dd.key, dd.argument, r.exit)] : [answer(dd.key, r.exit)]
        // (an end handed to after in the turn that received the call: the call waits for it, parked)
        const park = dd.invoked && hasAfter && r.exit !== undefined && r.exit._tag !== "Interrupt" && !r.parked ? [parkOut()] : []
        return [...rest, ...end, ...park]
      }
      case "answer": return [answer(dd.key, dd.exit)]
      case "cancel": {
        const kids = ctx["children"] as Record<string, Record<string, { id: string }> | undefined>
        return (["before", "after"] as const).flatMap((kind) => { const h = kids[slot(kind, dd.m)]?.[dd.key]; return h ? [raw.interrupt(h)] : [] })
      }
    }
  }

  const exitCodec = (m: string) => ({
    encode: (e: Exit) => e._tag === "Success" ? { _tag: "Success", value: schemaCodec(methods[m]!.schemas.result).encode(e.value) } : e._tag === "Failure" ? { _tag: "Failure", error: schemaCodec(methods[m]!.schemas.error).encode(e.error) } : e,
    decode: (e: any): Exit => e._tag === "Success" ? { _tag: "Success", value: schemaCodec(methods[m]!.schemas.result).decode(e.value) } : e._tag === "Failure" ? { _tag: "Failure", error: schemaCodec(methods[m]!.schemas.error).decode(e.error) } : e
  })
  const decisions = {
    encode: (x: unknown) => {
      const dd = x as Decision
      switch (dd.k) {
        case "inner": return { k: dd.k, d: inner.decisions.encode(dd.d) }
        case "before": return { ...dd, argument: argCodec(dd.m).encode(dd.argument) }
        case "run": return { ...dd, argument: argCodec(dd.m).encode(dd.argument), ...(dd.d === undefined ? {} : { d: inner.decisions.encode(dd.d) }) }
        case "answer": return { ...dd, exit: exitCodec(dd.m).encode(dd.exit) }
        case "cancel": return dd
      }
    },
    decode: (x: unknown) => {
      const dd = x as Decision
      switch (dd.k) {
        case "inner": return { k: dd.k, d: inner.decisions.decode(dd.d) }
        case "before": return { ...dd, argument: argCodec(dd.m).decode(dd.argument) }
        case "run": return { ...dd, argument: argCodec(dd.m).decode(dd.argument), ...(dd.d === undefined ? {} : { d: inner.decisions.decode(dd.d) }) }
        case "answer": return { ...dd, exit: exitCodec(dd.m).decode(dd.exit) }
        case "cancel": return dd
      }
    }
  }

  const startWith = inner.startWith === undefined ? undefined
    // (a remembered argument reaches `startWith` as it is; a state, or an argument held as the state, is wrapped)
    : inner.startsFromArgument && inner.remembers !== undefined ? inner.startWith
    : Object.fromEntries(Object.entries(inner.startWith).map(([k, f]) => [k, (s: Wrapped) => (f as (v: unknown) => unknown)(s.inner)]))
  const out: Record<string | symbol, unknown> = {
    ...inner,
    children,
    schemas: { ...inner.schemas, state: wrappedSchema },
    decisions,
    init: (input: never) => ({ inner: inner.init ? inner.init(input) : null, own: {} }),
    ...(startWith ? { startWith } : {}),
    ...(inner.provides ? { provides: (ctx: Record<string, unknown>) => inner.provides!(innerCtx(ctx) as never) } : {}),
    decide, evolve, outputs
  }
  // the definition it implements, as `Actor.implement` marks it (not enumerable: a spread drops it)
  for (const k of Object.getOwnPropertySymbols(inner)) Object.defineProperty(out, k, { value: inner[k], enumerable: false })
  return out
}
