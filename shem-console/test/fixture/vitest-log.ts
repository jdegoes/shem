// The fixture's server log, kept on a failure (ticket 331): printed with the failing test, so a red run shows what
// `shem dev` said. Vitest only (the TUI's frames on Bun print theirs from their own hooks).
import { afterEach } from "vitest"

/** After each failing test, print the logs of the servers `servers` names (unset ones skipped). */
export const printLogOnFailure = (servers: () => ReadonlyArray<{ readonly log: () => string } | undefined>) =>
  afterEach((ctx) => {
    if (ctx.task.result?.state !== "fail") return
    for (const s of servers()) if (s !== undefined) console.error(`---- the server's log, kept for ${ctx.task.name}:\n${s.log()}`)
  })
