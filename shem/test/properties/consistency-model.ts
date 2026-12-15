/**
 * The per-actor consistency model (pass 109, decision 293): the actors, the case generator and the judge of
 * `consistency.ts`, without dependencies (Shem's modules are passed in), so that the Cluster and Cloudflare suites
 * (`shem/test-properties/consistency`) run the very same actors and oracle on their providers.
 *
 * The actor under test, `cnsact`, keeps a log: each message it applies appends the message's id. Every message has its
 * own id, so the final log says which messages were applied, and how often. A one-turn `add` answers the log as its turn
 * left it (its own id last). The oracle, in any order (decision 293: no order between messages is promised):
 *
 * - nothing invented: every id in the log was sent;
 * - each message applied once (at least once after a restart, where the delivery is durable; at most once where a
 *   fault cut it: a refused turn of a message a caller waits on, a call the restart cut), and a turn that throws
 *   applies nothing; a refused turn of a message no caller waits on (a trigger, a timer, a triggered request) is
 *   retried, and the message is applied at least once (pass 111);
 * - nothing lost: every message no fault touched is in the log;
 * - a caller whose process ended: a message whose request never reached the server is never applied; one whose request
 *   reached it, its response lost with the process, is applied at most once;
 * - one serial order: every answer `add` gave (to Effect code, to another actor's handler, to the actor itself) is a
 *   prefix of the final log ending with its own id; the answers, sorted by length, are then one serialization of the
 *   turns (a lost update or two turns at once leaves an answer that is no prefix, or a log missing an entry).
 */
import { Effect } from "effect"

// (a response or outcome, an Effect Exit, read by its tag: the model is given no Effect module)
const succeeded = (e: any): boolean => e._tag === "Success"

/** How a message reaches the actor (decision 289's message-kind dimension). */
export const KINDS = ["call", "trigger", "triggerAt past", "triggerAt now", "triggerAt future", "submit", "handler request", "handler trigger", "timer", "element", "function answer"] as const
export type Kind = (typeof KINDS)[number]
/** How the messages are sent at once. */
export const CONCURRENCY = ["one sender, k in flight", "k senders", "the actor to itself", "mixed"] as const
export type Concurrency = (typeof CONCURRENCY)[number]
/** What the turn applying the row's messages is. */
export const TURNS = ["one turn", "multi-turn invocation", "a turn that throws", "a refused store write"] as const
export type Turn = (typeof TURNS)[number]

/** A message of a case: its id, how it is sent, and the method its turn runs (`add`, `slow` or `boom`). */
export interface Msg {
  readonly id: string
  readonly kind: Kind
  readonly method: "add" | "slow" | "boom"
  /** who sends it: Effect code (fiber `sender`), a relay actor (`sender`), or the actor itself */
  readonly via: "effect" | "relay" | "self"
  readonly sender: number
  /** a refused store write falls on the turn applying it */
  readonly refuse?: boolean
  /** where the caller's process ends (a provider that models it): what becomes of the request carrying this message */
  readonly fate?: Fate
}
/**
 * What becomes of a request when its caller's process ends (Http client ended): answered before the end; reached the
 * server, its response lost with the process; or cut on its way, never reaching the server. The judge allows exactly
 * once for the first (as for any message), at most once for the second, and none for the third.
 */
export const FATES = ["answered before the end", "reached, response lost", "never reached"] as const
export type Fate = (typeof FATES)[number]
export interface Case { readonly msgs: ReadonlyArray<Msg> }

/** The kinds Effect code sends directly (the rest are sent by handlers, or set off by a call that returns at once). */
export const EFFECT_KINDS: ReadonlyArray<Kind> = ["call", "trigger", "triggerAt past", "triggerAt now", "triggerAt future", "submit"]
/** Kinds whose append happens in a later turn of the actor's own (a timer, a stream's element, a function's answer):
 *  set off by an awaited call to `later`, `pull` or `viaFn`. */
export const INDIRECT: ReadonlyArray<Kind> = ["timer", "element", "function answer"]

