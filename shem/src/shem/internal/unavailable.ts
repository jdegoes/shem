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
  /** The provider did not start what the call needs (on Golem its inbox, its worker, or the actor's agent via the
   *  creator; on Cluster the entity that opens the call, its shard held by no runner) within its first-call bound, and
   *  knows that the call did not begin: always `ran: false` (decision 596; `notStartedFields`). */
  tagged("NotStarted", { detail: Schema.String }),
  /** The provider could not learn whether the call began, or how far it went: it may have run (`detail`: what it could
   *  not learn, and where). Always `ran: true` (decision 596; `unconfirmedFields`): a caller makes it again only with
   *  the same idempotency key, or for an idempotent method. On Golem a function run's refusing fence unanswered by its
   *  deadline; on Cluster a call no poll reached within its mid-call bound; on Cloudflare a Durable Object that did
   *  not answer a call's request within its bound, at its start or mid-call. */
  tagged("Unconfirmed", { detail: Schema.String }),
  /** The store has refused the turn of the call for the provider's `RefusedTurnWait` (decision 481): the caller hears
   *  this, `ran: true`, while the call's message is still tried, so it may yet be applied (`detail`: the refusal). */
  tagged("StoreRefused", { detail: Schema.String }),
  /** The provider's agent that holds the call speaks another Shem protocol than the caller's, and refused it by name
   *  (decision 566: across a Shem upgrade, until the deploy's move reaches it; `detail`: the callee, its method, and
   *  both protocols). Nothing of the call was read. */
  tagged("ProtocolRefused", { detail: Schema.String }),
  /** A bounded resource the provider holds for calls in flight is all in use, and none came free within the
   *  provider's bound (decision 591): on Golem its pool of inboxes (`resource: "inbox"`) or of function workers
   *  (`"worker"`); `limit`, how many it has. Named by form, so any provider that runs out of such a resource says it
   *  the same way. Nothing of the call was sent: `ran: false`, so making it again later is safe. Over HTTP it is 503
   *  with `Retry-After`. */
  tagged("Exhausted", { resource: Schema.Literals(["inbox", "worker"]), limit: Schema.Number }),
  /** The provider is deploying across a change of Shem's protocol, and refuses new work until its agents are moved
   *  (decision 670: on Golem a deploy gates new calls, drains the work in flight, deploys, moves every agent, then lifts
   *  the gate). Nothing of the call was sent: `ran: false`, so making it again later is safe. `retryAfter`: the seconds
   *  the caller is asked to wait. Over HTTP it is 503 with `Retry-After`. */
  tagged("Deploying", { retryAfter: Schema.Number }),
  /** Two or more parties each waited for room on a stream the next one in the chain had to make room on, back to the
   *  first: a wait-for cycle, which no party could leave (ticket 111). The provider ends the wait that closed the
   *  cycle: the request whose stream it waited on ends so for its caller, and its callee is let go. `chain`: the
   *  parties in order, from the one whose wait closed it, back to it. A function run counts as waiting only when it
   *  took none of its input across the provider's check (the guide's law). Always `ran: true`. */
  tagged("BackpressureCycle", { chain: Schema.Array(Schema.String) }),
  /** What the call needs (a key's run, a function call's input slot) is still held by a run that was asked to stop and
   *  has not ended within the provider's mid-call bound (ticket 425): its uninterruptible part
   *  still runs, or its end was lost, and nothing is freed on the assumption that it ended (`detail`: that run, by its
   *  call's handle, and how long since it was asked to stop). Nothing of this call ran: `ran: false`, so making it
   *  again later is safe. */
  tagged("RunUnended", { detail: Schema.String }),
  /** A call one per key made inside its own run, while it runs, to that run's own function, scope and key (ticket
   *  283): it would attach to the run it is part of and wait on itself for ever. The provider ends it at once instead
   *  of attaching it; the run goes on. `chain`: the run, then back to it. A cycle through other parties (a run calling
   *  another function or an actor that calls it back with its key) is not detected (the guide's law says why). Always
   *  `ran: true`: the run it names is under way. */
  tagged("CallCycle", { chain: Schema.Array(Schema.String) })
])
export type UnavailableReason = typeof UnavailableReason.Type
/** The seconds a 503 answering `Exhausted` asks its caller to wait (`Retry-After`, decision 591): a slot or worker
 *  comes free within its holders' lease, so a second is the first moment to look again. */
