// code/test-all.mjs runs its suites at the lowest priority, 19, so a run leaves the machine's own work first: moved
// here so that its gate (test/priority-gate.mjs, in `npm test`) checks it on its own, its mutant with it.
import { getPriority, setPriority } from "node:os"

/**
 * Lowers this process's priority to 19, when it is higher (its nice value below 19). A process started at 19 or
 * lower already (`nice -n 19` from a shell that is itself niced reaches 20) is left as it is: raising it back to 19
 * is not an unprivileged process's to do, and the call fails (EACCES), which ended two runs, 2026-12-19 (measured: from 19 the call succeeds, from 20 it is EACCES). Any other
 * failure of the call is thrown.
 */
export const lowestPriority = () => {
  if (getPriority() < 19) setPriority(19)
}
