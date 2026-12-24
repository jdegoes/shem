/**
 * Decision 670's gate: a deploy across a change of Shem's protocol refuses new work while it drains the work in
 * flight, deploys and moves every agent. The gate is one environment secret (`DEPLOY_SECRET`, a JSON text, `Gate`),
 * which the deploy (deploy.mjs) writes and every source of new work reads (src/shem-golem.ts's `readGate`: the router at
 * each request, a waker before its wake-up, a timer agent before a kept call's run). Pure: read by the provider, and by
 * the deploy library from its build (dist/deploy-gate.js, tsconfig.build.json), so writer and reader share one shape.
 *
 * The gate holds while either
 * - its lease is live (`renewed + lease` is later than now): the deploy renews it while it runs, so a deploy that
 *   crashed stops gating once its lease runs out, and a later `shem deploy` clears a stale one; or
 * - the reader's protocol is past the one the environment was last moved to (`moved`): code of a new protocol deployed
 *   without the move (a bare `golem deploy`) refuses until a `shem deploy` has moved every agent and says so.
 * An empty text, `golem.yaml`'s default `"{}"` (applied while the secret has no value), or a text that does not parse,
 * is no gate. (The secret itself is never absent to a reader: every Shem agent requires it, and Golem fails every
 * invocation of an agent whose required secret has no value, which the manifest's default prevents.)
 */

/** The environment secret's path (its agent config key): one per environment, shared by every Shem component in it. */
export const DEPLOY_SECRET = "shemDeploy"
/** What the secret holds. `since`: when the deploy set the gate; `renewed`: its lease's last renewal; `lease`: how long
 *  past `renewed` it holds, ms; `retryAfter`: the seconds a refused caller is asked to wait; `moved`: what readers are
 *  admitted, a reader of protocol p only while p <= moved (decision 674: a crossing shuts the gate with it one below
 *  the target's protocol and lifts it to that protocol once its move has finished); `deployments`: the deploy's record
 *  of each deployment's Shem protocol, by revision, which only the deploy and the rollback read; `kept` (decision 677):
 *  by component id, the revisions of the agents the last move left off its target (queued mid-invocation, failed or
 *  held), each of which a reader of that component and revision is admitted past `moved` with, once no lease is live,
 *  so that an agent left above the target by a rollback finishes its invocation on its own code and then takes its
 *  update. Every field optional: the deploy writes `{ moved, kept, deployments }` to lift the gate; a shut carries no
 *  `kept`. */
export interface Gate {
  readonly since?: number
  readonly renewed?: number
  readonly lease?: number
  readonly retryAfter?: number
  readonly moved?: number
  readonly deployments?: Readonly<Record<string, number>>
  readonly kept?: Readonly<Record<string, ReadonlyArray<number>>>
}
/** Who reads the gate: its component's id and its revision (`GOLEM_COMPONENT_ID`, `GOLEM_COMPONENT_REVISION`), which
 *  `kept` admits past `moved`. */
export interface GateReader {
  readonly component: string | undefined
  readonly revision: number | undefined
}
/** A read of the gate at `now`: open, or shut until `until` (for a reader that waits, a waker or a timer agent, the
 *  time to look again), asking refused callers to wait `retryAfter` seconds. `why`: `deploying` (a live lease) or
 *  `unmoved` (the reader's protocol past `moved`). */
export type GateRead =
  | { readonly gated: false; readonly note?: string; readonly kept?: true }
  | { readonly gated: true; readonly why: "deploying" | "unmoved"; readonly until: number; readonly retryAfter: number }
/** How soon a reader that waits on a gate with no lease end (`unmoved`) looks again, and the most it waits between
 *  looks on a live lease: a lifted gate is seen within it. */
export const GATE_RECHECK = 2_000
/** The seconds a refused caller is asked to wait when the secret names none. */
export const GATE_RETRY_AFTER = 30

const num = (x: unknown): number | undefined => typeof x === "number" && Number.isFinite(x) ? x : undefined
/** Whether the gate's `kept` lists the reader's component and revision. */
const keptFor = (kept: unknown, reader: GateReader | undefined): boolean => {
  if (reader?.component === undefined || reader.revision === undefined || kept === null || typeof kept !== "object" || Array.isArray(kept)) return false
  const revisions: unknown = (kept as Record<string, unknown>)[reader.component]
  return Array.isArray(revisions) && revisions.some((r) => num(r) === reader.revision)
}
/** The gate the secret's text says, at `now`, for a reader of Shem protocol `protocol` (`reader`, its component and
 *  revision: admitted past `moved` when `kept` lists them, `kept: true`). */
export const gateOf = (text: string | undefined, now: number, protocol: number, reader?: GateReader): GateRead => {
  if (text === undefined || text.trim() === "") return { gated: false }
  let g: Gate
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return { gated: false, note: "the gate's secret is not a JSON object: no gate" }
    g = parsed as Gate
  } catch { return { gated: false, note: "the gate's secret is not JSON: no gate" } }
  const renewed = num(g.renewed), lease = num(g.lease), moved = num(g.moved)
  const retryAfter = Math.max(1, Math.ceil(num(g.retryAfter) ?? GATE_RETRY_AFTER))
  if (renewed !== undefined && lease !== undefined && now < renewed + lease) return { gated: true, why: "deploying", until: renewed + lease, retryAfter }
  if (moved !== undefined && protocol > moved) return keptFor(g.kept, reader) ? { gated: false, kept: true } : { gated: true, why: "unmoved", until: now + GATE_RECHECK, retryAfter }
  return { gated: false }
}
/** The secret's text for a gate. */
export const gateText = (g: Gate): string => JSON.stringify(g)
