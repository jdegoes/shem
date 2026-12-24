// Golem's own pauses on a router request's path, read from Golem's own records (the oplogs of the agents on the path),
// for deploy-check.mjs's `deploy-router-shem-strict` and evidence/scripts/shem-part-proof.mjs, which applies it to kept
// data. A pause is an interval in which an agent on the path (the request's actor, its call's inbox) had an invocation
// queued (a `PendingAgentInvocation` in its oplog), ran none (its last invocation had finished), and Golem had not
// started the next: from the later of the two to the next `AgentInvocationStarted`. Between two invocations an agent
// runs nothing of Shem's but its snapshot's save (its state written out, which Golem logged as done within a
// millisecond of the invocation's end in evidence/snapshot-g2/); Golem's own steps run there (that snapshot's status
// checkpoint, 16.1 s, the queued requests waiting; its `Snapshot` entry is written then, so a pause runs from the
// invocation's end, not from that entry).
// Golem's DEBUG server log (npm test's server runs so: scripts/golem-server.mjs) adds the times it logged an agent on
// the path as not running its code while the agent had work (an invocation queued or under way, from its oplog):
// waiting for room to run, or starting its instance (its oplog's replay included): scripts/golem-log.mjs's
// `pauseReader`, `loggedPauses` here.
// Everything else is Shem's part: an actor's own queue (the requests before it, run one at a time), its code and its
// host calls (an agent made on the path, waiting for Golem's creation hold, included: Shem chose to make it there),
// and a gap between two host calls of one invocation in which Golem logged nothing of the agent (14,241 ms once, on
// the main server at Golem's default log level, which logs none of these: evidence/README.md, "The pause behind that
// run"; not seen on npm test's servers).

/** The pauses in one agent's oplog entries (`{ t, type }`, in oplog order). */
export const queuedGaps = (entries) => {
  const out = []
  let running = false, idleSince = -Infinity
  const pending = []
  for (const e of entries) {
    const t = Date.parse(e.t)
    if (e.type === "PendingAgentInvocation") pending.push(t)
    else if (e.type === "AgentInvocationStarted") {
      // (Golem starts the queued invocations in order, and one only with none queued, so a start with any queued is
      // the first of them)
      if (!running && pending.length > 0) {
        const from = Math.max(idleSince, pending.shift())
        if (t > from) out.push({ from, to: t })
      }
      running = true
    } else if (e.type === "AgentInvocationFinished") { running = false; idleSince = t }
  }
  return out
}

/** The times an agent waited inside Golem's host calls whose function matches `re` (`{ t, type, fn }` entries: each
 *  `Start` with its function to the next `End`): the executor's, which runs no code of the agent's meanwhile. For
 *  deploy-check.mjs's `deploy-disconnect-prompt`: a writer's reads of its reader's (a router's) status, which Golem
 *  took 300 ms to 1,620 ms each to answer during a deploy, read then by the pool inboxes' watchers
 *  (deploy-check-1797189110404, -1797195895497). */
export const hostCalls = (entries, re) => {
  const out = []
  let open
  for (const e of entries) {
    if (e.type === "Start") open = re.test(e.fn ?? "") ? Date.parse(e.t) : undefined
    else if (e.type === "End" && open !== undefined) { out.push({ from: open, to: Date.parse(e.t) }); open = undefined }
  }
  return out
}

/** How much of [from, to] the intervals cover (their union). */
export const covered = (intervals, from, to) => {
  const xs = intervals.map((x) => [Math.max(from, x.from), Math.min(to, x.to)]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0])
  let total = 0, end = -Infinity
  for (const [a, b] of xs) {
    if (b <= end) continue
    total += b - Math.max(a, end)
    end = b
  }
  return total
}

/** The times an agent had work, from its oplog entries: from an invocation queued or started with none under way to
 *  the end of the last one with none queued (an invocation not ended by the last entry runs to `Infinity`). */
export const busy = (entries) => {
  const out = []
  let pending = 0, running = false, since
  for (const e of entries) {
    const t = Date.parse(e.t)
    if (e.type === "PendingAgentInvocation") pending++
    else if (e.type === "AgentInvocationStarted") { if (pending > 0) pending--; running = true }
    else if (e.type === "AgentInvocationFinished") running = false
    else continue
    if ((pending > 0 || running) && since === undefined) since = t
    else if (pending === 0 && !running && since !== undefined) { out.push({ from: since, to: t }); since = undefined }
  }
  if (since !== undefined) out.push({ from: since, to: Infinity })
  return out
}

/** Golem's logged pauses of an agent (`logged`: intervals its DEBUG log shows it waiting for room to run or stopped,
 *  scripts/golem-log.mjs) while it had work (`entries`: its oplog). */
export const loggedPauses = (logged, entries) => {
  const work = busy(entries)
  return logged.flatMap((p) => work.map((w) => ({ from: Math.max(p.from, w.from), to: Math.min(p.to, w.to) }))).filter((x) => x.to > x.from)
}

/** Golem's proven share of a request's time [from, to] (ms): the union of the pauses of the agents on its path
 *  (`oplogs`: each agent's entries; `logged`: each agent's `loggedPauses`, if Golem's DEBUG log was read), with the
 *  pauses that make it. */
export const golemShare = (oplogs, from, to, logged = []) => {
  const intervals = [...oplogs.flatMap(queuedGaps), ...logged.flat()].filter((x) => x.to > from && x.from < to)
  return { ms: Math.round(covered(intervals, from, to)), intervals }
}
