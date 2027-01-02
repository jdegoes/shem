/**
 * The console's shared state, as Atoms (`effect/reactivity`) shared with components through `UiAtom` (decision
 * 915): the connection's status, which the client writes as each read succeeds or fails (`ShemClient.tracked`),
 * and the frame reads. The screens' Logic writes nothing to it, so its rules stay pure.
 */
import { Schema } from "effect"
import { Atom } from "effect/reactivity"
import { UiAtom } from "effect/ui"

export const ConnectionState = Schema.Struct({
  state: Schema.Literals(["connecting", "connected", "reconnecting", "lost"]),
  message: Schema.NullOr(Schema.String),
  /** When Shem last answered (ms since the epoch): a read, a write, or the events stream opening or delivering.
   *  The live indicator says how long ago (ticket 195); absent before the first answer. */
  at: Schema.optional(Schema.Number),
  /** Whether the events stream answers here: `true` once it has opened, `false` when Shem has no such route (an
   *  older Shem); absent until a stream is asked for. The status bar's capabilities read it. */
  events: Schema.optional(Schema.Boolean),
  /** How many events streams are open now (asked, not yet ended): the status bar says `events …` only while one is
   *  asked and none has answered, never on a screen that asks for none (ticket 451, decision 1190). Absent: none. */
  eventsAsked: Schema.optional(Schema.Number),
  /** The last time an events stream was heard again after it ended (ms since the epoch, both): what Shem delivered
   *  between is not shown, since `?events` keeps no history (ticket 559). Absent: no stream has been lost. */
  gap: Schema.optional(Schema.Struct({ from: Schema.Number, to: Schema.Number })),
  /** Whether the events stream is down: being asked again, or lost, and not heard since (ticket 575). Only the stream
   *  sets and clears it; while it is set, another read's answer leaves the state and its reason as they are. */
  eventsDown: Schema.optional(Schema.Boolean)
})
export type ConnectionState = typeof ConnectionState.Type

export const connectionAtom = Atom.make<ConnectionState>({ state: "connecting", message: null }).pipe(Atom.keepAlive)

/** The connection's status: the frame reads it. */
export const Connection = UiAtom.share(connectionAtom, { name: "Connection", schema: ConnectionState })
