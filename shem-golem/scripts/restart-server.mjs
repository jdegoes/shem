// A check's restart of its part's server (scripts/golem-server.mjs --restartable): the request carries a fresh nonce,
// and the server answers it in `<request>.done` only once the restarted server is ready (`serverReady`: its ports, its
// built-in tools, and a probe invocation answered), naming that nonce. A requester waits for its own nonce, so an
// earlier restart's `.done` never stands for this one: window8's pool part had inbox-pool's `.done` still there when
// worker-pool asked, and worker-pool called a server still starting (ticket 32). Mutant `stale-done`
// (scripts/golem-server.mjs, SHEM_GOLEM_RESTART_MUTANT): the server leaves the earlier `.done` as it was, and the
// part's second restart fails here, by name.
//   import { restartServer } from "./restart-server.mjs"; const { killedAt } = await restartServer(RESTART_BOUND)
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"

/** How long a server's start may take, its first and each restart (scripts/golem-server.mjs's serverReady). */
export const START_BOUND = 120_000
/** The ids of the agents restarts' readiness probes made (DeployProbe agents), from SHEM_GOLEM_PROBE_IDS. */
export const probeIds = () => { const f = process.env.SHEM_GOLEM_PROBE_IDS; return f && existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : [] }

/** Asks for the restart (held `hold` ms by SIGSTOP once its ports are written, if asked) and waits, at most `bound` ms, for its own answer: `{ killedAt, nonce }`. Throws, naming both
 *  nonces, if the bound passes with another restart's answer there, or none. */
export const restartServer = async (bound, { hold = 0 } = {}) => {
  const request = process.env.SHEM_GOLEM_RESTART
  if (!request) throw new Error("no SHEM_GOLEM_RESTART: run it under scripts/golem-server.mjs --restartable")
  const nonce = randomUUID()
  writeFileSync(request, JSON.stringify({ nonce, at: Date.now(), ...(hold > 0 ? { hold } : {}) }))
  const done = `${request}.done`
  let seen
  for (const by = Date.now() + bound; Date.now() < by; await new Promise((r) => setTimeout(r, 100))) {
    if (!existsSync(done)) continue
    try { seen = JSON.parse(readFileSync(done, "utf8")) } catch { continue }
    if (seen?.nonce === nonce) return seen
  }
  throw new Error(`the server did not restart within ${bound} ms: its .done names ${seen === undefined ? "no restart" : `nonce ${seen.nonce}`}, not ours ${nonce}`)
}