/**
 * A case for one row: `n` messages, the first two of the row's kind (the rest representatives of any kind), sent as
 * the concurrency shape says, with the row's turn on the row's kind. `can` says which kinds the provider sends (a
 * kind it cannot send is sent as a call, and said so by the caller's coverage).
 */
export const caseOf = (r: () => number, row: { readonly kind: Kind; readonly concurrency: Concurrency; readonly turn: Turn }, can: (k: Kind) => boolean = () => true, n = 6): Case => {
  const pickOf = <X>(xs: ReadonlyArray<X>): X => xs[Math.floor(r() * xs.length)]!
  const msgs: Array<Msg> = []
  let refused = false
  for (let i = 0; i < n; i++) {
    const main = i < 2
    let kind: Kind = main ? row.kind : pickOf(KINDS)
    if (!can(kind)) kind = "call"
    const turn: Turn = main ? row.turn : pickOf(["one turn", "one turn", "multi-turn invocation"] as const)
    // (the method: a throwing turn is `boom`; a multi-turn one `slow` (an indirect kind's append is a later turn anyway)
    const method = turn === "a turn that throws" ? "boom" : turn === "multi-turn invocation" && !INDIRECT.includes(kind) ? "slow" : "add"
    const viaOf = (): Msg["via"] => {
      if (row.concurrency === "the actor to itself" && main) return "self"
      if (kind === "handler request" || kind === "handler trigger") return row.concurrency === "mixed" && r() < 0.3 ? "self" : "relay"
      return "effect"
    }
    const via = viaOf()
    // (one sender with every message in flight; k senders, one message each; mixed: two senders, and the actor itself)
    const sender = row.concurrency === "one sender, k in flight" ? 0 : row.concurrency === "k senders" ? i : row.concurrency === "mixed" ? i % 2 : 0
    // (one refusal per case, on the first message of the row: its turn's snapshot refused once)
    const refuse = main && turn === "a refused store write" && !refused
    if (refuse) refused = true
    msgs.push({ id: `m${i}`, kind: via === "self" ? (kind === "handler request" || kind === "call" || kind === "submit" ? "handler request" : "handler trigger") : kind, method, via, sender, ...(refuse ? { refuse } : {}) })
  }
  return { msgs }
}

/** What a run of a case observed. */
export interface Observed {
  /** the actor's final log, and the answers its own requests to itself had (each a log, as JSON) */
  readonly log: ReadonlyArray<string>
  readonly selfReplies: ReadonlyArray<string>
  /** what Effect code heard of each message it sent, by id: an answer (a log, for `add`), `ok`, `interrupted`, `failed`,
   *  `none` (fire and forget, sent), `unsent` (a send or a submission that never returned: a restart cut it) */
  readonly heard: Readonly<Record<string, { readonly t: "log"; readonly log: ReadonlyArray<string> } | { readonly t: "ok" | "interrupted" | "failed" | "none" | "unsent" }>>
  /** what the relay actors heard: the logs their requests answered, and how many requests ended otherwise */
  readonly relayReplies: ReadonlyArray<ReadonlyArray<string>>
  readonly relayFailed: number
  /** a fault restarted the provider (durable deliveries may be applied again); ids whose turn the store refused */
  readonly restarted: boolean
  readonly refused: ReadonlyArray<string>
  readonly troubles: ReadonlyArray<string>
  /** ids whose Effect-code send a fault interrupted (its caller gave up: applied once or not at all) */
  readonly interrupted?: ReadonlyArray<string>
  /** the caller's process ended while messages were in flight (`Driver.clientEnd`): the provider did not restart, so
   *  nothing is loosened as for a restart; only `unreached` and `responseLost` are excused */
  readonly clientEnded?: boolean
  /** ids carried by a request that never reached the server (the caller's process ended first): applied exactly zero
   *  times, as nothing on the server ever saw them */
  readonly unreached?: ReadonlyArray<string>
  /** ids carried by a request that reached the server, its response lost with the caller's process: applied at most
   *  once (the caller cannot know how far the server got) */
  readonly responseLost?: ReadonlyArray<string>
}

