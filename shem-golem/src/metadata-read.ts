/**
 * Whether an agent is there, by a read of Golem's agent metadata (a host call, which makes nothing), never a failure
 * read as absence (decision 585's ruling: a failure is not absence; read so, Shem would ask the creator to make an
 * agent that may be there, Invariant R). The read's failure is classified by `answerKind`
 * (scripts/answer-kind.mjs, the deploy scripts' too): a transient one is read again, every `gap` ms doubling to `cap`,
 * until `until` (ms since the epoch); a permanent one, or one still failing at the bound, fails by name, so the call
 * that needed the agent fails rather than making it. scripts/metadata-read-check.mjs checks it with fake reads (no
 * server path makes Golem's metadata host call fail), its mutant `metadata-failure-as-absent`. And `endedBy`, a
 * watch's read of whether its reader has ended.
 */
import { Cause, Effect, Exit } from "effect"
import { answerKind } from "../scripts/answer-kind.mjs"
import { agentGone } from "./oplog-page.js"

export const thereBy = <R>(what: string, read: Effect.Effect<boolean, unknown, R>, until: number, gap = 100, cap = 2000): Effect.Effect<boolean, Error, R> =>
  Effect.gen(function* () {
    for (let wait = gap; ; wait = Math.min(cap, wait * 2)) {
      const got = yield* Effect.exit(read)
      if (Exit.isSuccess(got)) return got.value
      const text = Cause.pretty(got.cause).split("\n")[0] ?? ""
      if (answerKind(text) === "permanent") return yield* Effect.fail(new Error(`whether ${what} is there could not be read, so nothing is made for it: ${text}`))
      if (Date.now() + wait > until) return yield* Effect.fail(new Error(`whether ${what} is there could not be read within its bound, so nothing is made for it: ${text}`))
      yield* Effect.sleep(wait)
    }
  })

/** A failed answer's status, if its text carries one (as `answerKind` reads it), else 0. */
const statusOf = (text: string): number => Number(/(?:^|\s|: )([1-5]\d\d)(?:\s|$)/.exec(text)?.[1] ?? 0)
/**
 * Whether a watched reader has ended, by a read of its metadata (`read`, `ended` deciding on what it answers): a
 * watch's look (decision 587, the coordinator's ruling on decision 585). A failure that says the agent is gone
 * (`agentGone`, decision 556, the one reader of "gone") is an answer: ended, so a deleted reader's inbox is let go,
 * never kept for good. Any other failure is not ended (the watch reads again at its next look): a transient one
 * silently, a permanent one told by name (`tell`, the caller's log `fork-failed`) once per watch. `told` says whether
 * this watch has told one since its last answer, and the result's `told` is that for the next look: the caller keeps
 * it with the watch, in its agent's state where the watch spans turns, so a replay makes the same host calls (the
 * turn-cache rule). scripts/metadata-read-check.mjs checks it with fake reads, mutants `gone-read-as-there` and
 * `permanent-failure-silent`.
 */
export const endedBy = <M, R>(what: string, read: Effect.Effect<M, unknown, R>, ended: (meta: M) => boolean, told: boolean, tell: (text: string) => Effect.Effect<void>): Effect.Effect<{ readonly ended: boolean; readonly told: boolean }, never, R> =>
  Effect.gen(function* () {
    const got = yield* Effect.exit(Effect.map(read, ended))
    if (Exit.isSuccess(got)) return { ended: got.value, told: false }
    const text = Cause.pretty(got.cause).split("\n")[0] ?? ""
    if (agentGone(statusOf(text), text)) return { ended: true, told: false }
    if (answerKind(text) !== "permanent") return { ended: false, told }
    if (!told) yield* tell(`whether ${what} has ended could not be read, so it is taken as not ended (read again at the next look): ${text}`)
    return { ended: false, told: true }
  })
