/**
 * The console's shared state, as Atoms (`effect/reactivity`) shared with components through `UiAtom` (decision
 * 915): the connection's status, which the client writes as each read succeeds or fails (`ShemClient.tracked`),
 * and the frame reads. The screens' Logic writes nothing to it, so its rules stay pure.
 */
import { Schema } from "effect"
import { Atom } from "effect/reactivity"
import { UiAtom } from "effect/ui"

export const ConnectionState = Schema.Struct({
  state: Schema.Literals(["connecting", "connected", "lost"]),
  message: Schema.NullOr(Schema.String)
})
export type ConnectionState = typeof ConnectionState.Type

export const connectionAtom = Atom.make<ConnectionState>({ state: "connecting", message: null }).pipe(Atom.keepAlive)

/** The connection's status: the frame reads it. */
export const Connection = UiAtom.share(connectionAtom, { name: "Connection", schema: ConnectionState })
