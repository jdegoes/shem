// The browser tests' timeouts and the runner's factor (ticket 591, decision 1209). Every timeout a browser test sets
// (the web and parity tiers' test and hook timeouts in vitest.config.ts, each per-test limit, each Playwright
// `timeout:`, and walk.ts's step bounds) goes through `scaled`, so a slow runner stretches them all alike, at most 8
// times, and a real hang still fails. test/unit/browser-timeouts.test.ts holds that none bypasses it. The factor is
// `$SHEM_CONSOLE_FACTOR`, which the runner sets for each browser tier from test/calibrate.mjs's benchmark on CI
// (`$SHEM_CONSOLE_CALIBRATE=1`) and to 1 everywhere else; unset, it is 1. The timing tiers' budgets are not timeouts:
// they measure the product on their own per-OS budgets, unscaled.
// Pure: no browser, no server, so the unit tier and the config read it.

const factorOf = (raw: string | undefined): number => {
  if (raw === undefined || raw === "") return 1
  const f = Number(raw)
  if (!Number.isFinite(f) || f < 1 || f > 8) throw new Error(`$SHEM_CONSOLE_FACTOR is ${raw}: a factor from 1 to 8 (test/calibrate.mjs)`)
  return f
}

/** This run's factor: from 1 to 8, 1 unless the runner calibrated it. */
export const FACTOR = factorOf(process.env.SHEM_CONSOLE_FACTOR)

/** A browser test's timeout, `ms` on the reference machine, scaled to this runner: the one way a browser test sets a
 *  timeout (ticket 591). */
export const scaled = (ms: number): number => Math.round(ms * FACTOR)

/** A walk step's bound (ticket 548, its Log): under a walk's 120 s test limit, so a step that never returns fails as
 *  itself, named, with the page's state, not as the test's timeout. Each is 20× the step's slowest time at background
 *  priority (`taskpolicy -c background`, about 3 to 5× faster than the Intel runner), and at most half the test
 *  limit. STEP_MS for a short step (settle: 1.2 s at most on Firefox so; a key: 0.5 s); WAIT_MS for the waits on the
 *  page's own work (quiet, a dead-control probe, the console drawn) and for axe. The probe's and quiet's slowest
 *  (about 20 s, Firefox) do not fit 20× under it, on purpose: they are a cost bug (tickets 549 and 555). STEP_MS is
 *  also every page's default action and navigation timeout (Playwright's own 30 s, scaled), and LAUNCH_MS a
 *  browser's launch (Playwright's own is 180 s; ticket 591 bounds it so a case's limit can cover its walks). */
export const STEP_MS = scaled(30_000)
export const WAIT_MS = scaled(60_000)
export const LAUNCH_MS = scaled(30_000)
/** The second look's click window (ticket 589): for a control that changed nothing in 400 ms, how long the page is
 *  watched after the click, ending at the first change that counts. 10 s: ten times the 1 s late effect the walk's
 *  plant makes, for a runner that far slower, and a third of a step's bound. */
export const SECOND_LOOK_MS = scaled(10_000)
/** The second look's no-click watch (ticket 589): how long the page is watched, the whole time, for what it changes
 *  by itself, before the click. 2 s: twice the status bar's age's tick, once it ticks, and a fifth of the click
 *  window, so a second look costs about 2 s more than its click. A self-change with a longer lull (the age reads
 *  "just now" for 5 s) is not waited out: its region is marked (SELF_CHANGING). */
export const QUIET_WATCH_MS = scaled(2_000)
/** The deploys plant's wait that never returns (ticket 548, deploys.walk.ts): its step's own bound, 2 s scaled. */
export const PLANTED_STEP_MS = scaled(2_000)
/** The artifacts plant's case that times out while its walk closes (ticket 572): its limit, 10 s scaled, which its
 *  walk's close is held past (PLANT_CLOSE_HOLD_MS), and the parent case reads in its timeout message. */
export const PLANT_CLOSING_MS = scaled(10_000)
export const PLANT_CLOSE_HOLD_MS = scaled(14_000)
/** The artifacts plant's two-walk case's bound (ticket 615, artifacts-plant.walk.ts): two startWalk and close pairs on
 *  the slowest runner. 180 s, 36x the two walks locally (about 5 s with their traces, at background priority), and
 *  scaled by the factor (ticket 591); it was 60 s, 12x. `$SHEM_CONSOLE_PLANT_TWO_WALKS_MS` sets it, unscaled: a seam
 *  for the parent case's reading of a timeout there. */
export const PLANT_TWO_WALKS_MS = Number(process.env.SHEM_CONSOLE_PLANT_TWO_WALKS_MS ?? "") || scaled(180_000)