export const EXHAUSTED_RETRY_AFTER = 1
/** Whether an `Unavailable`'s fields say a bounded resource ran out (`Exhausted`): answered 503 over HTTP. */
export const isExhausted = (u: UnavailableFields | undefined): boolean => u?.reason._tag === "Exhausted"
/** The seconds a 503 answering an `Unavailable` asks its caller to wait (`Retry-After`), if its reason asks one:
 *  `Exhausted` (`EXHAUSTED_RETRY_AFTER`) and `Deploying` (its own `retryAfter`). */
export const retryAfterOf = (u: UnavailableFields | undefined): number | undefined =>
  u?.reason._tag === "Exhausted" ? EXHAUSTED_RETRY_AFTER : u?.reason._tag === "Deploying" ? Math.max(1, Math.ceil(u.reason.retryAfter)) : undefined
/** What `Unavailable` names: a user's actor or function (`name`, its definition's), or a piece of Shem's own work
 *  that no one call of a user's owns (`shem`: `name` says what it is, as a record or a function worker, with its
 *  agent; a provider's inspection listing meets one, decision 586). */
export const UnavailableKind = Schema.Literals(["actor", "function", "shem"])
export type UnavailableKind = typeof UnavailableKind.Type
/** Whether an `Unavailable`'s fields keep decision 596's laws. `ran` is always the caller's own call: may it have run?
 *  `kind`, `name` and `reason` say what was unavailable. Passed on from a call the caller's call made (`via:
 *  "callee"`, `passedOn`): it ran. Else a `NotStarted` call did not run, and an `Unconfirmed` one may have; any other
 *  reason either. */
export const lawful = (f: { readonly reason: UnavailableReason; readonly ran: boolean; readonly via?: "callee" | undefined }): boolean =>
  f.via !== undefined ? f.ran === true : f.reason._tag === "NotStarted" ? f.ran === false : f.reason._tag === "Unconfirmed" ? f.ran === true : true
/** What `Unavailable` holds, its laws checked (`lawful`): a wire's that breaks them does not decode. */
export const UnavailableFields = Schema.Struct({ kind: UnavailableKind, name: Schema.String, reason: UnavailableReason, ran: Schema.Boolean, via: Schema.optionalKey(Schema.Literal("callee")) })
  .check(Schema.makeFilter((f: { readonly reason: UnavailableReason; readonly ran: boolean; readonly via?: "callee" }) => lawful(f), { expected: "Unavailable fields keeping decision 596: via ⇒ ran; NotStarted ⇒ not ran; Unconfirmed ⇒ ran" } as never))
export type UnavailableFields = typeof UnavailableFields.Type
type ReasonOf<T extends UnavailableReason["_tag"]> = Extract<UnavailableReason, { readonly _tag: T }>
/** A reason whose `ran` is not fixed by it (every one but `NotStarted` and `Unconfirmed`). */
export type FreeReason = Exclude<UnavailableReason, { readonly _tag: "NotStarted" | "Unconfirmed" }>
/** The fields an `Unavailable` is made of, as the type has them (decision 596): one the provider met itself (no `via`),
 *  `NotStarted` only with `ran: false` (`notStartedFields`), `Unconfirmed` only with `ran: true` (`unconfirmedFields`),
 *  any other with either; or one passed on from a call the caller's call made (`passedOn`), `ran: true`. */
export type LawfulFields = { readonly kind: UnavailableKind; readonly name: string } & (
  | { readonly reason: ReasonOf<"NotStarted">; readonly ran: false; readonly via?: undefined }
  | { readonly reason: ReasonOf<"Unconfirmed">; readonly ran: true; readonly via?: undefined }
  | { readonly reason: FreeReason; readonly ran: boolean; readonly via?: undefined }
  | { readonly reason: UnavailableReason; readonly ran: true; readonly via: "callee" })
/** A `NotStarted`'s fields: the call did not begin, so `ran` is false; there is no `ran` to give. */
export const notStartedFields = (kind: UnavailableKind, name: string, detail: string): LawfulFields => ({ kind, name, reason: { _tag: "NotStarted", detail }, ran: false })
/** An `Unconfirmed`'s fields: the call's outcome is not known, so `ran` is true; there is no `ran` to give. */
export const unconfirmedFields = (kind: UnavailableKind, name: string, detail: string): LawfulFields => ({ kind, name, reason: { _tag: "Unconfirmed", detail }, ran: true })
/** An `Unavailable` a call the caller's call made met, passed on to the caller: what was unavailable kept as it is
 *  (through a chain, the innermost: one passed on already is not wrapped again), `via: "callee"`, and `ran: true`, as
 *  the caller's call ran. */
