/**
 * Live data (C40, C11, G-UI §4): every view that shows an actor follows it, and every write through the core reaches
 * each view showing what it wrote, at once.
 *
 * - **Keys.** A view names what it shows as `effect/reactivity` keys: one actor (`actor:<type>/<key>`), a type's
 *   list (`type:<type>`), or the counts (`counts`: the sidebar's, the header's and Checks'). A write invalidates
 *   the keys of what it wrote (`liveWrite`), and each view subscribed to one of them reads again (`invalidations`).
 *   The keys are the array form: the record form would also fire every view of the same key name.
 * - **Where it comes from.** The provider's events stream where it has one (memory, SQLite): an `end` or `init` wire
 *   invalidates its actor. Where it has none, polling `inspect` of the actors watched, within C11's budget, and
 *   never on Golem, where each `inspect` wakes the agent and applies its queued update (decision 514). A poll past
 *   its budget is refused before its first read (`pollPlan`).
 *
 * Host-free: both hosts provide `Reactivity` with their client Layer (`ShemClient.httpTracked`), and the TUI host
 * plugs its client into these Logic as the web's does.
 */
import { Effect, Schedule, Schema, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import { Command, UiSchema } from "effect/ui"
import { followed, following, ShemClient } from "./client.ts"
import { runWrite, targetOf, Write } from "./dialogs.ts"
import type { ActorId, ShemError } from "./domain.ts"

// ---------------------------------------------------------------- what a view shows, as keys

export const actorKey = (a: ActorId) => `actor:${a.type}/${a.key}`
export const typeKey = (type: string) => `type:${type}`
export const COUNTS = "counts"

/** The keys a change to `target` invalidates: the actor (when it names one), its type's list, and the counts. */
export const keysOf = (target: { readonly type: string; readonly key?: string | undefined }): ReadonlyArray<string> =>
  [...(target.key === undefined ? [] : [actorKey({ type: target.type, key: target.key })]), typeKey(target.type), COUNTS]

/** The views G-UI §4 says a write re-renders, and what each shows: the actor's header, its band and its open tab
 *  show the actor; the sidebar's, the header's and Checks' counts show the counts. */
export const SURFACES = ["header", "band", "tab", "sidebar", "checks"] as const
export type Surface = typeof SURFACES[number]
export const surfaceKeys = (surface: Surface, actor: ActorId): ReadonlyArray<string> =>
  surface === "sidebar" || surface === "checks" ? [COUNTS] : [actorKey(actor)]

/** A write through the client, then the keys of what it wrote invalidated: on its answer, and when the connection
 *  was lost before one (the write may have been made). A refusal changed nothing, and invalidates nothing. */
export const liveWrite = (write: Write): Effect.Effect<unknown, ShemError, ShemClient | Reactivity.Reactivity> => {
  const t = targetOf(write)
  const keys = keysOf({ type: t.type, key: t.key })
  return runWrite(write).pipe(
    Effect.tap(() => Reactivity.invalidate(keys)),
    Effect.tapError((e) => e.kind === "unreachable" ? Reactivity.invalidate(keys) : Effect.void)
  )
}

/** One element each time any of `keys` is invalidated (not at the start). */
export const invalidations = (keys: ReadonlyArray<string>): Stream.Stream<void, never, Reactivity.Reactivity> =>
  Reactivity.stream(Effect.void, keys).pipe(Stream.drop(1))

// ---------------------------------------------------------------- how a view follows its data

/** The provider a connection names (decision 1013, until Shem reports it: ticket 253). Only cost.ts's table reads
 *  it, as what each provider does (decision 984); no screen branches on it (decision 981). */
export const Provider = Schema.Literals(["memory", "sqlite", "effect-cluster", "cloudflare", "golem", "unknown"])
export type Provider = typeof Provider.Type

/** C11's budget for a poll: the reads a minute it may make, the interval it polls at, and the longest it stretches
 *  to before it is refused. */
export const Budget = Schema.Struct({ readsPerMinute: Schema.Number, everyMs: Schema.Number, longestMs: Schema.Number })
export type Budget = typeof Budget.Type
export const BUDGET: Budget = { readsPerMinute: 60, everyMs: 5_000, longestMs: 60_000 }

export type Plan =
  | { readonly _tag: "Poll"; readonly everyMs: number; readonly readsPerMinute: number }
  | { readonly _tag: "Refused"; readonly readsPerMinute: number; readonly budget: number }

/** How `watched` actors are polled within `budget`: at its interval, stretched until the reads a minute fit, or
 *  refused (before any read) when even the longest interval would pass the budget. */
export const pollPlan = (watched: number, budget: Budget = BUDGET): Plan => {
  const per = (every: number) => (watched * 60_000) / every
  if (per(budget.everyMs) <= budget.readsPerMinute) return { _tag: "Poll", everyMs: budget.everyMs, readsPerMinute: per(budget.everyMs) }
  const every = Math.ceil((watched * 60_000) / budget.readsPerMinute)
  return every <= budget.longestMs
    ? { _tag: "Poll", everyMs: every, readsPerMinute: per(every) }
    : { _tag: "Refused", readsPerMinute: Math.ceil(per(budget.longestMs)), budget: budget.readsPerMinute }
}

/** How a view follows: the stream, a poll (its interval), by hand (Golem), or refused (past the budget). */
export const Mode = UiSchema.TaggedEnum({
  Streaming: {},
  Polling: { everyMs: Schema.Number },
  Manual: {},
  Refused: { readsPerMinute: Schema.Number, budget: Schema.Number }
})
export type Mode = typeof Mode.Type

/** What a feed tells the view following it: how it follows, and each change it heard (its keys already
 *  invalidated). */
export type FeedSignal = { readonly _tag: "Mode"; readonly mode: Mode } | { readonly _tag: "Changed"; readonly actor: ActorId }

/** A change heard: a turn ended (`end`) invalidates the actor; a new actor (`init`) its type's list and the counts. */
const changed = (actor: ActorId, wire: "end" | "init"): Effect.Effect<FeedSignal, never, Reactivity.Reactivity> =>
  Reactivity.invalidate(wire === "init" ? [actorKey(actor), typeKey(actor.type), COUNTS] : [actorKey(actor)]).pipe(Effect.as({ _tag: "Changed", actor } as const))

/** `watched` polled with `inspect` as `plan` says: a change of turn (from the first read on) is a change. */
const polled = (watched: ReadonlyArray<ActorId>, plan: Extract<Plan, { _tag: "Poll" }>) =>
  Stream.unwrap(Effect.gen(function*() {
    const client = yield* ShemClient
    const seen = new Map<string, number>()
    return Stream.fromSchedule(Schedule.spaced(plan.everyMs)).pipe(
      Stream.flatMap(() => Stream.fromIterable(watched)),
      Stream.mapEffect((a) => client.inspect(a.type, a.key).pipe(
        Effect.map((d) => {
          const id = actorKey(a), before = seen.get(id)
          seen.set(id, d.turn)
          return before !== undefined && before !== d.turn
        }),
        // (a read that fails is no change: the next one reads again)
        Effect.catch(() => Effect.succeed(false)),
        Effect.map((moved) => ({ a, moved })))),
      Stream.filter(({ moved }) => moved),
      Stream.mapEffect(({ a }) => changed(a, "end"))
    )
  }))

export interface FeedOptions {
  /** Whether the connection may be polled (default yes): no where each `inspect` wakes the actor, as on Golem. A
   *  capability, never the provider's name (ticket 197, test/unit/no-provider-names.test.ts). */
  readonly pollable?: boolean | undefined
  readonly budget?: Budget | undefined
}

/**
 * How `watched` is followed: the events stream (scoped to the actor when one is watched), and where the provider
 * has none (the stream answers 501, or 404 on an older Shem), a poll of `inspect` within the budget, or by hand on
 * Golem. Each change it hears invalidates its actor's keys; each mode it falls to is said first.
 */
export const feed = (watched: ReadonlyArray<ActorId>, options: FeedOptions = {}): Stream.Stream<FeedSignal, never, ShemClient | Reactivity.Reactivity> => {
  const budget = options.budget ?? BUDGET
  const fallback = (): Stream.Stream<FeedSignal, never, ShemClient | Reactivity.Reactivity> => {
    if (options.pollable === false) return Stream.make({ _tag: "Mode", mode: Mode.Manual() })
    const plan = pollPlan(watched.length, budget)
    if (plan._tag === "Refused") return Stream.make({ _tag: "Mode", mode: Mode.Refused({ readsPerMinute: plan.readsPerMinute, budget: plan.budget }) })
    return Stream.concat(Stream.make({ _tag: "Mode", mode: Mode.Polling({ everyMs: plan.everyMs }) } as FeedSignal), polled(watched, plan))
  }
  const one = watched.length === 1 ? watched[0] : undefined
  const events = following(one === undefined ? {} : { actor: one.type, key: one.key }, (events) => events.pipe(
    Stream.filter((e) => (e.wire === "end" || e.wire === "init") && (one === undefined || (e.actor === one.type && e.key === one.key))),
    Stream.mapEffect((e) => changed({ type: e.actor, key: e.key }, e.wire === "init" ? "init" : "end"))
  )).pipe(
    // (a lost stream is parked, not ended: the view stays streaming, and a refresh asks it again; ticket 575)
    Stream.flatMap(followed({ Heard: (signal) => Stream.succeed(signal), Lost: () => Stream.empty }))
  )
  return Stream.concat(Stream.make({ _tag: "Mode", mode: Mode.Streaming() } as FeedSignal), events).pipe(
    Stream.catch((e: ShemError) => e.kind === "unsupported" || e.kind === "not-found" ? fallback() : Stream.empty)
  )
}

/** The actors created anywhere (the stream's `init` wires, from the CLI, another console, or an actor): each
 *  invalidates its type's list and the counts, and is said once. Nothing where the provider has no stream: a poll
 *  watches the actors shown, and a new one shows on the next read. */
export const created: Stream.Stream<ActorId, never, ShemClient | Reactivity.Reactivity> =
  following({}, (events) => events.pipe(
    Stream.filter((e) => e.wire === "init"),
    Stream.mapEffect((e) => Reactivity.invalidate([typeKey(e.actor), COUNTS]).pipe(Effect.as({ type: e.actor, key: e.key })))
  )).pipe(
    Stream.flatMap(followed({ Heard: (id) => Stream.succeed(id), Lost: () => Stream.empty })),
    Stream.catch(() => Stream.empty)
  )

// ---------------------------------------------------------------- the write Command

export const LiveWriteMessage = UiSchema.TaggedEnum({
  Wrote: {},
  /** `maybe`: the connection was lost before Shem answered, so the write may have been made. */
  WriteFailed: { message: Schema.String, maybe: Schema.Boolean }
})
export type LiveWriteMessage = typeof LiveWriteMessage.Type

/** A write the core sends (`liveWrite`), as a Command: its views read again as it lands. */
export class LiveWrite extends Command.Service<LiveWrite>()("shem-console/LiveWrite", {
  args: { write: Write },
  success: LiveWriteMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    const reactivity = yield* Reactivity.Reactivity
    return ({ write }) => liveWrite(write).pipe(
      Effect.as(LiveWriteMessage.Wrote()),
      Effect.catch((e: ShemError) => Effect.succeed(LiveWriteMessage.WriteFailed({ message: e.message, maybe: e.kind === "unreachable" }))),
      Effect.provideService(ShemClient, client),
      Effect.provideService(Reactivity.Reactivity, reactivity)
    )
  }))
}