// (a trigger too, pass 111: decision 297's G1 names it; a provider whose triggers are not durable says so in `notDurable`)
const DURABLE: ReadonlyArray<Kind> = ["trigger", "triggerAt past", "triggerAt now", "triggerAt future", "submit", "handler request", "handler trigger", "timer", "element", "function answer"]
/** Kinds no caller waits on: a turn of theirs the store refuses is held and retried, not answered interrupted, so the
 *  refusal does not excuse their loss (pass 111: a refused trigger's retry was held only in memory, and a restart lost
 *  it). */
const HELD: ReadonlyArray<Kind> = ["trigger", "triggerAt past", "triggerAt now", "triggerAt future", "handler trigger", "timer", "element", "function answer"]

/** How a provider delivers: `atLeastOnce`, at least once for durable messages even without a fault; `notDurable`, the
 *  kinds a provider documents as not durable across a restart (none does now: `Http.provider`'s `trigger` and
 *  `triggerAt`, once excused here, are kept by the server, tickets 21 and 25, and are checked as every provider's). */
export interface Delivery { readonly atLeastOnce?: boolean; readonly notDurable?: ReadonlyArray<Kind> }
/** Why a run breaks per-actor consistency, or undefined (decision 293: in any order). */
export const judge = (c: Case, o: Observed, show: (v: unknown) => string = JSON.stringify, delivery: Delivery = {}): string | undefined => {
  const atLeastOnce = delivery.atLeastOnce ?? false
  const durable = (k: Kind) => DURABLE.includes(k) && !(delivery.notDurable ?? []).includes(k)
  const t = `${o.restarted ? "; restarted" : ""}${o.refused.length > 0 ? `; refused ${o.refused.join(",")}` : ""}${o.troubles.length > 0 ? `; troubles: ${o.troubles.slice(0, 3).join("; ")}` : ""}`
  const ids = new Set(c.msgs.map((m) => m.id))
  const invented = o.log.filter((x) => !ids.has(x))
  if (invented.length > 0) return `the log holds ${show(invented)}, never sent (log ${show(o.log)})${t}`
  const count = (id: string) => o.log.filter((x) => x === id).length
  let relayCuts = o.relayFailed
  for (const m of c.msgs) {
    const n = count(m.id)
    const heard = o.heard[m.id]
    // (a message whose request never reached the server: exactly zero times, whatever its kind)
    if ((o.unreached ?? []).includes(m.id)) { if (n !== 0) return `${m.id} (${m.kind}, ${m.method}) applied ${n} time(s), though its request never reached the server (log ${show(o.log)})${t}`; continue }
    if (m.method === "boom") { if (n !== 0) return `${m.id} (${m.kind}) ran a turn that throws, yet the log holds it ${n} time(s): ${show(o.log)}${t}`; continue }
    // (a request that reached the server, its response lost with the caller's process: at most once)
    const responseLost = (o.responseLost ?? []).includes(m.id)
    // (a refused turn excuses only a message a caller waits on, which hears interruption; one no caller waits on is
    // retried, and must be applied, unless it reached the provider in a way it does not keep)
    const cut = (o.refused.includes(m.id) && !(HELD.includes(m.kind) && durable(m.kind))) || (o.interrupted ?? []).includes(m.id) || responseLost
    const again = (o.restarted || atLeastOnce || o.refused.includes(m.id)) && DURABLE.includes(m.kind)
    // (a call or trigger in flight when the provider restarted: applied once or not at all, unless its caller heard it)
    // (and a durable one whose send never returned, cut by the restart before it was recorded: its client heard nothing)
    // (and a trigger or submission whose send failed at its caller, `unsent`, after its request reached the provider (one
    // that never did is `unreached`, above: zero times): at most once, because the caller cannot know how far the
    // provider got before the failure it heard (a 500 from a Worker whose object refused the write, an answer lost on
    // its way back, a fault's failed send). One whose send returned, `none`, was kept, and its loss fails, as on every
    // provider: through Http.provider a trigger returns only once the server has kept it, tickets 21 and 25)
    const maybe = cut || heard?.t === "unsent" || (o.restarted && !durable(m.kind) && heard?.t !== "log" && heard?.t !== "ok")
      || (o.restarted && m.via === "relay" && heard === undefined)
      || (o.restarted && m.via !== "relay" && (heard === undefined
        // (one set off by a call, `later`, `pull`, `viaFn` or `selfDo`, that the restart cut: maybe never set off)
        || ((INDIRECT.includes(m.kind) || m.via === "self") && heard.t !== "ok" && heard.t !== "log")))
    // (a request a relay made that ended otherwise than answered: one of them may be missing)
    const relayCut = m.via === "relay" && m.kind === "handler request" && n === 0 && relayCuts > 0
    if (n === 0 && !maybe && !relayCut) return `${m.id} (${m.kind}, ${m.method}, from ${m.via} ${m.sender}) was lost: never applied (heard ${show(heard)}; log ${show(o.log)})${t}`
    if (relayCut) relayCuts--
    if (n > 1 && !again) return `${m.id} (${m.kind}, ${m.method}) applied ${n} times${responseLost ? " (it reached the server, its response lost with its caller's process: at most once)" : ""} (log ${show(o.log)})${t}`
    // (after a restart a call in flight is interrupted at its caller, whether or not its actor applied it: once or not)
    if (heard?.t === "interrupted" && n > 0 && !again && !cut && !o.restarted && m.kind !== "trigger") return `${m.id} (${m.kind}) applied, yet its caller heard interruption (log ${show(o.log)})${t}`
  }
  // one serial order: each answer a prefix of the final log, ending with its own id
  const answers: Array<{ readonly from: string; readonly log: ReadonlyArray<string>; readonly id?: string }> = [
    ...Object.entries(o.heard).flatMap(([id, h]) => h.t === "log" ? [{ from: `Effect code's ${id}`, log: h.log, id }] : []),
    ...o.relayReplies.map((log) => ({ from: "a relay", log })),
    ...o.selfReplies.map((j) => ({ from: "the actor itself", log: JSON.parse(j) as ReadonlyArray<string> }))
  ]
  for (const a of answers) {
    if (a.id !== undefined && a.log[a.log.length - 1] !== a.id) return `${a.from}'s answer ${show(a.log)} does not end with its own id${t}`
    if (a.log.length === 0) return `${a.from}'s answer is an empty log${t}`
    const prefix = o.log.slice(0, a.log.length)
    if (prefix.length !== a.log.length || prefix.some((x, i) => x !== a.log[i])) return `${a.from}'s answer ${show(a.log)} is no prefix of the final log ${show(o.log)}: no serial order explains it${t}`
  }
  // (two answers of one length would be two turns seeing one state: the prefix check already says they are equal, so
  // one turn answered twice; with at most once, that is a message applied twice)
  return undefined
}

