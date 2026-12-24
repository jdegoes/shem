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
export const DEPLOY_SECRET = "shemDeploy";
/** How soon a reader that waits on a gate with no lease end (`unmoved`) looks again, and the most it waits between
 *  looks on a live lease: a lifted gate is seen within it. */
export const GATE_RECHECK = 2_000;
/** The seconds a refused caller is asked to wait when the secret names none. */
export const GATE_RETRY_AFTER = 30;
const num = (x) => typeof x === "number" && Number.isFinite(x) ? x : undefined;
/** Whether the gate's `kept` lists the reader's component and revision. */
const keptFor = (kept, reader) => {
    if (reader?.component === undefined || reader.revision === undefined || kept === null || typeof kept !== "object" || Array.isArray(kept))
        return false;
    const revisions = kept[reader.component];
    return Array.isArray(revisions) && revisions.some((r) => num(r) === reader.revision);
};
/** The gate the secret's text says, at `now`, for a reader of Shem protocol `protocol` (`reader`, its component and
 *  revision: admitted past `moved` when `kept` lists them, `kept: true`). */
export const gateOf = (text, now, protocol, reader) => {
    if (text === undefined || text.trim() === "")
        return { gated: false };
    let g;
    try {
        const parsed = JSON.parse(text);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
            return { gated: false, note: "the gate's secret is not a JSON object: no gate" };
        g = parsed;
    }
    catch {
        return { gated: false, note: "the gate's secret is not JSON: no gate" };
    }
    const renewed = num(g.renewed), lease = num(g.lease), moved = num(g.moved);
    const retryAfter = Math.max(1, Math.ceil(num(g.retryAfter) ?? GATE_RETRY_AFTER));
    if (renewed !== undefined && lease !== undefined && now < renewed + lease)
        return { gated: true, why: "deploying", until: renewed + lease, retryAfter };
    if (moved !== undefined && protocol > moved)
        return keptFor(g.kept, reader) ? { gated: false, kept: true } : { gated: true, why: "unmoved", until: now + GATE_RECHECK, retryAfter };
    return { gated: false };
};
/** The secret's text for a gate. */
export const gateText = (g) => JSON.stringify(g);
