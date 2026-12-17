/**
 * The exit codes: 0 for done (a result, a receipt, a call sent, an actor created), 1 for a call that failed (an
 * error, interruption or defect), 2 for a usage mistake (the command line, 400, 404), 3 when no application answered
 * (it did not start, `--url` cannot be reached, or what answered is not Shem), 4 for 401 or 403; 130 for a signal
 * (`main`).
 */

/** The exit code a status gives (src/shem/Cli.ts, the module's header; `test/properties/addresses.ts` pins it). */
export const exitOf = (status: number): number =>
  status === 200 || status === 202 ? 0 : status === 400 || status === 404 ? 2 : status === 401 || status === 403 ? 4 : 1
