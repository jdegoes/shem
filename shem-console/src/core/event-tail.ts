/**
 * The live tail (guide §5.3, C10): the wires Shem delivers, newest first, as `GET /?events` streams them. The stream
 * enters the model as a Subscription the core owns, a batch of events per message, so a tail at 1 000 events a second
 * renders once per batch, not once per event. `p` pauses: what arrives is held, counted, and released in order on
 * resume. The model keeps the newest `CAP` rows; a view mounts only the rows its viewport shows (`windowOf`).
 */
import { Effect, Schema, Stream } from "effect"
import { Component, Subscription, UiSchema } from "effect/ui"
import { followed, following, ShemClient } from "./client.ts"
import { EventScope, ShemEvent } from "./domain.ts"
import { Shown, telling } from "./hints.ts"

/** The newest rows kept, and the most held while paused. */
export const CAP = 10_000
/** The longest a batch waits, and the most events in one. */
export const BATCH_MS = 50
export const BATCH_MAX = 512

export const EventTailMessage = UiSchema.TaggedEnum({
  ReceivedEvents: { events: Schema.Array(ShemEvent) },
  LostStream: { message: Schema.String },
  ToggledPause: {},
  MovedCursor: { by: Schema.Number },
  MovedToEdge: { edge: Schema.Literals(["first", "last"]) },
  RequestedOpen: {},
  ChangedViewport: { rows: Schema.Number }
})
export type EventTailMessage = typeof EventTailMessage.Type

export const EventTailEvents = UiSchema.TaggedEnum({
  Opened: { type: Schema.String, key: Schema.String },
  /** The tail paused or resumed (by `p`, or a move of its cursor): the frame's live indicator says so (ticket 195). */
  Paused: { paused: Schema.Boolean },
  /** What the tail shows, for the frame's key hints (ticket 475): told only where the host asks (`tells`). */
  Shown: Shown.fields
})

export const EventTailModel = Schema.Struct({
  /** Newest first. */
  rows: Schema.Array(ShemEvent),
  /** Arrived while paused, oldest first. */
  held: Schema.Array(ShemEvent),
  paused: Schema.Boolean,
  cursor: Schema.Number,
  /** Every event received since the tail opened, held ones included. */
  received: Schema.Number,
  error: Schema.NullOr(Schema.String),
  viewport: Schema.Number
})
export type EventTailModel = typeof EventTailModel.Type

export const eventTailInit = (viewport = 20): EventTailModel =>
  ({ rows: [], held: [], paused: false, cursor: 0, received: 0, error: null, viewport })

/** `incoming` (oldest first) put in front of `rows` (newest first), keeping the newest `CAP`. */
const prepend = (rows: ReadonlyArray<ShemEvent>, incoming: ReadonlyArray<ShemEvent>): ReadonlyArray<ShemEvent> => {
  const fresh = incoming.slice(-CAP).reverse()
  return fresh.length >= CAP ? fresh : [...fresh, ...rows.slice(0, CAP - fresh.length)]
}

export const reduce = (model: EventTailModel, message: EventTailMessage): EventTailModel => {
  switch (message._tag) {
    case "ReceivedEvents": {
      if (message.events.length === 0) return model
      const received = model.received + message.events.length
      if (model.paused) return { ...model, held: [...model.held, ...message.events].slice(-CAP), received, error: null }
      return { ...model, rows: prepend(model.rows, message.events), cursor: 0, received, error: null }
    }
    case "LostStream":
      return { ...model, error: message.message }
    case "ToggledPause":
      return model.paused
        ? { ...model, paused: false, rows: prepend(model.rows, model.held), held: [], cursor: 0 }
        : { ...model, paused: true }
    case "MovedCursor":
      // (moving pauses, so the row under the cursor stays: guide §5.3)
      return model.rows.length === 0 ? model
        : { ...model, paused: true, cursor: Math.min(Math.max(0, model.cursor + message.by), model.rows.length - 1) }
    case "MovedToEdge":
      return model.rows.length === 0 ? model
        : { ...model, paused: message.edge === "last" ? true : model.paused, cursor: message.edge === "first" ? 0 : model.rows.length - 1 }
    case "ChangedViewport":
      return { ...model, viewport: Math.max(1, Math.floor(message.rows)) }
    case "RequestedOpen":
      return model
  }
}

/** The events of `scope`, a batch per message; a lost stream is one `LostStream`, and the stream is parked until a
 *  refresh asks it again (`following`, ticket 575): its next events clear the note. */
export const batches = (scope: EventScope) =>
  following(scope, (events) => events.pipe(Stream.groupedWithin(BATCH_MAX, `${BATCH_MS} millis`))).pipe(
    Stream.map(followed<ReadonlyArray<ShemEvent>, ReturnType<typeof EventTailMessage.ReceivedEvents> | ReturnType<typeof EventTailMessage.LostStream>>({
      Heard: (events) => EventTailMessage.ReceivedEvents({ events }),
      Lost: (message) => EventTailMessage.LostStream({ message })
    })),
    Stream.catch((e) => Stream.make(EventTailMessage.LostStream({ message: e.message })))
  )

export const EventTailLogic = Component.define({
  name: "EventTail",
  props: Schema.Struct({ scope: EventScope, active: Schema.Boolean, rows: Schema.Number, width: Schema.Number,
    /** Whether the host draws key hints from what the list shows: it is told `Shown` (ticket 475). */
    tells: Schema.optional(Schema.Boolean) }),
  model: EventTailModel,
  message: EventTailMessage,
  events: EventTailEvents
}).logic({
  init: ($) => eventTailInit($.props.rows),
  onPropsChange: (props, previous) => props.rows !== previous.rows ? EventTailMessage.ChangedViewport({ rows: props.rows }) : undefined,
  // (what the tail shows told to the frame as it changes, where the host draws its key hints: ticket 475)
  update: ($, message) => telling($, (() => {
    const next = reduce($.model, message)
    if (message._tag === "RequestedOpen") {
      const row = $.model.rows[$.model.cursor]
      return row === undefined ? next : $.set(next).emit(EventTailEvents.Opened({ type: row.actor, key: row.key }))
    }
    return next.paused !== $.model.paused ? $.set(next).emit(EventTailEvents.Paused({ paused: next.paused })) : next
  })(), (m) => ({ rows: m.rows.length }), (s) => EventTailEvents.Shown(s)),
  subscriptions: ({ props }) => [
    props.active && Subscription.make("events", [props.scope.actor ?? null, props.scope.key ?? null], ([actor, key]) =>
      batches({ ...(actor === null ? {} : { actor }), ...(key === null ? {} : { key }) }))
  ]
})
