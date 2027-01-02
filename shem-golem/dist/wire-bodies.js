/**
 * The envelope of every Shem-to-Shem call on Golem (decision 566, the coordinator's ruling): each method of Shem's
 * agents that Shem itself calls takes one stable input, `{ p, body }`, Shem's Golem protocol and a JSON body that Shem
 * decodes with the Schema kept here, never Golem. Golem checks a call's input against the callee's declared method
 * types before any Shem code runs, so a callee whose fields differ from its caller's could not refuse it by name: it
 * got Golem's `Invalid input` (D's first full run, an old agent's inbox `push`). With the envelope the shape Golem
 * checks never changes. The callee checks `p` before decoding and refuses a mismatch, naming it; a body that does not
 * decode at the same `p` is its own named refusal (a bug, never silent); either way the caller's call fails with a
 * typed error (`ShemProtocolRefused` in src/shem-golem.ts) and no agent fails.
 *
 * This file imports only `effect`, so that scripts/wire-shapes.mjs (test.sh's setup part) reads it with Node alone:
 * it keeps a snapshot of each body's shape keyed by the protocol (scripts/wire-shapes.json), and fails when a body
 * changes without a bump of `PROTOCOL`.
 */
import { Schema } from "effect";
/**
 * TEST ONLY: how far below the current protocol this build speaks. 0 in every normal build; scripts/old-revision/
 * apply-skew.sh sets it to 1 in a copy of the app, for the old part's skew check (a build of this Shem at the
 * previous protocol, whose agents the current one refuses until the deploy's move reaches them).
 * scripts/wire-shapes.mjs, in the setup part, fails a tree where it is not 0, so no normal build has it.
 */
export const TEST_ONLY_PROTOCOL_SKEW = 0;
/**
 * Shem's Golem protocol: the version of what Shem's agents send each other, raised whenever it changes. 3 was
 * 43f02350's index on an inbox's `push` (`i`), 4 ticket 32's `holder` on the inboxes' and input agents' methods (both
 * made without a bump at the time, decision 566), 5 the envelope itself, 6 decision 591's pools: an inbox's
 * methods carry the slot they address (`slot`), and an inbox claims one (`claim`), and 7 decision 776's lease read as
 * the writer's (`lease`'s `writer`, made without a bump in ticket 144 (b), 16337004, and bumped after), and 8 ticket 118's
 * table: an outside caller's invoke inside `deliver` marked `keyed` (its retention), held by the actor's host's table,
 * not by its reply-to's `outside` (decision 806), and 9 the table's bounds:
 * an actor's call of another actor's carries its `scope` and first send (`sent`), entering the callee's table (decision
 * 807), and 10 ticket 145's wake of a function's worker through the sender (`complete`); 11 a function's
 * table: an actor's function call carries its `scope` and first send too (decision 815); and 12 ticket 111's input
 * bound: a sender's `~inwait` to an actor, an inbox's `applied`, an input slot's `inTaken` and `inRead`'s `taken`;
 * and 13 ticket 163's slow polls: a router hands each to its sender at once (`keepSlow`), never keeping it;
 * and 14 ticket 146's mid-call bound for an actor's call of a function: a worker's `wBeat` to its claim slot;
 * and 15 ticket 489's callee defect: a callee whose turn crashed answers its declared error, `Refused`, its text the
 * defect marked (`DEFECT_MARKER`), which its caller hears typed, the callee not failed.
 * The wires a helper sends an actor inside
 * `deliver` (a waker's `~tick`, an inbox's `~room`, a wire due later, `~later`, a cancel's `~cancelBy`) carry it too
 * (decision 409's extension 9, as Cluster's `PROTOCOL`).
 */
export const PROTOCOL = 15 - TEST_ONLY_PROTOCOL_SKEW;
/**
 * The input every enveloped method declares to Golem (decision 569, the coordinator's ruling): the protocol, the body,
 * and `refuseTo`, where a refusal of a call that someone waits for is told ("" for none): the call's origin, the agent
 * that waits for its answer (a router's, ShemCall's or a worker's call's inbox, or a calling actor's agent), as a
 * `RefuseTo` in JSON. Invariant: `refuseTo` is a pure function of the wire the body carries (src/refuse-to.ts,
 * decision 581), derived again at every hop, a sender's relay included: for every wire that carries a call someone
 * waits for, the origin its `replyTo` and `handle` name; for a wire no one waits for (a tell, `init`, an `element`, an
 * `end`, a `~` control wire), "". FROZEN for every protocol, with
 * `RefuseTo` and `RefusedNotice`: a callee of any protocol must read them, so scripts/wire-shapes.mjs fails a change
 * to any of them even with a bump of `PROTOCOL`.
 */
