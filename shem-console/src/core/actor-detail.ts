/**
 * The actor detail (guide §4, C12): one actor's header (type, key, turn, mode, whether its snapshot is readable)
 * and its tabs. This slice has two: **State**, the state as its Schema encodes it, raw (§4.1's raw view), and
 * **Events**, the live tail of this actor alone. The state comes from `GET /<actor>/<key>` (the `InspectActor`
 * Query); each turn the actor ends (an `end` wire on its own events stream) reads it again, so the State tab follows
 * the actor live.
 */
import { Duration, Effect, Schema, Stream } from "effect"
import { Component, Query, Subscription, UiSchema } from "effect/ui"
import { ShemClient } from "./client.ts"
import { ActorDetail, ShemError } from "./domain.ts"
import { actorKey, invalidations } from "./live.ts"

export class InspectActor extends Query.Service<InspectActor>()("shem-console/InspectActor", {
  args: { type: Schema.String, key: Schema.String, generation: Schema.Number },
  success: ActorDetail,
  error: ShemError,
  staleTime: "1 second"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return ({ type, key }) => client.inspect(type, key)
  }))
}

export const Tab = Schema.Literals(["state", "events"])
export type Tab = typeof Tab.Type
/** The tabs, in the order their digit keys select them (`1` State, `2` Events). */
export const TABS: ReadonlyArray<Tab> = ["state", "events"]

export const ActorDetailMessage = UiSchema.TaggedEnum({
  SelectedTab: { tab: Tab },
  RequestedRefresh: {},
  EndedTurn: {},
  Scrolled: { by: Schema.Number },
  ChangedViewport: { rows: Schema.Number }
})
export type ActorDetailMessage = typeof ActorDetailMessage.Type

/** What the detail tells its parent: the tab shown changed (so the frame's link names it, ticket 195). */
export const ActorDetailEvents = UiSchema.TaggedEnum({ ChangedTab: { tab: Tab } })

export const ActorDetailModel = Schema.Struct({
  tab: Tab,
  /** Bumped by a refresh or a turn: the Query's args change, so it reads the actor again. */
  generation: Schema.Number,
  /** The first line of the state shown. */
  scroll: Schema.Number,
  viewport: Schema.Number
})
export type ActorDetailModel = typeof ActorDetailModel.Type

export const reduce = (model: ActorDetailModel, message: ActorDetailMessage): ActorDetailModel => {
  switch (message._tag) {
    case "SelectedTab":
      return message.tab === model.tab ? model : { ...model, tab: message.tab, scroll: 0 }
    case "RequestedRefresh":
    case "EndedTurn":
      return { ...model, generation: model.generation + 1 }
    case "Scrolled":
      return { ...model, scroll: Math.max(0, model.scroll + message.by) }
    case "ChangedViewport":
      return { ...model, viewport: Math.max(1, Math.floor(message.rows)) }
  }
}

/** This actor's `end` wires: each one a turn it finished, so its state may have changed. */
export const turnsOf = (type: string, key: string) =>
  Stream.unwrap(Effect.gen(function*() { return (yield* ShemClient).events({ actor: type, key }) })).pipe(
    Stream.filter((e) => e.wire === "end" && e.actor === type && e.key === key),
    Stream.debounce(Duration.millis(100)),
    Stream.map(() => ActorDetailMessage.EndedTurn()),
    Stream.catch(() => Stream.empty)
  )

export const ActorDetailLogic = Component.define({
  name: "ActorDetail",
  props: Schema.Struct({
    type: Schema.String, key: Schema.String, active: Schema.Boolean, rows: Schema.Number, width: Schema.Number,
    /** The tab it opens on (a deep link's `tab`), the State tab when none is named. */
    tab: Schema.optional(Tab)
  }),
  model: ActorDetailModel,
  message: ActorDetailMessage,
  events: ActorDetailEvents,
  queries: {
    detail: {
      query: InspectActor,
      args: ({ props, model }) => ({ type: props.type, key: props.key, generation: model.generation })
    }
  }
}).logic({
  init: ($) => ({ tab: $.props.tab ?? "state", generation: 0, scroll: 0, viewport: $.props.rows }),
  onPropsChange: (props, previous) =>
    // (a link moved to another tab: the browser's back and forward)
    props.tab !== previous.tab ? ActorDetailMessage.SelectedTab({ tab: props.tab ?? "state" })
      : props.rows !== previous.rows ? ActorDetailMessage.ChangedViewport({ rows: props.rows }) : undefined,
  update: ($, message) => {
    const next = reduce($.model, message)
    return message._tag === "SelectedTab" && next.tab !== $.model.tab ? $.set(next).emit(ActorDetailEvents.ChangedTab({ tab: next.tab })) : next
  },
  subscriptions: ({ props }) => [
    props.active && Subscription.make("turns", [props.type, props.key], ([type, key]) => turnsOf(type, key)),
    // (a write through the core to this actor, or a poll that saw its turn move, live.ts: read it again)
    props.active && Subscription.make("written", [props.type, props.key], ([type, key]) =>
      invalidations([actorKey({ type, key })]).pipe(Stream.debounce(Duration.millis(100)), Stream.map(() => ActorDetailMessage.EndedTurn())))
  ]
})
