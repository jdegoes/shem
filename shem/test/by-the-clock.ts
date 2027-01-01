/**
 * Checks sized by the clock, not by a calibration (tickets 405 and 420), shared by every package's checks as
 * `shem/test-clock`. A spin or wait sized from a timing taken earlier is a guess at how fast the machine will be later,
 * and under load it fails both ways: rounds timed while the machine was busy look slow, so the spin comes out short,
 * and rounds timed while it was idle look fast, so it comes out long (ticket 392: a turn sized for 168 s ended 121 s
 * in; a spin sized for 70 s ended 14.6 s in). So:
 *
 * - a turn that must last a time ends by the clock at an absolute deadline (`deadlineIn`), given to a `spinTo`-style
 *   handler of the check's own app: one clock read a round, the same end however many times the engine evaluates the
 *   turn, each such handler exempted by name in shem-golem's `scripts/handler-purity.mjs` (`ALLOWED`);
 * - a bound derived from that turn is derived from its deadline, not from a measured pace;
 * - a rate is judged against a reference measured in the same run, beside it (`againstReference`), not against a floor
 *   measured on an idle machine;
 * - a wait for an answer is cut when the thing waited on makes no progress for a time (`untilQuiet`), not by a total
 *   wall time.
 *
 * The planted slow machine (`stall`) and the mutant `calibrated` (`calibration`, the old sizing kept in this one place)
 * prove each check: with `SHEM_PLANT_STALL` the machine stops where the old check calibrated, so the mutant's turn
 * comes out short or long and its check fails, and the check itself still passes. `node test/no-calibration-gate.mjs`
 * refuses a calibrated sizing anywhere else in the packages' checks.
 */

/** A turn's absolute deadline, `ms` from now (or from `from`): what a `spinTo` handler is given. */
export const deadlineIn = (ms: number, from: number = Date.now()): number => from + ms

/** Is this run the mutant `calibrated` (`SHEM_CLOCK_MUTANT=calibrated`): the turn sized as before, by calibrated rounds? */
export const calibrated = (): boolean => process.env.SHEM_CLOCK_MUTANT === "calibrated"

const blockFor = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

/**
 * A guard outside this process for a stopped group: a detached shell that continues `group` (SIGCONT) once this process
 * has gone, or after `afterMs` if given. This process killed while the group is stopped (a check's bound, a runner
 * stopping it as hung) would otherwise leave a server stopped for good: tp-2xb-plant's, 2026-12-31, which the next
 * check found answering nothing. Returns a function that ends the guard (the group continued here first).
 */
const contGuard = (group: number, afterMs?: number): (() => void) => {
  const script = afterMs === undefined
    ? `while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done; kill -CONT -- -${group} 2>/dev/null`
    : `sleep ${Math.ceil(afterMs / 1000) + 1}; kill -CONT -- -${group} 2>/dev/null`
  let child: { pid?: number; unref: () => void } | undefined
  try {
    const { spawn } = process.getBuiltinModule("node:child_process") as typeof import("node:child_process")
    child = spawn("sh", ["-c", script], { detached: true, stdio: "ignore" })
    child.unref()
  } catch { child = undefined }
  return () => { if (child?.pid !== undefined) { try { process.kill(child.pid, "SIGTERM") } catch {} } }
}

/**
 * The planted slow machine: with `SHEM_PLANT_STALL="<point>:<ms>[,<point>:<ms>...]"`, `stall(point)` stops the
 * machine for `ms` there, as a loaded machine stops a process, and says so; elsewhere, and without the variable, it does
 * nothing. In process (memory, SQLite, an in-process provider) the machine is this thread, blocked; given `group` (a
 * process group's leader, a provider's server: Golem's, `SHEM_GOLEM_SERVER_PID`), that group is stopped (SIGSTOP) for
 * the time too, and continued (SIGCONT) after, whatever happens. Returns the ms stalled (0 if none).
 */
export const stall = (point: string, group?: number): number => {
  const ms = (process.env.SHEM_PLANT_STALL ?? "").split(",").map((p) => p.split(":")).filter(([name]) => name === point).map(([, n]) => Number(n))[0]
  if (!(ms !== undefined && ms > 0)) return 0
  console.log(`# planted slow machine: stopped ${ms} ms at ${point}${group ? ` (and process group ${group})` : ""}`)
  if (group !== undefined && group > 0) {
    // (the guard first: this thread is blocked while the group is stopped, so a signal that ends this process meanwhile
    // runs no `finally`)
    const end = contGuard(group, ms)
    process.kill(-group, "SIGSTOP")
    try { blockFor(ms) } finally { process.kill(-group, "SIGCONT"); end() }
  } else blockFor(ms)
  return ms
}