export const Envelope = { p: Schema.Number, body: Schema.String, refuseTo: Schema.String };
/** FROZEN: a refused call's origin (`kind` "inbox": an inbox type, `id` its handle; "actor": an actor's agent type,
 *  `id` its key), and the call there (`callId`: JSON the origin reads, its handle and what it waits by). */
export const RefuseTo = Schema.Struct({ type: Schema.String, kind: Schema.Literals(["inbox", "actor"]), id: Schema.String, callId: Schema.String });
/** FROZEN: the one method of every protocol, `refused`, on every Shem agent type that can be a call's origin (each
 *  actor's agent and each inbox type): a callee of another protocol tells the origin that it refused the call, why. */
export const RefusedNotice = { callId: Schema.String, text: Schema.String };
/** The frozen shapes, kept by scripts/wire-shapes.mjs whatever the protocol. */
export const frozenShapes = () => ({
    envelope: shapeOf(Schema.Struct(Envelope).ast),
    refuseTo: shapeOf(RefuseTo.ast),
    refused: shapeOf(Schema.Struct(RefusedNotice).ast),
    refusal: shapeOf(Refused.ast)
});
/** What a callee answers when it refuses a call, its declared error: why, naming the protocols or the body. FROZEN. */
export const Refused = Schema.Struct({ refused: Schema.String });
/**
 * What a callee answers when its turn crashed (ticket 489 part 2b, decision 1082; protocol 15): its declared error
 * still `Refused`, frozen, so the method's type is unchanged (a union of the two is refused by Golem's codec, and any
 * other type would change the frozen one), the text this marker, then the defect. Read back by `readRefused`.
 * Never a refusal's: every reason `refuse` is given begins with an agent type's name, an identifier, which no "!"
 * begins (scripts/refusal-text-gate.mjs), and `refusedText` prefixes one that would. Never heard by a caller of
 * another protocol, for whom a refusal is `ran: false`, safe to make again (core's retry law): a callee checks the
 * caller's `p` before its handler runs (`unwrapped`), so a defect is only ever answered to a caller at its own.
 */
export const DEFECT_MARKER = "!shem-callee-defect: ";
/** A refusal's text as answered: a reason that begins with `DEFECT_MARKER` is prefixed, so it is read as a refusal. */
export const refusedText = (reason) => reason.startsWith(DEFECT_MARKER) ? `(a refusal) ${reason}` : reason;
/** A crashed turn's text as answered: the defect, marked. */
export const defectText = (defect) => `${DEFECT_MARKER}${defect}`;
/** What a `Refused`'s text says: a refusal, or a callee's crashed turn (`DEFECT_MARKER`). */
export const readRefused = (text) => text.startsWith(DEFECT_MARKER) ? { defect: text.slice(DEFECT_MARKER.length) } : { refused: text };
/** A call's slot in a pool inbox (decision 591): its index, its generation, and the call's handle. A method given one
 *  acts on that slot only if its generation and handle are the slot's now, and is refused by name otherwise; one given
 *  none acts on the agent's own state (a record's). */
export const SlotAt = Schema.Struct({ inc: Schema.String, i: Schema.Number, gen: Schema.Number, handle: Schema.String });
const slot = Schema.optional(SlotAt);
/** Each enveloped method's body, by the role of its agent type (`actor`: every actor's agent; `inbox`: each
 *  component's inbox type; `fn`, `input`: a function call's worker and input agent; the others, the helper of that
 *  name). */
