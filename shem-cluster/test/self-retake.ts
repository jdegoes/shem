/**
 * Ticket 86's SR1 (`self-retake-run.ts`): a call whose runner loses its shard and takes it back goes on as its client
 * reads, the take back told by a look that found no lock row or by the shard's later generation (ticket 582). Prints
 * `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { retake } from "./self-retake-run.js"

process.exit(await retake("SR1", false))
