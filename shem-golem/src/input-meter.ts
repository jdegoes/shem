/**
 * What one sender holds of a callee's input, unapplied, on Golem (ticket 111, the input bound): the sizes of the
 * elements it has sent that its callee has not yet applied (an actor: a turn handling it saved; a function run: taken),
 * oldest first, and when to ask the callee how far it has applied (`ask`). A callee says so only when asked, once per
 * ask: an actor, as it applies the sender's `~inwait` wire, which comes after every element the ask counts, so its
 * answer is that count; a function call's input slot, from what its worker says its run has taken. The sender asks once
 * it holds half the bound (count or characters), so the answer comes while it still has room, or once the element in
 * hand does not fit, so that a sender held back is always waiting on an ask; one ask at a time.
 *
 * Pure: the port and the router keep one per call, and say what they measured, sent and heard.
 */
import { HELD_INPUT_CHARS, HELD_INPUT_ELEMENTS, hasInputRoom } from "shem/provider"

export interface InputMeter {
  /** The element in hand, measured (its JSON's characters): the one `room` and the next `sent` are of. */
  readonly measured: (size: number) => void
  /** Whether the element in hand fits within the bound now. */
  readonly room: () => boolean
  /** The element in hand sent. */
  readonly sent: () => void
  /** The callee's answer: it has applied `applied` elements of this sender's (a count from its first). How many that
   *  answer applied that were not yet heard: each one fewer held. */
  readonly heard: (applied: number) => number
  /** An ask due now (none under way, and half the bound held, or the element in hand not fitting): the count of
   *  elements sent so far, which its answer is to cover. Marks it under way until an answer covers it. */
  readonly ask: () => number | undefined
  /** What it holds, for tests and logs. */
  readonly held: () => { readonly count: number; readonly chars: number; readonly sent: number; readonly applied: number; readonly asked: number | undefined }
}

export const inputMeter = (): InputMeter => {
  const sizes: Array<number> = []
  let chars = 0, sent = 0, applied = 0, next = 0
  let asked: number | undefined
  return {
    measured: (size) => { next = size },
    room: () => hasInputRoom(sizes.length, chars, 1, next),
    sent: () => { sizes.push(next); chars += next; sent++; next = 0 },
    heard: (n) => {
      let k = 0
      while (applied < n && sizes.length > 0) { applied++; chars -= sizes.shift()!; k++ }
      if (asked !== undefined && n >= asked) asked = undefined
      return k
    },
    ask: () => {
      if (asked !== undefined || sizes.length === 0) return undefined
      if (2 * sizes.length < HELD_INPUT_ELEMENTS && 2 * chars < HELD_INPUT_CHARS && hasInputRoom(sizes.length, chars, 1, next)) return undefined
      asked = sent
      return sent
    },
    held: () => ({ count: sizes.length, chars, sent, applied, asked })
  }
}