export const BODIES = {
    actor: {
        deliver: { wire: Schema.String },
        exists: {},
        look: { handle: Schema.String, from: Schema.Number, method: Schema.String, reader: Schema.String },
        touch: {},
        inspect: {},
        timed: {},
        cancelTimer: { timer: Schema.String, method: Schema.String }
    },
    inbox: {
        push: { value: Schema.String, i: Schema.Number, holder: Schema.String, slot },
        read: { from: Schema.Number, slot },
        poll: { from: Schema.Number, actor: Schema.String, key: Schema.String, router: Schema.String, touch: Schema.optional(Schema.Boolean), read: Schema.optional(Schema.Number), readChars: Schema.optional(Schema.Number), holder: Schema.String, failed: Schema.optional(Schema.Number), slot },
        take: { from: Schema.Number, read: Schema.Number, readChars: Schema.Number, touch: Schema.optional(Schema.Boolean), actor: Schema.optional(Schema.String), key: Schema.optional(Schema.String), holder: Schema.String, slot },
        waitRoom: { call: Schema.optional(Schema.String), wake: Schema.String, n: Schema.Number, chars: Schema.Number, count: Schema.Number, size: Schema.Number, now: Schema.optional(Schema.Boolean), holder: Schema.String, slot },
        open: { reader: Schema.String, holder: Schema.String, slot },
        close: { holder: Schema.String, slot, unsent: Schema.optional(Schema.Boolean) },
        letGo: { holder: Schema.String, gone: Schema.Boolean, slot },
        lease: { holder: Schema.String, writer: Schema.optional(Schema.Boolean), slot },
        pushAll: { values: Schema.Array(Schema.String), at: Schema.Array(Schema.Number), holder: Schema.String, slot },
        // (an actor's answer to its caller's `~inwait`: it has applied `n` of the caller's elements, ticket 111)
        applied: { s: Schema.String, n: Schema.Number, holder: Schema.String, slot },
        fence: { as: Schema.Literals(["begin", "refuse", "look"]), slot },
        cancelBy: { promise: Schema.String, holder: Schema.String, slot },
        cancelCall: { holder: Schema.String, slot },
        keep: { actor: Schema.String, key: Schema.String, method: Schema.String, retention: Schema.Number, holder: Schema.String },
        unsent: { holder: Schema.String },
        finish: { value: Schema.String, holder: Schema.String, slot },
        admit: { from: Schema.Number, actor: Schema.String, method: Schema.String, reader: Schema.String, holder: Schema.String },
        attach: { from: Schema.Number, holder: Schema.String },
        peek: { holder: Schema.String },
        leave: { holder: Schema.String },
        expire: { holder: Schema.String },
        attached: { holder: Schema.String, router: Schema.String },
        claim: { handle: Schema.String, reader: Schema.String, holder: Schema.String, input: Schema.optional(Schema.Boolean) },
        // (a function call's input, a slot of its own (decision 591, F2): its starter pushes and releases, its worker reads
        // and closes)
        inPush: { value: Schema.String, holder: Schema.String, slot: SlotAt },
        // (`taken`: what its run has taken so far, ticket 111's input bound, which its starter reads, `inTaken`)
        inRead: { from: Schema.Number, taken: Schema.optional(Schema.Number), holder: Schema.String, slot: SlotAt },
        inTaken: { holder: Schema.String, slot: SlotAt },
        inClose: { holder: Schema.String, starter: Schema.String, slot: SlotAt },
        inRelease: { holder: Schema.String, unsent: Schema.optional(Schema.Boolean), slot: SlotAt },
        // (a worker pool's claim agent, decision 598)
        wClaim: { handle: Schema.String, name: Schema.String, kind: Schema.Literals(["actor", "function"]), replyTo: Schema.String },
        wBegin: { inc: Schema.String, i: Schema.Number, gen: Schema.Number, winc: Schema.String, handle: Schema.String },
        wDone: { inc: Schema.String, i: Schema.Number, gen: Schema.Number, handle: Schema.String },
        wUnsent: { inc: Schema.String, i: Schema.Number, gen: Schema.Number, handle: Schema.String },
        wSeen: { i: Schema.Number, winc: Schema.String },
        // (a worker's sign of life while it runs an actor's call, ticket 146: its slot and the slot's generation only, the
        // least that names the call there; the claim judges its freshness by its own clock)
        wBeat: { i: Schema.Number, gen: Schema.Number },
        wWatch: {}
    },
    reaper: {
        reap: { names: Schema.Array(Schema.String), attempt: Schema.Number },
        revision: {},
        pool: {}
    },
    sender: {
        ready: {},
        deliver: { actor: Schema.String, key: Schema.String, wire: Schema.String },
        complete: { promise: Schema.String, value: Schema.String },
        keep: { text: Schema.String },
        keepSlow: { who: Schema.String, ms: Schema.Number },
        run: { handle: Schema.String, wire: Schema.String },
        create: { actor: Schema.String, key: Schema.String, bound: Schema.Number },
        makeInbox: { type: Schema.String, handle: Schema.String, bound: Schema.Number }
    },
    waker: {
        wake: { actor: Schema.String, key: Schema.String, at: Schema.Number },
        expireAt: { at: Schema.Number, handle: Schema.String, holder: Schema.String }
    },
    creator: {
        create: { actor: Schema.String, key: Schema.String },
        makeInbox: { type: Schema.String, handle: Schema.String }
    },
    fn: {
        run: { wire: Schema.String },
        arm: { at: Schema.Number, wire: Schema.String },
        cancelTimed: { name: Schema.String, handle: Schema.String },
        timedLook: {}
    },
    log: {
        record: { at: Schema.Number, agent: Schema.String, text: Schema.String },
        recent: {}
    }
};
/** The methods of the same agent types that keep their typed inputs, and why: none is called by Shem's agents, only by
 *  tests through the CLI (and two by a deploy's drain, which reads them on either protocol), so no Shem version skew
 *  can refuse them. */
