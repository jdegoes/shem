/**
 * Ticket 582's SR2 (`self-retake-run.ts`): SR1 with the shard's release and take back both between two looks at its
 * lock row, no look made until the shard's fencing generation has moved on, so no look finds the row gone: the take back
 * is told by the generation alone. Before ticket 582 the check waited here with no bound. Prints `ok - <name>` or
 * `not ok - <name>`; any failure exits non-zero.
 */
import { retake } from "./self-retake-run.js"

process.exit(await retake("SR2", true))