/** The actors, given Shem's modules: `cnsact` (the log), `cnssrc` (a stream of ids), `cnsrelay` (a handler sender), and
 *  `cnsecho` (a function answering its argument). */
export const makeConsistency = (Schema: any, Actor: any, Call: any, Method: any, Mode: any, Timer: any, Fn: any) => {
  const Id = Schema.Struct({ id: Schema.String })
  const Flagged = Schema.Struct({ id: Schema.String, boom: Schema.Boolean })
  const Echo = Fn.define("cnsecho", { argument: { id: Schema.String }, result: Schema.String })
  const Src = Actor.define("cnssrc", { make: { r: Schema.String }, methods: { feed: { argument: { ids: Schema.Array(Schema.String) }, emits: Schema.String, result: Schema.Number } } })
  const Cons = Actor.define("cnsact", {
    make: { r: Schema.String },
    methods: {
      add: { argument: Id, result: Schema.Array(Schema.String) },
      boom: { argument: Id, result: Schema.Array(Schema.String) },
      slow: { argument: Id, result: Schema.String },
      later: { argument: Flagged },
      viaFn: { argument: Flagged },
      pull: { argument: Flagged },
      selfDo: { argument: Schema.Struct({ id: Schema.String, kind: Schema.String, method: Schema.String }) },
      log: { result: Schema.Struct({ log: Schema.Array(Schema.String), replies: Schema.Array(Schema.String) }) }
    }
  })
  const Sends = Schema.Array(Schema.Struct({ kind: Schema.String, id: Schema.String, method: Schema.String }))
  const Relay = Actor.define("cnsrelay", {
    make: { r: Schema.String, n: Schema.Number },
    methods: { go: { argument: Schema.Struct({ sends: Sends }), result: Schema.String } }
  })
  const rOf = (self: any): string => JSON.parse(String(self.key).replace(/^arg:/, "")).r as string
  const consOf = (r: string) => Actor.idFor(Cons)({ r })
  const State = Schema.Struct({ log: Schema.Array(Schema.String), pending: Schema.Array(Schema.String), replies: Schema.Array(Schema.String) })
  const append = (st: any, id: string) => ({ ...st, log: [...st.log, id] })
  const slow = Method.implement(Cons.methods.slow)({
    calls: { z: Call.one(Timer.Sleep) },
    on: { start: ({ request }: any) => [request.z({ millis: 1 })], response: { z: ({ argument, succeed }: any) => [succeed(argument.id)] } }
  })
  const cons = Actor.implement(Cons)({
    state: State, calls: { z: Call.many(Timer.Sleep), f: Call.many(Echo), feed: Call.many(Src.methods.feed), me: Call.many(Cons.methods.add), meSlow: Call.many(Cons.methods.slow), meBoom: Call.many(Cons.methods.boom) },
    methods: {
      add: ({ state, argument, succeed }: any) => { const st = append(state, argument.id); return { state: st, do: [succeed(st.log)] } },
      boom: () => { throw new Error("planned: a turn that throws") },
      slow,
      later: ({ state, argument, request }: any) => { if (argument.boom) throw new Error("planned"); return { state: { ...state, pending: [...state.pending, argument.id] }, do: [request.z({ millis: 1 })] } },
      viaFn: ({ argument, request }: any) => { if (argument.boom) throw new Error("planned"); return [request.f({ id: argument.id })] },
      pull: ({ self, argument, request }: any) => { if (argument.boom) throw new Error("planned"); return [request.feed({ ids: [argument.id] }, Actor.idFor(Src)({ r: rOf(self) }))] },
      selfDo: ({ self, argument, request, trigger }: any) => {
        const me = consOf(rOf(self))
        const call = argument.method === "slow" ? "meSlow" : argument.method === "boom" ? "meBoom" : "me"
        if (argument.kind === "handler request") return [request[call]({ id: argument.id }, me)]
        return [trigger[call]({ id: argument.id }, me)]
      },
      log: ({ state, succeed }: any) => [succeed({ log: state.log, replies: state.replies })]
    },
    on: { start: () => ({ state: { log: [], pending: [], replies: [] } }),
      ended: { slow: ({ state, outcome }: any) => succeeded(outcome) ? { state: append(state, outcome.value as string) } : undefined },
      response: {
        z: ({ state }: any) => state.pending.length === 0 ? undefined : { state: { ...append(state, state.pending[0]), pending: state.pending.slice(1) } },
        f: ({ state, response }: any) => succeeded(response) ? { state: append(state, response.value as string) } : undefined,
        feed: () => undefined,
        me: ({ state, response }: any) => succeeded(response) ? { state: { ...state, replies: [...state.replies, JSON.stringify(response.value)] } } : undefined,
        meSlow: () => undefined,
        meBoom: () => undefined
      },
      emitted: { feed: ({ state, element }: any) => ({ state: append(state, String(element)) }) }
    }
  })
  const src = Actor.implement(Src)({
    methods: { feed: ({ argument, emit, succeed }: any) => [...argument.ids.map((x: string) => emit(x)), succeed(argument.ids.length)] }
  })
  /** A request of the relay ended: its answer kept (an `add`'s log), or counted as failed. */
  const ended = (ctx: any, reply: string | undefined) => {
    const st = { ...ctx.state, open: ctx.state.open - 1, replies: reply ? [...ctx.state.replies, reply] : ctx.state.replies, failed: ctx.state.failed + (reply === undefined ? 1 : 0) }
    return { state: st, do: st.open === 0 ? [ctx.succeed(JSON.stringify({ replies: st.replies, failed: st.failed }))] : [] }
  }
  const relayGo = Method.implement(Relay.methods.go)({
    state: Schema.Struct({ sends: Sends, open: Schema.Number, replies: Schema.Array(Schema.String), failed: Schema.Number }),
    calls: { add: Call.many(Cons.methods.add), slow: Call.many(Cons.methods.slow), boom: Call.many(Cons.methods.boom) },
    on: {
      start: ({ argument, self, request, trigger, succeed }: any) => {
        const state = { sends: argument.sends, open: 0, replies: [], failed: 0 }
        const to = consOf(rOf(self))
        const out: Array<unknown> = []
        let open = 0
        for (const s of state.sends) {
          if (s.kind === "handler request") { out.push(request[s.method]({ id: s.id }, to)); open++ }
          else out.push(trigger[s.method]({ id: s.id }, to))
        }
        const st = { ...state, open }
        return { state: st, do: open === 0 ? [...out, succeed(JSON.stringify({ replies: [], failed: 0 }))] : out }
      },
      response: {
        add: (ctx: any) => ended(ctx, succeeded(ctx.response) ? JSON.stringify(ctx.response.value) : undefined),
        // (a `slow` answers its id, not a log: no answer to check; a `boom` ends interrupted, as planned)
        slow: (ctx: any) => ended(ctx, succeeded(ctx.response) ? "" : undefined),
        boom: (ctx: any) => ended(ctx, "")
      }
    }
  })
  const relay = Actor.implement(Relay)({ methods: { go: relayGo } })
  return { Cons, cons, Src, src, Relay, relay, Echo, consOf }
}