export const passedOn = (u: UnavailableFields): LawfulFields => ({ kind: u.kind, name: u.name, reason: u.reason, ran: true, via: "callee" })
/** Fields read as lawful, once checked (`lawful`; a wire's are, by `UnavailableFields`' check). */
export const lawfulOf = (e: UnavailableFields): LawfulFields => {
  if (!lawful(e)) throw new Error(`an Unavailable that breaks decision 596's laws: ${e.reason._tag}, ran ${e.ran}${e.via === undefined ? "" : `, via ${e.via}`}`)
  return e as LawfulFields
}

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
    case "NotStarted": return r.detail
    case "Unconfirmed": return `${r.detail}: the provider cannot confirm the call's outcome`
    case "StoreRefused": return r.detail
    case "ProtocolRefused": return r.detail
    case "Exhausted": return `every one of its provider's ${r.limit} ${r.resource === "inbox" ? "inboxes" : "function workers"} is in use; try again later`
    case "BackpressureCycle": return `a cycle of parties each waiting for room on the next one's stream: ${r.chain.join(" -> ")}`
    case "CallCycle": return `a call made inside its own run, with that run's key, would wait on itself: ${r.chain.join(" -> ")}`
    case "Deploying": return `its provider is deploying a change of Shem's protocol; try again in ${Math.max(1, Math.ceil(r.retryAfter))} s`
    case "RunUnended": return r.detail
  }
}

export class Unavailable extends Data.TaggedError("Unavailable")<UnavailableFields> {
  // (made only of lawful fields, decision 596: `NotStarted` with `ran: true`, say, does not type-check)
  constructor(fields: LawfulFields) { super(fields) }
  /** The reason in words. */
  get why(): string { return reasonText(this.reason) }
  // `name` is the definition's (it shadows Error's), so the message carries the whole story
  override get message(): string {
    const what = this.kind === "shem" ? `Shem's ${this.name}` : `the ${this.kind} ${this.name}`
    // (passed on: the user's own call ran, and the call it made is what met it, said so, decision 596)
    if (this.via === "callee") return `Unavailable: a call it made, of ${what} (${this.why}; it may have run, in part)`
    return `Unavailable: ${what} (${this.why}${this.reason._tag === "NotRegistered" && this.kind === "function" && this.reason.detail === undefined ? ": give its implementation to ShemProvider.register" : ""}; ${this.ran ? this.reason._tag === "Unconfirmed" ? "it may have run, in part" : "it may have run" : "it did not run"})`
  }
}

/** The wire's end of a call that met `Unavailable`. */
export interface UnavailableExit extends UnavailableFields { readonly _tag: "Unavailable" }
// (a reason whose `ran` is fixed has its own: `notStartedExit`, `unconfirmedExit`, decision 596)
export const unavailableExit = (kind: UnavailableKind, name: string, reason: FreeReason, ran: boolean): UnavailableExit => ({ _tag: "Unavailable", kind, name, reason, ran })
/** A `NotStarted` end: `ran: false`. */
export const notStartedExit = (kind: UnavailableKind, name: string, detail: string): UnavailableExit => ({ _tag: "Unavailable", ...notStartedFields(kind, name, detail) })
/** An `Unconfirmed` end: `ran: true`. */
export const unconfirmedExit = (kind: UnavailableKind, name: string, detail: string): UnavailableExit => ({ _tag: "Unavailable", ...unconfirmedFields(kind, name, detail) })
/**
 * The words for a function run asked to stop that has not ended within the provider's mid-call bound (ticket 425): in
 * the provider's log, at each bound until it ends, and as a waiting caller's `RunUnended` detail. `held`: what it
 * holds (`its key`, `its port`, `its input slot`, `its call`).
 */
export const runUnendedWords = (name: string, handle: string, sinceMs: number, held: string): string =>
  `shem: function ${name}'s call ${handle}, asked to stop ${Math.round(sinceMs / 1000)} s ago, has not ended (still running, or its end lost): ${held} stays held`
/** A passed-on end (`passedOn`): `via: "callee"`, `ran: true`. */
export const passedOnExit = (u: UnavailableFields): UnavailableExit => ({ _tag: "Unavailable", ...passedOn(u) })
/** The fields of an `Unavailable` (or of its wire end), for a wire of one's own. */
export const unavailableFields = (e: UnavailableFields): UnavailableFields => ({ kind: e.kind, name: e.name, reason: e.reason, ran: e.ran, ...(e.via === undefined ? {} : { via: e.via }) })
const decodeFields = Schema.decodeUnknownSync(UnavailableFields)
/** The defect a wire's `Unavailable` end carries: the error, checked (what is not one is an `Error` saying so). */
export const unavailableOf = (e: unknown): Unavailable | Error => {
  try { return new Unavailable(lawfulOf(decodeFields(e))) } catch (err) { return new Error(`an Unavailable end this Shem cannot read: ${String(err)}`) }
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
