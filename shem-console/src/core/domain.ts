/**
 * The console's domain: what Shem's inspection routes answer, as Schemas (decision 496). The core decodes every
 * answer through these, so a host never sees an undecoded body.
 *
 * - `GET /<actor>?limit&after` is an `ActorPage`;
 * - `GET /<actor>/<key>` is an `ActorDetail`;
 * - `GET /?events` is NDJSON, one `ShemEvent` a line.
 *
 * No DOM or terminal import here, nor in any file of `src/core/` (test/unit/package-boundary.test.ts).
 */
import { Schema } from "effect"

/** One live actor of a type, as a page of `GET /<actor>` lists it, with its type added. */
export const ActorRow = Schema.Struct({
  type: Schema.String,
  key: Schema.String,
  created: Schema.optional(Schema.String),
  active: Schema.optional(Schema.String),
  turn: Schema.optional(Schema.Number)
})
export type ActorRow = typeof ActorRow.Type

/** A page of `GET /<actor>`: its rows (each given its type) and the cursor of the next page, `null` on the last. */
export const ActorPage = Schema.Struct({
  actor: Schema.String,
  actors: Schema.Array(Schema.Struct({
    key: Schema.String,
    created: Schema.optional(Schema.String),
    active: Schema.optional(Schema.String),
    turn: Schema.optional(Schema.Number)
  })),
  next: Schema.NullOr(Schema.String)
})
export type ActorPage = typeof ActorPage.Type

/** The mode an actor is in: its name, its state (`null` for a mode that is a call) and a nested mode. */
export interface ActorMode {
  readonly name: string
  readonly state: Schema.Json
  readonly mode?: ActorMode | null | undefined
}
export const ActorMode: Schema.Codec<ActorMode> = Schema.Struct({
  name: Schema.String,
  state: Schema.Json,
  mode: Schema.optional(Schema.NullOr(Schema.suspend((): Schema.Codec<ActorMode> => ActorMode)))
})

/** `GET /<actor>/<key>`: one actor as its provider keeps it. The first slice shows its header and its state, raw. */
export const ActorDetail = Schema.Struct({
  actor: Schema.String,
  key: Schema.String,
  turn: Schema.Number,
  readable: Schema.Boolean,
  reason: Schema.optional(Schema.String),
  state: Schema.Json,
  mode: Schema.NullOr(ActorMode),
  calls: Schema.Array(Schema.Json),
  serving: Schema.Array(Schema.Json),
  timers: Schema.Array(Schema.Json),
  outbox: Schema.Array(Schema.Json)
})
export type ActorDetail = typeof ActorDetail.Type

/** The wires `GET /?events` reports. */
export const Wire = Schema.Literals(["init", "invoke", "call", "element", "end"])
export type Wire = typeof Wire.Type

/** One line of `GET /?events`: a wire delivered. Values stay out (Shem's guide, Events and HTTP). */
export const ShemEvent = Schema.Struct({
  at: Schema.String,
  actor: Schema.String,
  key: Schema.String,
  wire: Wire,
  method: Schema.optional(Schema.String),
  handle: Schema.optional(Schema.String),
  end: Schema.optional(Schema.String),
  toCaller: Schema.optional(Schema.Boolean)
})
export type ShemEvent = typeof ShemEvent.Type

/** What the events stream is scoped to: everything, an actor type, or one actor. */
export const EventScope = Schema.Struct({
  actor: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String)
})
export type EventScope = typeof EventScope.Type

/** A failure of the Shem client, as a view shows it: its kind and one line. */
export class ShemError extends Schema.TaggedError<ShemError>()("ShemError", {
  kind: Schema.Literals(["unreachable", "refused", "unsupported", "not-found", "bad-answer"]),
  status: Schema.NullOr(Schema.Number),
  message: Schema.String
}) {}

/** An actor's identity, as a screen names it. */
export const ActorId = Schema.Struct({ type: Schema.String, key: Schema.String })
export type ActorId = typeof ActorId.Type