/** The relay sends of a case, by sender: each relay's `go` sends, in one turn, every one of its messages. */
export const relaySends = (c: Case): Map<number, Array<{ kind: string; id: string; method: string }>> => {
  const by = new Map<number, Array<{ kind: string; id: string; method: string }>>()
  for (const m of c.msgs) if (m.via === "relay") by.set(m.sender, [...(by.get(m.sender) ?? []), { kind: m.kind, id: m.id, method: m.method }])
  return by
}
/** A relay's answer (`{ replies, failed }` as JSON) added to `into`. */
export const parseRelay = (j: unknown, into: { replies: Array<ReadonlyArray<string>>; failed: number }): void => {
  try {
    const x = JSON.parse(String(j)) as { replies: Array<string>; failed: number }
    for (const s of x.replies) into.replies.push(JSON.parse(s) as ReadonlyArray<string>)
    into.failed += x.failed
  } catch { into.failed += 1 }
}

/** What `drive` needs of a provider: Effect's modules, Shem's client API, the definitions, and the provider's context
 *  (`inCtx`; `restart` rebuilds the provider over its storage while messages are in flight, where asked). */
export interface Driver {
  readonly Effect: any
  readonly Exit: any
  readonly Fiber: any
  readonly Actor: any
  readonly Invocation?: any
  readonly Cons: any
  readonly Relay: any
  readonly inCtx: (e: any) => any
  readonly restart?: any
  /** ends the caller's process while messages are in flight (the server goes on; it may wait for its own moment): sets
   *  `clientEnded`, never `restarted`, so no restart's loosening applies; the requests it cut are `unreached` or
   *  `responseLost` (the driver's caller fills them), and its client makes no request after it */
  readonly clientEnd?: any
  /** how long before the restart (or the client's end), at most (ms) */
  readonly restartWithin?: number
  /** the case's random stream (from the property seed and the case), drawing when the restart (or the client's end)
   *  comes: a failing case replays as it ran; required with `restart` or `clientEnd` */
  readonly random?: () => number
  /** a fault schedule (the fault-pair suites): each act after `after` ms from the first send, in turn; `interrupt`
   *  interrupts the latest Effect-code send still running (its message then counts as cut); `restart` counts as one */
  readonly schedule?: ReadonlyArray<{ readonly after: number; readonly kind: string; readonly act?: any }>
  /** how long to wait for every message that must be applied (ms) */
  readonly settle?: number
  /** where the reads after the sends run (`inCtx` if none): a caller ended, they are another process's */
  readonly read?: (e: any) => any
  /** the ids that need not be applied (read once the sends are done): the reads wait only for the others */
  readonly excused?: () => ReadonlyArray<string>
}
/**
 * Send a case's messages through a provider's ordinary client API (every Effect-code sender a fiber of its own, each
 * relay's `go` awaited in a fiber), restart where asked, then wait until every message that must be applied is, and
 * read the actor's log. `refused` and `restarted` are the run's faults, filled by the caller's store.
 */
