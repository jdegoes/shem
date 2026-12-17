/**
 * Cancelling a submitted invocation (ticket 70): the cancel interrupts the invocation itself, as its caller going
 * away would, waits until it has ended (its finalizers run, its end kept), and answers whether this cancel ended it
 * and how it ended. The law every provider keeps: after a cancel has answered, every attach of the receipt answers
 * interrupted, unless the invocation had already ended, when it answers that end.
 *
 * The route, on every router: `POST /<actor>/<key>/<method>/receipts/<handle>/cancel`, no body, answered 200 with
 * `{"cancelled": <bool>, "end": <end>}` once the invocation has ended (`end` as an attach's last line spells it).
 */
import type { Exit } from "./function.js"
import { keyOfSegment } from "./path.js"
import { unavailableFields, unavailableOf, type UnavailableFields } from "./unavailable.js"

/** An invocation's end, as an attach's last line spells it (its values encoded, as on the wire). */
export type CancelEnd =
  | { readonly result: unknown }
  | { readonly error: unknown }
  | { readonly interrupted: true }
  | { readonly defect: unknown; readonly unavailable?: UnavailableFields }
/** What a cancel answers: `cancelled`, whether this cancel ended the invocation (false: it had already ended, or the
 *  handle names no invocation of this receipt's method); `end`, how it ended. */
export interface Cancelled { readonly cancelled: boolean; readonly end: CancelEnd }

/** The end of an invocation interrupted, and of a handle that names none. */
export const INTERRUPTED: CancelEnd = { interrupted: true }
/** What a cancel of a handle that names no invocation answers (never submitted, or another method's or actor type's):
 *  nothing cancelled, and the end an attach of it answers. */
export const NOT_SUBMITTED: Cancelled = { cancelled: false, end: INTERRUPTED }

/** A wire exit (a record's outcome, encoded) as an end: `undefined` is interrupted, as a record without an end is. */
export const endJsonOf = (exit: Exit | undefined): CancelEnd => {
  if (exit === undefined) return INTERRUPTED
  switch (exit._tag) {
    case "Success": return { result: exit.value ?? null }
    case "Failure": return { error: exit.error ?? null }
    case "Interrupt": return INTERRUPTED
    case "Unavailable": {
      const gone = unavailableOf(exit)
      return "kind" in gone ? { defect: gone.message, unavailable: unavailableFields(gone) } : { defect: gone.message }
    }
  }
}
/** A cancel's answer, from the invocation's end once it has ended, and whether it had ended when the cancel looked: it
 *  cancelled the invocation when it was still running then and its end is the interruption. */
export const cancelledOf = (endedBefore: boolean, end: CancelEnd): Cancelled =>
  ({ cancelled: !endedBefore && "interrupted" in end, end })

/** Whether a value is a cancel's answer (`{"cancelled": <bool>, "end": {...}}`, its end one of the four). */
export const isCancelled = (x: unknown): x is Cancelled => {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false
  const c = x as { cancelled?: unknown; end?: unknown }
  if (typeof c.cancelled !== "boolean" || typeof c.end !== "object" || c.end === null || Array.isArray(c.end)) return false
  const e = c.end as Record<string, unknown>
  return "result" in e || "error" in e || e.interrupted === true || "defect" in e
}

/** The parts of a cancel's path: the actor type, its key as Shem prints it (a segment's spelling read back), the
 *  method and the handle. */
export interface CancelPath { readonly actor: string; readonly key: string; readonly method: string; readonly handle: string }
/**
 * Whether a request's path is the cancel route's, `/<actor>/<key>/<method>/receipts/<handle>/cancel` (six segments,
 * the fourth `receipts`, the last `cancel`): its parts; `undefined` for any other path; `"bad"` for one of its shape
 * that is not URI-encoded (400, as every route answers it).
 */
export const cancelPathOf = (url: string): CancelPath | "bad" | undefined => {
  let raw: Array<string>
  try { raw = new URL(url, "http://shem").pathname.split("/").filter(Boolean) } catch { return undefined }
  if (raw.length !== 6 || raw[3] !== "receipts" || raw[5] !== "cancel") return undefined
  try {
    const [actor, key, method, , handle] = raw.map(decodeURIComponent)
    return { actor: actor!, key: keyOfSegment(key!), method: method!, handle: handle! }
  } catch { return "bad" }
}
/** The cancel route's path for a receipt's actor path (`/<actor>/<key>/<method>`, its segments encoded) and handle. */
export const cancelPathFor = (methodPath: string, handle: string): string => `${methodPath}/receipts/${encodeURIComponent(handle)}/cancel`
/** The 501 a router answers where its provider cannot cancel, as an inspection route's (`Unsupported`, exit 5). */
export const CANNOT_CANCEL = (platform: string) => ({
  error: `this server's provider (${platform}) cannot cancel a submitted call`,
  unsupported: "cancel",
  instead: "attach the receipt and go away (an attached caller going away interrupts the invocation)"
})
