// Whether an actor's turn is running on its agent, judged from the agent's status and its oplog: the status is
// `Running` and the oplog's last started invocation is a `deliver` (an actor's turn) not finished since. The status
// alone says nothing of which invocation runs: a fresh agent is `Running` while Golem runs its initialization,
// before the turn. rerun-turn-cut-once took that for the turn and interrupted an agent Golem then found idle
// (ticket 495: "Attempted interrupting worker which is idle", no record made), so the turn ran uncut.
// Checked by scripts/turn-running-check.mjs, with its mutants.
import { methodOf } from "./oplog-items.mjs"

/** `status`: the agent's status through the REST API; `entries`: its oplog's items (`items`, oplog-items.mjs). */
export const turnRunning = (status, entries) => {
  if (status !== "Running") return false
  const started = entries.filter((e) => e.entry.type === "AgentInvocationStarted" && methodOf(e) === "deliver").pop()
  if (started === undefined) return false
  return !entries.some((e) => e.entry.type === "AgentInvocationFinished" && e.oplogIndex > started.oplogIndex)
}