export const drive = (d: Driver, c: Case, r: string, faults: { readonly refused: Array<string>; restarted: boolean; readonly interrupted?: Array<string>; clientEnded?: boolean; readonly unreached?: Array<string> }): any => {
  const { Effect, Exit, Fiber, Actor, Invocation, Cons, Relay, inCtx } = d
  const random = (): number => { if (d.random === undefined) throw new Error("drive: a restart or a client's end comes at a moment drawn from the case's seeded stream: pass `random`"); return d.random() }
  return Effect.gen(function* (): Generator<any, Observed, any> {
    const heard: Record<string, any> = {}
    const troubles: Array<string> = []
    const relayOut = { replies: [] as Array<ReadonlyArray<string>>, failed: 0 }
    const outcome = (m: Msg, e: any) => Effect.map(Effect.exit(e), (x: any) => {
      heard[m.id] = Exit.isSuccess(x) ? (m.method === "add" && Array.isArray(x.value) ? { t: "log", log: x.value } : { t: "ok" }) : Exit.hasInterrupts(x) ? { t: "interrupted" } : { t: "failed" }
    })
    const sent = (m: Msg, e: any) => Effect.map(Effect.exit(e), (x: any) => { heard[m.id] = { t: Exit.isSuccess(x) ? "none" : "unsent" } })
    const sendOne = (m: Msg, client: any, attach: (receipt: unknown) => any): any => Effect.suspend(() => {
      if (m.via === "self") return outcome(m, client.selfDo({ id: m.id, kind: m.kind, method: m.method }))
      if (INDIRECT.includes(m.kind)) {
        const a = { id: m.id, boom: m.method === "boom" }
        return outcome(m, m.kind === "timer" ? client.later(a) : m.kind === "element" ? client.pull(a) : client.viaFn(a))
      }
      const f = client[m.method]
      const arg = { id: m.id }
      switch (m.kind) {
        // (fire and forget: `none` once the send returned, `unsent` if it never did, a restart cutting it)
        case "trigger": return sent(m, f.trigger(arg))
        case "triggerAt past": case "triggerAt now": case "triggerAt future":
          return sent(m, f.triggerAt(new Date(Date.now() + (m.kind === "triggerAt past" ? -5000 : m.kind === "triggerAt now" ? 0 : 60)), arg))
        case "submit": return Effect.flatMap(Effect.exit(f.submit(arg)), (x: any) => Exit.isSuccess(x) ? outcome(m, attach(x.value)) : Effect.sync(() => { heard[m.id] = { t: "unsent" } }))
        default: return outcome(m, f(arg))
      }
    })
    const fibers: Array<any> = []
    const running: Array<[string, any]> = []
    const senders = [...new Set(c.msgs.filter((m) => m.via !== "relay").map((m) => m.sender))]
    for (const s of senders) {
      const client = Actor.client(Cons)({ r })
      const attach = (receipt: unknown) => inCtx(Effect.flatMap(Invocation.attach(Cons)(receipt), (call: any) => call))
      for (const m of c.msgs.filter((x) => x.via !== "relay" && x.sender === s)) {
        const f = yield* Effect.forkDetach(Effect.timeout(inCtx(sendOne(m, client, attach)), "8 seconds"))
        fibers.push(f); running.push([m.id, f])
      }
    }
    for (const [n, sends] of relaySends(c)) {
      const rc = Actor.client(Relay)({ r, n })
      // (its messages count as sent once its `go` answered: a restart may cut the call before the relay had it)
      fibers.push(yield* Effect.forkDetach(Effect.tap(Effect.timeout(inCtx(rc.go({ sends })), "8 seconds"), (j: unknown) => Effect.sync(() => {
        parseRelay(j, relayOut)
        for (const x of sends) heard[x.id] = { t: "ok" }
      }))))
    }
    if (d.restart) {
      yield* Effect.sleep(Math.floor(random() * (d.restartWithin ?? 12)))
      yield* d.restart
      faults.restarted = true
    }
    if (d.clientEnd) {
      yield* Effect.sleep(Math.floor(random() * (d.restartWithin ?? 12)))
      yield* d.clientEnd
      faults.clientEnded = true
    }
    let elapsed = 0
    for (const step of d.schedule ?? []) {
      if (step.after > elapsed) { yield* Effect.sleep(step.after - elapsed); elapsed = step.after }
      if (step.kind === "interrupt") {
        // (the latest Effect-code send still running: its caller gives up; applied once or not at all)
        for (let i = running.length - 1; i >= 0; i--) {
          const [id, f] = running[i]!
          if (f.pollUnsafe?.() !== undefined) continue
          faults.interrupted?.push(id)
          yield* Fiber.interrupt(f)
          break
        }
      } else if (step.act) {
        yield* step.act
        if (step.kind === "restart" || step.kind === "eviction") faults.restarted = true
      }
    }
    for (const f of fibers) { const x = yield* Fiber.await(f); if (Exit.isFailure(x) && !faults.restarted) troubles.push(`a send ended ${String(x.cause).split("\n")[0]!.slice(0, 160)}`) }
    // (until every message that must be applied is, then a little longer: a message applied twice shows)
    const excused = d.excused?.() ?? []
    const must = c.msgs.filter((m) => m.method !== "boom" && !m.refuse && !excused.includes(m.id)).map((m) => m.id)
    const readLog = () => Effect.map(Effect.exit(Effect.timeout((d.read ?? inCtx)(Actor.client(Cons)({ r }).log()), "4 seconds")), (x: any) => Exit.isSuccess(x) ? x.value as { log: ReadonlyArray<string>; replies: ReadonlyArray<string> } : undefined)
    let seen = yield* readLog()
    for (let t = 0; t < (d.settle ?? 3000); t += 10) {
      if (seen && must.every((id) => seen!.log.includes(id))) break
      yield* Effect.sleep(10)
      seen = yield* readLog()
    }
    yield* Effect.sleep(90)
    seen = yield* readLog()
    if (!seen) troubles.push("the log could not be read")
    for (const id of faults.interrupted ?? []) heard[id] = { t: "interrupted" }
    return { log: seen?.log ?? [], selfReplies: seen?.replies ?? [], heard, relayReplies: relayOut.replies, relayFailed: relayOut.failed, restarted: faults.restarted, refused: faults.refused, troubles, ...(faults.interrupted && faults.interrupted.length > 0 ? { interrupted: faults.interrupted } : {}), ...(faults.clientEnded ? { clientEnded: true } : {}), ...(faults.unreached && faults.unreached.length > 0 ? { unreached: [...faults.unreached] } : {}) }
  })
}

/** A store service refusing, once each, the first snapshot of `cnsact` whose log holds one of `ids` (the turn applying
 *  that message); `refused` records the refusals that fell. */
export const refusing = <S extends { readonly save: (key: string, v: string) => Effect.Effect<void, unknown> }>(inner: S, ids: ReadonlyArray<string>, refused: Array<string>): S => ({
  ...inner,
  save: (key: string, v: string) => Effect.suspend(() => {
    if (key.startsWith("cnsact/") || key.startsWith("Shem/cnsact")) {
      const m = /"log":\[([^\]]*)\]/.exec(v)
      const log = m ? (JSON.parse(`[${m[1]}]`) as Array<string>) : []
      for (const id of ids) if (!refused.includes(id) && log.includes(id)) { refused.push(id); throw Object.assign(new Error(`the store is full (writing ${key})`), { code: "SQLITE_FULL" }) }
    }
    return inner.save(key, v)
  })
})
