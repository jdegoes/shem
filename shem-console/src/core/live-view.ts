/**
 * One actor followed live (C40, G-UI §4): its detail (what its header, band and open tab show) and the counts (what
 * the sidebar, the header and Checks show), each a Query read again whenever what it shows changes: a write through
 * the core (`LiveWrite`), the provider's stream, or a poll within C11's budget where there is no stream (`feed`).
 * The screens that show these (#200 to #277) mount the same Queries and subscriptions; the harness app opens this
 * Logic alone, so the core's live data is tested on both hosts before any of them exists.
 */
import { Schema, Stream } from "effect"
import { Component, Query, Subscription, UiSchema } from "effect/ui"
import { InspectActor } from "./actor-detail.ts"
import { RefreshStreams } from "./client.ts"
import { copy } from "./copy.ts"
import { Write } from "./dialogs.ts"
import { ActorCounts } from "./frame.ts"
import { actorKey, Budget, COUNTS, created, feed, invalidations, LiveWrite, Mode } from "./live.ts"

export const LiveViewMessage = UiSchema.TaggedEnum({
  /** How the view follows its data now (the feed's word). */
  Followed: { mode: Mode },
  /** What it shows was invalidated: the actor (its detail), or the counts. */
  Invalidated: { what: Schema.Literals(["actor", "counts"]) },
  RequestedRefresh: {},
  RequestedWrite: { write: Write },
  Wrote: {},
  WriteFailed: { message: Schema.String, maybe: Schema.Boolean }
})
export type LiveViewMessage = typeof LiveViewMessage.Type

export const LiveViewModel = Schema.Struct({
  /** Bumped each time the actor's detail must be read again: its Query's args change. */
  generation: Schema.Number,
  /** The same, for the counts. */
  countsGeneration: Schema.Number,
  /** The changes heard that the detail must show (writes landed, invalidations): `generation` keeps up with it. */
  heard: Schema.Number,
  mode: Schema.NullOr(Mode),
  /** Writes sent and not yet answered. */
  writing: Schema.Number,
  /** The last write's failure, `null` after a write lands. */
  failure: Schema.NullOr(Schema.String)
})
export type LiveViewModel = typeof LiveViewModel.Type

export const LiveViewProps = Schema.Struct({
  type: Schema.String,
  key: Schema.String,
  active: Schema.Boolean,
  rows: Schema.Number,
  width: Schema.Number,
  /** Whether the connection may be polled (live.ts): off where each inspect wakes the actor, as on Golem. */
  pollable: Schema.optional(Schema.Boolean),
  budget: Schema.optional(Budget)
})
export type LiveViewProps = typeof LiveViewProps.Type

export const init = (): LiveViewModel => ({ generation: 0, countsGeneration: 0, heard: 0, mode: null, writing: 0, failure: null })

/** The view's rules, host-free. A write that lands, or may have (its connection lost before the answer), is a
 *  change; a refused one is not. */
export const reduce = (model: LiveViewModel, message: LiveViewMessage): LiveViewModel => {
  const both = (m: LiveViewModel) => ({ ...m, heard: m.heard + 1, generation: m.generation + 1, countsGeneration: m.countsGeneration + 1 })
  switch (message._tag) {
    case "Followed": return { ...model, mode: message.mode }
    case "Invalidated":
      return message.what === "actor"
        ? { ...model, heard: model.heard + 1, generation: model.generation + 1 }
        : { ...model, countsGeneration: model.countsGeneration + 1 }
    case "RequestedRefresh": return both(model)
    case "RequestedWrite": return { ...model, writing: model.writing + 1 }
    case "Wrote": return { ...both(model), writing: Math.max(0, model.writing - 1), failure: null }
    case "WriteFailed": {
      const m = { ...model, writing: Math.max(0, model.writing - 1), failure: message.message }
      return message.maybe ? both(m) : m
    }
  }
}

export const LiveViewLogic = Component.define({
  name: "LiveView",
  props: LiveViewProps,
  model: LiveViewModel,
  message: LiveViewMessage,
  queries: {
    detail: { query: InspectActor, args: ({ props, model }) => ({ type: props.type, key: props.key, generation: model.generation }) },
    counts: { query: ActorCounts, args: ({ model }) => ({ generation: model.countsGeneration }) }
  }
}).logic({
  init: () => init(),
  update: ($, message) => {
    const next = reduce($.model, message)
    // (R reads again by hand, and asks a spent events stream again: ticket 575)
    return message._tag === "RequestedWrite" ? $.set(next).run(LiveWrite.make({ write: message.write }))
      : message._tag === "RequestedRefresh" ? $.set(next).run(RefreshStreams.make()) : next
  },
  subscriptions: ({ props }) => {
    const actor = { type: props.type, key: props.key }
    return [
      props.active && Subscription.make("feed", [props.type, props.key, String(props.pollable ?? true)], () =>
        feed([actor], { pollable: props.pollable, budget: props.budget }).pipe(
          Stream.filter((s) => s._tag === "Mode"),
          Stream.map((s) => LiveViewMessage.Followed({ mode: (s as Extract<typeof s, { _tag: "Mode" }>).mode })))),
      props.active && Subscription.make("actor", [actorKey(actor)], ([key]) =>
        invalidations([key]).pipe(Stream.map(() => LiveViewMessage.Invalidated({ what: "actor" })))),
      // (an actor created elsewhere invalidates the counts, which the subscription below hears)
      props.active && Subscription.make("created", created.pipe(Stream.drain)),
      props.active && Subscription.make("counts", invalidations([COUNTS]).pipe(Stream.map(() => LiveViewMessage.Invalidated({ what: "counts" }))))
    ]
  }
})

/** The words a view shows for how it follows its data (the live indicator, C40), and a failed write's line. */
export const liveScreen = (model: LiveViewModel) => ({
  indicator: model.mode === null ? null : Mode.match(model.mode, {
    Streaming: () => copy.liveData.streaming,
    Polling: ({ everyMs }) => copy.liveData.polling(Math.round(everyMs / 100) / 10),
    Manual: () => copy.liveData.manual,
    Refused: ({ readsPerMinute, budget }) => copy.liveData.refused(readsPerMinute, budget)
  }),
  note: model.mode?._tag === "Manual" ? copy.liveData.golem : null,
  failure: model.failure === null ? null : copy.failed(model.failure)
})
