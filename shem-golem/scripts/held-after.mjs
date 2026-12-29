// deploy-nothing-held-after's judgment (scripts/deploy-check.mjs), pure, so that scripts/held-after-check.mjs can judge
// a recorded run with it (ticket 318). Held means Golem held the request for a revision's load: such a request waits
// at least that load, which the deploy itself measures (`shem-golem deploy: <component>: revision <n> loaded in <ms> ms,
// before its deployment`, the least of them: HOLD). A request Golem did not hold takes what the unheld router requests
// during the deploy took (the reference, SPREAD: the most of them, each less LAG_FACTOR times its lag, as before). The
// bound sits between the two, at their midpoint, each request's own lag added (LAG_FACTOR times it): a request held
// for a load is over it by at least half the gap, an unheld one under it by as much. Before (s303d, 2026-12-29): the
// bound was SPREAD itself plus the lag, the most of 21 samples, and 10 of 40 unheld requests after the deploy, the
// most of a larger sample, were over it (547 ms against bounds of 454 ms to 472 ms, the load 3330 ms). A run whose
// HOLD is not over SPREAD cannot tell held from unheld: the case was not made, said.
// The request's lag, from its twin (sent at the same moment through the same gateway to an agent that exists): its
// twin's time less the twins' median before the deploy. Unheld during the deploy: received by its router within the
// longest receipt of a router request answered before the deploy began (its quiet send) plus LAG_FACTOR times its lag.
export const LAG_FACTOR = 2

/** The least load the deploy's output reports, or undefined (none: a deploy not through scripts/deploy.mjs). */
export const holdOf = (out) => {
  const ms = [...String(out ?? "").matchAll(/revision \d+ loaded in (\d+) ms, before its deployment/g)].map((m) => Number(m[1]))
  return ms.length === 0 ? undefined : Math.min(...ms)
}

/** The judgment of `results` (deploy-check's records: kind, i, at, ok, ms, t0, text) around a deploy from
 *  `deployStarted` to `deployEnded`, whose output is `out`, over the TAIL ms after it: `{ wrong, summary }`. */
export const heldAfter = ({ results, deployStarted, deployEnded, out, tail }) => {
  const of = (kind) => results.filter((x) => x.kind === kind)
  const after = (xs) => xs.filter((x) => x.at > deployEnded)
  const at = (x) => `+${x.at - deployStarted} ms`
  const longest = (xs) => xs.length === 0 ? "none" : `${Math.max(...xs.map((x) => x.ms))} ms`
  const twins = new Map(of("twin").map((x) => [`${x.of} ${x.i}`, x]))
  const before = of("twin").filter((x) => x.ok && x.at + x.ms < deployStarted).map((x) => x.ms).sort((a, b) => a - b)
  const median = before.length === 0 ? undefined : before[Math.floor(before.length / 2)]
  const lagOf = (x) => { const t = twins.get(`${x.kind} ${x.i}`); return t === undefined || !t.ok || median === undefined ? undefined : Math.max(0, t.ms - median) }
  const phaseOf = (x) => x.at < deployStarted ? `${deployStarted - x.at} ms before the deploy` : x.at <= deployEnded ? `${x.at - deployStarted} ms into the deploy` : `${x.at - deployEnded} ms after the deploy returned`
  const quietSend = Math.max(-Infinity, ...of("router").filter((x) => x.ok && x.t0 !== undefined && x.at + x.ms < deployStarted).map((x) => x.t0 - x.at))
  const unheld = of("router").filter((x) => x.ok && x.t0 !== undefined && lagOf(x) !== undefined && x.at >= deployStarted && x.at <= deployEnded && x.t0 - x.at <= quietSend + LAG_FACTOR * lagOf(x))
  const setter = unheld.reduce((m, x) => m === undefined || x.ms - LAG_FACTOR * lagOf(x) > m.ms - LAG_FACTOR * lagOf(m) ? x : m, undefined)
  const spread = setter === undefined ? undefined : setter.ms - LAG_FACTOR * lagOf(setter)
  const hold = holdOf(out)
  const mid = spread === undefined || hold === undefined ? undefined : (spread + hold) / 2
  const xs = [...after(of("router")), ...after(of("probe"))]
  const bound = (x) => lagOf(x) === undefined || mid === undefined ? undefined : mid + LAG_FACTOR * lagOf(x)
  const wrong = []
  if (median === undefined) wrong.push("no twin answered before the deploy began (the case was not made)")
  else if (quietSend === -Infinity) wrong.push("no router request answered before the deploy began (the case was not made)")
  else if (setter === undefined) wrong.push("no router request during the deploy was received unheld (the case was not made)")
  else if (hold === undefined) wrong.push("the deploy reported no revision's load (the case was not made: no hold to tell a held request by)")
  else if (hold <= spread) wrong.push(`the deploy's least load, ${hold} ms, is not over the unheld requests' ${Math.round(spread)} ms (the case was not made: held and unheld cannot be told apart)`)
  else for (const x of xs) {
    const b = bound(x), t = twins.get(`${x.kind} ${x.i}`)
    if (b === undefined) wrong.push(`${x.kind} #${x.i} at ${at(x)} (${phaseOf(x)}): ${x.ms} ms, its twin ${t === undefined ? "not sent" : `not answered (${String(t.text).slice(0, 80)})`}, so no bound`)
    else if (x.ms > b) wrong.push(`${x.kind} #${x.i} at ${at(x)} (${phaseOf(x)}): ${x.ms} ms, held: over ${Math.round(b)} ms, between the unheld requests' ${Math.round(spread)} ms and the deploy's ${hold} ms load, its lag ${lagOf(x)} ms twice (its twin ${t.ms} ms over the twins' median ${median} ms)`)
  }
  const bounds = xs.map(bound).filter((b) => b !== undefined && Number.isFinite(b))
  const lags = xs.map(lagOf).filter((l) => l !== undefined)
  const summary = `${xs.length} requests in the ${tail} ms after it returned, the longest ${longest(xs)} (bounds ${bounds.length === 0 ? "none" : `${Math.round(Math.min(...bounds))} ms to ${Math.round(Math.max(...bounds))} ms`}, their lags ${lags.length === 0 ? "none" : `${Math.min(...lags)} ms to ${Math.max(...lags)} ms`}): held means waiting the deploy's own load, ${hold ?? "none"} ms at least, and the unheld router requests during the deploy took ${spread === undefined ? "none" : `${Math.round(spread)} ms at most, from router #${setter.i} (${phaseOf(setter)}): ${setter.ms} ms, its lag ${lagOf(setter)} ms`} (of ${unheld.length} received within the ${quietSend} ms quiet send and ${LAG_FACTOR} times their lag, less ${LAG_FACTOR} times their lag); the bound their midpoint, ${mid === undefined ? "none" : `${Math.round(mid)} ms`}, plus ${LAG_FACTOR} times each request's lag; the twins' median before the deploy ${median ?? "none"} ms, of ${before.length}`
  return { wrong, summary }
}