/**
 * The planted slow machine, kept up: with `SHEM_PLANT_STALL="<point>:<ms>/<period>"`, `stallEvery(point, group)` stops
 * `group` (a provider's server's process group: in process there is nothing to stop beside this thread, so a group is
 * needed) for `ms` of every `period` ms until the returned function is called, as a machine loaded by other work slows a
 * server through a whole measure, and says so. Without the variable, or with a one-shot `<point>:<ms>`, it does
 * nothing. The group is continued (SIGCONT) at the end whatever happens.
 */
export const stallEvery = (point: string, group: number | undefined): (() => void) => {
  const spec = (process.env.SHEM_PLANT_STALL ?? "").split(",").map((p) => p.split(":")).find(([name, v]) => name === point && v?.includes("/"))
  if (spec === undefined || group === undefined || !(group > 0)) return () => {}
  const [ms, period] = spec[1]!.split("/").map(Number) as [number, number]
  if (!(ms > 0 && period > ms)) return () => {}
  console.log(`# planted slow machine: process group ${group} stopped ${ms} ms of every ${period} ms at ${point}`)
  let stopped = false, n = 0
  const end = contGuard(group)
  const cont = () => { if (stopped) { stopped = false; try { process.kill(-group, "SIGCONT") } catch {} } }
  const tick = setInterval(() => {
    try { process.kill(-group, "SIGSTOP"); stopped = true; n++ } catch { return }
    setTimeout(cont, ms)
  }, period)
  return () => { clearInterval(tick); cont(); end(); console.log(`# planted slow machine: ${n} stops at ${point}, ended`) }
}

/**
 * The mutant `calibrated`'s sizing, the old one, kept here alone: `begin()`, a run of `rounds` rounds by the caller,
 * `end()`, then `for(ms)` gives the rounds a turn of `ms` would take at the pace measured. It refuses to be used outside
 * the mutant (`SHEM_CLOCK_MUTANT=calibrated`), so no check sizes a turn this way.
 */
export const calibration = (rounds: number, floor = 0.01) => {
  if (!calibrated()) throw new Error("calibration: only the mutant `calibrated` sizes a turn by calibrated rounds (ticket 405)")
  let t0 = 0, per = floor
  return {
    rounds,
    begin: (): void => { t0 = Date.now() },
    end: (): void => { per = Math.max((Date.now() - t0) / rounds, floor) },
    for: (ms: number): number => Math.ceil(ms / per),
    perRound: (): number => per
  }
}

/** A rate judged against a reference measured in the same run: `rate` at least `ratio` of `reference`. `ratio` is the
 *  check's, derived from the two measured side by side; the verdict says all three. */
export const againstReference = (rate: number, reference: number, ratio: number): { readonly ok: boolean; readonly said: string } => ({
  ok: reference > 0 && rate >= ratio * reference,
  said: `${Math.round(rate)} against a reference of ${Math.round(reference)} measured beside it (${reference > 0 ? (rate / reference).toFixed(3) : "no reference"}, at least ${ratio})`
})

/**
 * Waits for `work` (a promise) while `progress()` (polled every `every` ms) keeps changing: the wait is cut, `quiet`, when
 * it has not changed for `quiet` ms, however long the whole takes. `progress` is read fresh each time: a value compared
 * by `===` (a count, an index); one that throws counts as unchanged. Resolves `{ done: true, value }` when the work
 * ends, else `{ done: false, quietFor }` when the wait is cut.
 */
export const untilQuiet = async <A>(work: Promise<A>, progress: () => Promise<unknown> | unknown, quiet: number, every = 1_000):
  Promise<{ readonly done: true; readonly value: A } | { readonly done: false; readonly quietFor: number }> => {
  let ended: { done: true; value: A } | undefined, failed: { e: unknown } | undefined
  work.then((value) => { ended = { done: true, value } }, (e) => { failed = { e } })
  let last: unknown = Symbol("none"), since = Date.now()
  for (;;) {
    if (ended) return ended
    if (failed) throw failed.e
    let now: unknown
    try { now = await progress() } catch { now = last }
    if (now !== last) { last = now; since = Date.now() }
    if (Date.now() - since >= quiet) {
      if (ended) return ended
      return { done: false, quietFor: Date.now() - since }
    }
    await new Promise((r) => setTimeout(r, Math.min(every, Math.max(1, quiet - (Date.now() - since)))))
  }
}
