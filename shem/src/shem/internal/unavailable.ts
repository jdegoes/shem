/**
 * `Unavailable`: no implementation backs a definition, the one found does not match it, or (ticket 13, a deploy with
 * work in flight) what a call needs cannot be read by the code now running: a method it no longer has, a state it
 * cannot decode, an argument, element or end that does not decode under its Schemas.
 *
 * Two facts, each closed, say what a caller may do next:
 *
 * - `reason`, why: a tagged union (`UnavailableReason`), each case with what it names.
 * - `ran`, whether the call had begun: `false` only where the code proves that the callee did nothing of the call (it
 *   was refused before any of its handler ran: an argument that does not decode, a method or actor that is not there
 *   when the call came); `true` where it may have (an invocation open since before a deploy, an element or end of a
 *   call under way). The same reason comes either way (a removed method ends a new call of it, `ran: false`, and an
 *   invocation of it opened under the earlier code, `ran: true`), so the two are kept apart.
 *
 * The retry law: a call that ended `Unavailable` with `ran: false` did nothing, so making it again is as safe as making
 * it the first time, for any method (it is `Unavailable` again until code that serves it runs). One with `ran: true`
 * may have had its effects: make it again only if the method is idempotent, or with the same idempotency key.
 *
 * A Layer that cannot resolve a definition fails with it (`ShemProvider.remote`; `ran: false`). A call it ends dies
 * with it: a defect whose value is this tagged error, so a caller tells it from any other end by its tag without the
 * error type of every call naming it. On the wire it is an end of its own (`{ _tag: "Unavailable", kind, name, reason,
 * ran }`), which every provider carries as it carries the others.
 */
import { Cause, Data, Exit, Schema } from "effect"

const tagged = <T extends string, F extends Schema.Struct.Fields>(tag: T, fields: F) => Schema.Struct({ _tag: Schema.Literal(tag), ...fields })
/** Why a call or a definition is `Unavailable`: a closed union. */
export const UnavailableReason = Schema.Union([
  /** No implementation hosts the actor here (`detail`: where it was looked for). */
  tagged("NotHosted", { detail: Schema.optionalKey(Schema.String) }),
  /** No implementation of the function is registered here (`detail`: where it was looked for). */
  tagged("NotRegistered", { detail: Schema.optionalKey(Schema.String) }),
  /** The implementation found was built from another definition of the name. */
  tagged("DefinitionDiffers", {}),
  /** The actor's definition, as the code now running has it, has no method of the name. */
  tagged("NoSuchMethod", { method: Schema.String }),
  /** The actor's state does not decode under the current Schemas: it is not hosted, its snapshot kept. */
  tagged("StateUndecodable", { detail: Schema.String }),
  /** The call's argument does not decode under the Schemas of the code receiving it (`method`: the method's name). */
  tagged("ArgumentUndecodable", { method: Schema.optionalKey(Schema.String), detail: Schema.String }),
  /** An element does not decode under the Schemas of the code receiving it: one the callee emitted (`from:
   *  "callee"`), or one the caller sent it (`from: "caller"`). */
  tagged("ElementUndecodable", { from: Schema.Literals(["caller", "callee"]), method: Schema.optionalKey(Schema.String), detail: Schema.String }),
  /** The call's end does not decode under the Schemas of its caller. */
  tagged("EndUndecodable", { method: Schema.optionalKey(Schema.String), detail: Schema.String }),
  /** The actor's agent could not be moved to the code now running before the call would reach it (Golem's router). */
  tagged("NotMoved", { detail: Schema.String }),
  /** The provider did not start what the call needs (on Golem its inbox, its worker, or the actor's agent via the
   *  creator; on Cluster the entity that opens the call, its shard held by no runner; on Cloudflare the Durable
   *  Object) within its first-call bound. */
  tagged("NotStarted", { detail: Schema.String }),
  /** The store has refused the turn of the call for the provider's `RefusedTurnWait` (decision 481): the caller hears
   *  this, `ran: true`, while the call's message is still tried, so it may yet be applied (`detail`: the refusal). */
  tagged("StoreRefused", { detail: Schema.String })
])
export type UnavailableReason = typeof UnavailableReason.Type
/** What `Unavailable` holds. */
export const UnavailableFields = Schema.Struct({ kind: Schema.Literals(["actor", "function"]), name: Schema.String, reason: UnavailableReason, ran: Schema.Boolean })
export type UnavailableFields = typeof UnavailableFields.Type

/** A reason in words. */
export const reasonText = (r: UnavailableReason): string => {
  switch (r._tag) {
    case "NotHosted": return r.detail ?? "not hosted"
    case "NotRegistered": return r.detail ?? "not registered"
    case "DefinitionDiffers": return "the implementation's definition differs"
    case "NoSuchMethod": return `no such method ${r.method}`
    case "StateUndecodable": return `its state does not decode under the current Schemas: ${r.detail}`
    case "ArgumentUndecodable": return `${r.method === undefined ? "its argument" : `the argument of ${r.method}`} does not decode: ${r.detail}`
    case "ElementUndecodable": return `${r.from === "callee" ? `an element${r.method === undefined ? "" : ` of ${r.method}`}` : `an element sent to ${r.method ?? "it"}`} does not decode: ${r.detail}`
    case "EndUndecodable": return `${r.method === undefined ? "its end" : `the end of ${r.method}`} does not decode: ${r.detail}`
    case "NotMoved": return r.detail
    case "NotStarted": return r.detail
    case "StoreRefused": return r.detail
  }
}

export class Unavailable extends Data.TaggedError("Unavailable")<UnavailableFields> {
  /** The reason in words. */
  get why(): string { return reasonText(this.reason) }
  // `name` is the definition's (it shadows Error's), so the message carries the whole story
  override get message(): string {
    return `Unavailable: the ${this.kind} ${this.name} (${this.why}${this.reason._tag === "NotRegistered" && this.kind === "function" && this.reason.detail === undefined ? ": give its implementation to ShemProvider.register" : ""}; ${this.ran ? "it may have run" : "it did not run"})`
  }
}

/** The wire's end of a call that met `Unavailable`. */
export interface UnavailableExit extends UnavailableFields { readonly _tag: "Unavailable" }
export const unavailableExit = (kind: "actor" | "function", name: string, reason: UnavailableReason, ran: boolean): UnavailableExit => ({ _tag: "Unavailable", kind, name, reason, ran })
/** The fields of an `Unavailable` (or of its wire end), for a wire of one's own. */
export const unavailableFields = (e: UnavailableFields): UnavailableFields => ({ kind: e.kind, name: e.name, reason: e.reason, ran: e.ran })
const decodeFields = Schema.decodeUnknownSync(UnavailableFields)
/** The defect a wire's `Unavailable` end carries: the error, checked (what is not one is an `Error` saying so). */
export const unavailableOf = (e: unknown): Unavailable | Error => {
  try { return new Unavailable(decodeFields(e)) } catch (err) { return new Error(`an Unavailable end this Shem cannot read: ${String(err)}`) }
}
/** The `Unavailable` an Effect's exit died with, if that is how it ended (its only defect). */
export const unavailableIn = (exit: Exit.Exit<unknown, unknown>): Unavailable | undefined => {
  if (Exit.isSuccess(exit)) return undefined
  for (const r of exit.cause.reasons) if (Cause.isDieReason(r) && r.defect instanceof Unavailable) return r.defect
  return undefined
}
/** Whether a wire exit (any JSON) is an `Unavailable` end. */
export const isUnavailableExit = (e: unknown): e is UnavailableExit =>
  typeof e === "object" && e !== null && (e as { _tag?: unknown })._tag === "Unavailable"