export const TYPED = {
    actor: { waiting: "for tests: the wires that wait, read by scripts through the CLI" },
    inbox: { workers: "for tests: a worker pool's claim agent's slots, read by scripts; and by a deploy's drain (deploy.mjs, decision 670), typed so that it reads an agent of either protocol", slots: "for tests: a pool inbox's slots, read by scripts; and by a deploy's drain (deploy.mjs, decision 670), typed so that it reads an agent of either protocol", stale: "for tests: the writes a pool inbox refused as addressed to an earlier call of a slot, read by scripts", held: "for tests: what a call's caller has read, read by scripts", hold: "for tests, traced: holds the inbox's invocations, triggered by scripts", timeUp: "for tests, traced: a fenced call's time up now, triggered by scripts", drop: "for tests: a call's slot freed under it, scripts/fn-cancel.mjs's input-read-failed", lapse: "for tests, traced: a record's readers taken as lapsed, asked by scripts" },
    reaper: { probe: "for tests, traced: whether an actor's agent exists before and after an init, asked by scripts", gate: "for a deploy (deploy.mjs, decision 670): the revision's protocol and the gate's secret, read before the deploy on whichever protocol the deployment speaks" },
    log: { keyProbe: "for tests, traced: draws fresh keys, triggered by scripts", keyBump: "for tests, traced: counts bumps outside the agent's state, asked by scripts", closingProbe: "for tests: a closing call that fails, asked by scripts", recentJson: "for tests: the log as JSON, read by scripts through the CLI", probed: "for tests: the keys keyProbe kept, read by scripts" }
};
/** The methods fixed for every protocol, typed, neither enveloped nor for tests (decision 569). */
export const FIXED = {
    actor: { refused: "a callee of another protocol tells this actor that it refused a call this actor waits for" },
    inbox: { refused: "a callee of another protocol tells this inbox that it refused the call whose end it waits for" }
};
/** A schema's shape, written out canonically (field names sorted), for the snapshot. */
export const shapeOf = (ast) => {
    switch (ast._tag) {
        case "Objects": {
            const ps = [...ast.propertySignatures].sort((a, b) => String(a.name) < String(b.name) ? -1 : 1);
            return `{ ${ps.map((p) => `${String(p.name)}${p.type.context?.isOptional ? "?" : ""}: ${shapeOf(p.type)}`).join(", ")} }`;
        }
        case "Arrays": return `Array<${ast.rest.map(shapeOf).join(" | ")}>${ast.elements.length > 0 ? `[${ast.elements.map(shapeOf).join(", ")}]` : ""}`;
        case "Union": return ast.types.map(shapeOf).join(" | ");
        case "Literal": return JSON.stringify(ast.literal);
        default: return ast._tag;
    }
};
/** Every body's shape, `role.method`. */
export const shapes = () => Object.fromEntries(Object.entries(BODIES).flatMap(([role, ms]) => Object.entries(ms).map(([m, fields]) => [`${role}.${m}`, shapeOf(Schema.Struct(fields).ast)])));
