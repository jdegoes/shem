// Ticket 435: where the "golem actor detail" tier keeps its server logs, and when it skips (decision 1125). The logs go
// under the OS's temporary directory (os.tmpdir()), never a fixed path: a macOS path failed with EACCES on Linux CI.
// The tier skips, saying why, only on CI (`CI=true`) and only when the declared Golem binary is missing or another
// version: the CI runners carry no Golem. Anywhere else a missing binary is the harness's failure, as before.

import { tmpdir } from "node:os"
import { join } from "node:path"

/** The directory the tier gzips the server's log into. */
export const keptDir = (env = process.env, base = tmpdir()) => env.SHEM_CONSOLE_GOLEM_LOGS || join(base, "shem-console-golem")

/** Why the tier skips (`refusal`: shem-golem's versionRefusal of the declared binary, or undefined), or undefined. */
export const ciSkip = (env, refusal) =>
  env.CI === "true" && refusal !== undefined ? `skipped on CI, which has no Golem server: ${refusal}` : undefined
