/**
 * Ticket 552: a call whose run the checks' app holds, though its caller rightly hears that run as its only one.
 *
 * With `T27_RUNS_DB` set, `ticket27-app.ts` holds every run again after its elements (`holding`) until it is stopped:
 * ticket 31 and RAE1 to RAE3 read the hold to see a later run that was not stopped. But a call whose first run died
 * with its runner before its caller heard any of it is delivered again, and its run again is then the caller's only
 * run: nothing should stop it, and the hold keeps it from ending, so its caller never hears an end and a check that
 * judges every call's liveness misses (RAE3, 505's suite, 2027-01-01).
 *
 * `endOrHeld` consumes a call until it ends, or until its caller has heard every element of one run, each once and in
 * order, and nothing else, that run recorded as a run again of the call and holding: the app's hold, not the code,
 * keeps that call open. Such a call is cut there and its end judged `interrupted` (the test stops it), never a result.
 * It is told by the order of what was recorded and heard, not by any time: a run again whose caller heard an earlier
 * run's element, or no element of it, is never cut, and neither is a run still giving its elements.
 */
import { Effect, type Exit } from "effect"
import { COUNT } from "./ticket27-app.js"

/** A run `ticket27-app.ts` recorded: its call, whether it is a run again of the call, and its state. */
export interface RecordedRun { readonly run: string; readonly call: string; readonly again: number; readonly state: string }

/** The run again of `call` that holds every element `elements` heard (all `COUNT` of one run's, in order, each once),
 *  if the runs recorded show one: the app's hold keeps that call open; none otherwise. */
export const heldAgain = (elements: ReadonlyArray<string>, call: string, runs: ReadonlyArray<RecordedRun>): string | undefined => {
  if (elements.length !== COUNT) return undefined
  const run = elements[0]!.split(":").slice(0, 2).join(":")
  if (!elements.every((e, i) => e === `${run}:${i + 1}`)) return undefined
  const r = runs.find((x) => x.run === run)
  return r !== undefined && r.call === call && r.again === 1 && r.state === "holding" ? run : undefined
}

/** The calls cut at a run again the app held: `<what> <run>`, for the checks' notes. */
export const cut: Array<string> = []

/**
 * `consume` (a call's channel run to its exit, each element pushed to `h.elements` as heard), or, as soon as `h`'s
 * elements are a run again of `call` the app holds (`heldAgain`, `runs` read at each look), that call cut: its end
 * `endOf` of the exit, or `interrupted` if cut.
 */
export const endOrHeld = <E, R>(
  consume: Effect.Effect<Exit.Exit<unknown, unknown>, E, R>,
  h: { readonly what: string; readonly elements: ReadonlyArray<string> },
  call: string,
  runs: () => ReadonlyArray<RecordedRun>,
  endOf: (x: Exit.Exit<unknown, unknown>) => string
): Effect.Effect<string, E, R> => {
  // (looked at as the call goes on: a look is a read of the runs recorded, the verdict the order of what they show)
  const held: Effect.Effect<string> = Effect.gen(function* () {
    for (;;) {
      const run = heldAgain(h.elements, call, runs())
      if (run !== undefined) return run
      yield* Effect.sleep("100 millis")
    }
  })
  return Effect.raceFirst(
    Effect.map(consume, (x) => endOf(x)),
    Effect.map(held, (run) => { cut.push(`${h.what} ${run}`); return "interrupted" })
  )
}
