/**
 * A call's end over HTTP (decision 391: every provider answers an end the same): the end as `Http.handler` encodes it
 * (`EndJson`), and the status and headers it is answered with (`endStatus`). Every provider's router takes an end's
 * status from here, never choosing it itself (decision 635): 200 a result, 422 an error, 409 interrupted, 500 a defect.
 * An `Unavailable` is answered by whether the call ran, not by its reason: 503 if it did not (`ran: false`: sending it
 * again is safe), with `Retry-After` where the reason carries a delay (`Exhausted`); 500 if it may have (`ran: true`,
 * `Unconfirmed`, or anything passed on from a call it made, `via: "callee"`, an `Exhausted` or `NotStarted` included).
 * Internal: a provider's, not a user's.
 */
import { retryAfterOf, type Unavailable, unavailableFields, type UnavailableFields } from "./unavailable.js"

/** An end as HTTP carries it: a result, an error (its Schema's encoding), interrupted, or a defect (an `Unavailable`
 *  carries its fields as `unavailable`). */
export type EndJson =
  | { readonly result: unknown }
  | { readonly error: unknown }
  | { readonly interrupted: true }
  | { readonly defect: string; readonly unavailable?: UnavailableFields }

/** An `Unavailable` as an end over HTTP: a defect naming what was unavailable, its fields for the caller's client to
 *  rebuild it (`Http.provider`). */
export const unavailableEnd = (u: Unavailable): { readonly defect: string; readonly unavailable: UnavailableFields } =>
  ({ defect: u.message, unavailable: unavailableFields(u) })

/** The status an end is answered with, and the headers beside its JSON (`Retry-After` for `Exhausted` and
 *  `Deploying`, `retryAfterOf`). */
export const endStatus = (end: EndJson): { readonly status: number; readonly headers: Readonly<Record<string, string>> } =>
  "result" in end ? { status: 200, headers: {} }
    : "unavailable" in end && end.unavailable !== undefined && end.unavailable.ran === false
      ? { status: 503, headers: retryAfterOf(end.unavailable) !== undefined ? { "retry-after": String(retryAfterOf(end.unavailable)) } : {} }
    : "error" in end ? { status: 422, headers: {} }
    : "interrupted" in end ? { status: 409, headers: {} }
    : { status: 500, headers: {} }
