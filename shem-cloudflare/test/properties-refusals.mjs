// Property suite: a storage write refused, on the Cloudflare provider under Miniflare (pass 108; the Cloudflare half of
// code/shem/test/properties/limits.ts's stores, over code/shem/test/properties/restarts.ts's programs, copied as
// test/properties-crashes.mjs copies them). Each Durable Object's storage is held to test/limits-shim.mjs's limits,
// and the test Worker counts the objects' writes of one kind (a put, a delete, an alarm set): the
// k-th of that kind throws a RangeError, as the platform's storage does when a write is over its limits (or busy):
// once, or every write of that kind until the test lifts the refusal 300 ms later. k is drawn over the writes of that
// kind a run without refusals makes until it settles, so refusals fall inside deliveries, alarms and outbox sends.
//
// Checks, after pass 107's invariant: a program whose kick answered, and every program a refusal could not touch, is
// heard ended exactly as the interpreter's end, and the Sink holds its tells once each; a program whose kick a refusal broke
// may have run or not, once at most; nothing stays open once A's root interrupts what it holds; and the actors
// recover: everything settles once the store takes writes again.
//
// Generation (decision 289): the dimensions are the storage backend (KV- or SQLite-backed limits), the kind of write
// refused (a put, a delete, an alarm set, and, pass 110, a creation's record), how (once, until lifted), and where (a
// write drawn as above, or the kind's first, pass 110); every combination is run, each with generated programs (the representative),
// and the coverage of the shapes, and of the refusals that really fell, is reported (a shape never generated, or a
// refusal that never fell, fails the file). Environment: SHEM_PROPERTY_SEED, SHEM_PROPERTY_DEBUG, and SHEM_PROPERTY_CASE
// (a counterexample's JSON, as printed: that one case is run, its refusal drawn as the property draws it, and nothing else).
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"
// (requests over connections kept open: Miniflare's dispatchFetch closes each, and its polls used up the ports)
import { send } from "./send.mjs"

// ---------------------------------------------------------------- the actors (restarts.ts's; stringified into the Worker's source)

const makeDefinitions = (Schema, Actor, Call, Method, Fn, Timer, Effect, Layer, Cause, Exit, Option) => {
  const StepS = Schema.Struct({ t: Schema.String, x: Schema.Number, xs: Schema.Array(Schema.Number) });
  const ProgS = Schema.Struct({ n: Schema.Number, steps: Schema.Array(StepS) });
  const F = Fn.define("rsf", { argument: { x: Schema.Number }, result: Schema.Number, error: Schema.String });
  const Double = Fn.define("rsdbl", { argument: { x: Schema.Number }, result: Schema.Number });
  const Negate = Fn.define("rsneg", { argument: { x: Schema.Number }, result: Schema.Number });
  const Kid = Actor.define("rskid", { make: { start: Schema.Number }, methods: { value: { result: Schema.Number } } });
  const Sink = Actor.define("rssink", { methods: { note: { argument: { s: Schema.String } }, log: { result: Schema.Array(Schema.String) } } });
  const B = Actor.define("rsb", {
    make: { k: Schema.String },
    methods: {
      note: { argument: { s: Schema.String } },
      read: { result: Schema.String },
      work: { argument: { x: Schema.Number }, result: Schema.Number, error: Schema.String }
    }
  });
  const A = Actor.define("rsa", {
    methods: {
      go: { argument: ProgS, result: Schema.String, error: Schema.String },
      status: { result: Schema.Struct({ endLog: Schema.Number, open: Schema.Number }) },
      stopAll: { result: Schema.Number },
      log: { result: Schema.Array(Schema.String) }
    }
  });
  const fOf = (x) => x % 5 === 4 ? `ef${x}` : x % 7 === 6 ? "i" : `${2 * x + 1}`;
  const outcome = (exit) => Exit.isSuccess(exit) ? exit.value === void 0 ? "u" : String(exit.value) : Exit.hasInterrupts(exit) ? "i" : `e${String(Option.getOrUndefined(Exit.findErrorOption(exit)))}`;
  const Logged = Schema.Struct({ seen: Schema.Array(Schema.String), log: Schema.Array(Schema.String) });
  const noted = ({ state, argument, caller }) => state.seen.includes(caller.id) ? [] : { state: { seen: [...state.seen, caller.id], log: [...state.log, argument.s] } };
  const sink = Actor.implement(Sink)({
    state: Logged,
    on: { start: () => ({ state: { seen: [], log: [] } }) },
    methods: { note: noted, log: ({ state, succeed }) => [succeed(state.log)] }
  });
  const kid = Actor.implement(Kid)({ state: Schema.Number, on: { start: ({ argument: { start } }) => ({ state: start }) }, methods: { value: ({ state, succeed }) => [succeed(state * 10)] } });
  const b = Actor.implement(B)({
    state: Logged,
    on: { start: () => ({ state: { seen: [], log: [] } }) },
    methods: {
      note: noted,
      read: ({ state, succeed }) => [succeed(state.log.join(","))],
      work: Method.implement(B.methods.work)({
        state: Schema.Struct({ x: Schema.Number, r: Schema.Number }),
        calls: { f: Call.one(F), z: Call.one(Timer.Sleep) },
        on: {
          start: ({ argument, request }) => ({ state: { x: argument.x, r: 0 }, do: [request.f({ x: argument.x })] }),
          response: {
            f: ({ state, response, request, fail }) => Exit.isSuccess(response) ? { state: { x: state.x, r: response.value }, do: [request.z({ millis: state.x % 4 })] } : [fail(`bw${state.x}`)],
            z: ({ state, succeed }) => [succeed(state.r)]
          }
        }
      })
    }
  });
  const GoState = Schema.Struct({ n: Schema.Number, steps: Schema.Array(StepS), pc: Schema.Number, log: Schema.Array(Schema.String), got: Schema.Array(Schema.String), pending: Schema.Number });
  const NEVER = 1e9;
  const proceed = (ctx, st0, entries, first = []) => {
    const st = { ...st0, log: [...st0.log, ...entries] };
    const out = [...first];
    const bId = Actor.idFor(B)({ k: String(st.n) });
    const tell = (s) => ctx.trigger.note({ s }, Actor.idFor(Sink)());
    while (st.pc < st.steps.length) {
      const s = st.steps[st.pc];
      st.pc++;
      switch (s.t) {
        case "fn":
          out.push(ctx.request.f({ x: s.x }));
          return { state: st, do: out };
        case "sleep":
          out.push(ctx.request.z({ millis: s.x }));
          return { state: st, do: out };
        case "work":
          out.push(ctx.request.w({ x: s.x }, bId));
          return { state: st, do: out };
        case "note":
          out.push(ctx.request.nt({ s: `s${s.x}` }, bId));
          return { state: st, do: out };
        case "read":
          out.push(ctx.request.r(void 0, bId));
          return { state: st, do: out };
        case "mode":
          out.push(s.x % 2 === 0 ? ctx.enter("dbl", { x: s.x }) : ctx.enter("neg", { x: s.x }));
          return { state: st, do: out };
        case "many": {
          if (s.xs.length === 0) {
            st.log = [...st.log, "M:"];
            continue;
          }
          for (const x of s.xs) out.push(ctx.request.many({ x }));
          st.pending = s.xs.length;
          st.got = [];
          return { state: st, do: out };
        }
        case "spawn":
          out.push(ctx.request.mk({ start: s.x }));
          return { state: st, do: out };
        case "cancel":
          out.push(ctx.request.l({ millis: NEVER }), ctx.request.cf({ x: s.x }));
          return { state: st, do: out };
        case "tell":
          out.push(tell(`${st.n}:t${s.x}`));
          continue;
        case "crash":
          throw new Error("planned crash");
        case "fail":
          out.push(ctx.fail(`${st.n}|${st.log.join(" ")}`));
          return { state: st, do: out };
        case "hold":
          out.push(tell(`${st.n}:held:${st.log.join(" ")}`), ctx.request.z({ millis: NEVER }));
          return { state: st, do: out };
      }
    }
    out.push(ctx.succeed(`${st.n}|${st.log.join(" ")}`));
    return { state: st, do: out };
  };
  const go = Method.implement(A.methods.go)({
    state: GoState,
    calls: { f: Call.one(F), z: Call.one(Timer.Sleep), w: Call.one(B.methods.work), nt: Call.one(B.methods.note), r: Call.one(B.methods.read), many: Call.many(F), mk: Call.one(Actor.create(Kid)), kv: Call.one(Kid.methods.value), l: Call.one(Timer.Sleep), cf: Call.one(F), note: Call.one(Sink.methods.note) },
    modes: { dbl: Double, neg: Negate },
    on: {
      start: (ctx) => proceed(ctx, { n: ctx.argument.n, steps: ctx.argument.steps, pc: 0, log: [], got: [], pending: 0 }, []),
      response: {
        f: (ctx) => proceed(ctx, ctx.state, [`f:${outcome(ctx.response)}`]),
        z: (ctx) => proceed(ctx, ctx.state, ["z"]),
        w: (ctx) => proceed(ctx, ctx.state, [`w:${outcome(ctx.response)}`]),
        nt: (ctx) => proceed(ctx, ctx.state, [`n:${outcome(ctx.response)}`]),
        r: (ctx) => proceed(ctx, ctx.state, [`r:${outcome(ctx.response)}`]),
        dbl: (ctx) => proceed(ctx, ctx.state, [`m:${outcome(ctx.response)}`]),
        neg: (ctx) => proceed(ctx, ctx.state, [`m:${outcome(ctx.response)}`]),
        many: (ctx) => {
          const st = ctx.state;
          const got = [...st.got, outcome(ctx.response)];
          if (st.pending > 1) return { state: { ...st, got, pending: st.pending - 1 } };
          return proceed(ctx, { ...st, got: [], pending: 0 }, [`M:${[...got].sort().join(",")}`]);
        },
        mk: (ctx) => Exit.isSuccess(ctx.response) ? [ctx.request.kv(void 0, ctx.response.value)] : proceed(ctx, ctx.state, [`k:${outcome(ctx.response)}`]),
        kv: (ctx) => proceed(ctx, ctx.state, [`k:${outcome(ctx.response)}`]),
        // (the long timer is interrupted by its parent, which then hears nothing of it: heard, it is logged as `L`)
        l: (ctx) => ({ state: { ...ctx.state, log: [...ctx.state.log, `L:${outcome(ctx.response)}`] } }),
        cf: (ctx) => proceed(ctx, ctx.state, [`c:${outcome(ctx.response)}`], ctx.calls.l ? [ctx.interrupt(ctx.calls.l)] : [])
      }
    }
  });
  const a = Actor.implement(A)({
    state: Schema.Struct({ endLog: Schema.Array(Schema.String) }),
    methods: {
      go,
      status: ({ state, serving, succeed }) => [succeed({ endLog: state.endLog.length, open: Object.keys(serving.go).length })],
      stopAll: ({ serving, interrupt, succeed }) => [...Object.values(serving.go).map((h) => interrupt(h)), succeed(Object.keys(serving.go).length)],
      log: ({ state, succeed }) => [succeed(state.endLog)]
    },
    on: { start: () => ({ state: { endLog: [] } }), ended: { go: ({ state, outcome: o }) => ({ state: { endLog: [...state.endLog, outcome(o)] } }) } }
  });
  const functions = Layer.mergeAll(
    Fn.implement(F)(({ x }) => x % 5 === 4 ? Effect.fail(`f${x}`) : x % 7 === 6 ? Effect.die(new Error("planned defect")) : Effect.as(Effect.sleep(`${x % 3 * 2} millis`), 2 * x + 1)),
    Fn.implement(Double)(({ x }) => Effect.succeed(2 * x)),
    Fn.implement(Negate)(({ x }) => Effect.succeed(-x))
  );
  // (a program starts by a triggered request from Starter, kept in Starter's outbox once its call answers: a cut of A
  // later breaks no caller's wait)
  const Starter = Actor.define("rsstart", { methods: { kick: { argument: ProgS } } })
  const starter = Actor.implement(Starter)({ calls: { go: Call.one(A.methods.go) }, methods: { kick: ({ argument, trigger }) => [trigger.go(argument, Actor.idFor(A)())] } })
  return { a, b, sink, kid, starter, functions }
}
/** The refusal: a count of the objects' writes of the planned kind (module-wide); the k-th throws, once or until lifted. */
const cutSource = `
const plan = { limit: Infinity, kind: "put", once: true, refusing: false, writes: 0, cuts: [] }
const counted = (storage, state, name, calls, inTxn = false) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put" || k === "delete" || k === "deleteAll" || k === "setAlarm" || k === "deleteAlarm") return (...args) => {
    const kind = inTxn && k === "put" ? "transaction put" : k === "deleteAll" ? "delete" : k === "deleteAlarm" ? "setAlarm" : k
    // (a creation's record, "created", is a put, and a kind of its own too, pass 110; since ticket 65 one put of an
    // object, "created" with "createdAt")
    const creation = k === "put" && (args[0] === "created" || (typeof args[0] === "object" && args[0] !== null && !Array.isArray(args[0]) && Object.hasOwn(args[0], "created")))
    if (kind === plan.kind || (plan.kind === "creation put" && creation)) {
      plan.writes++
      if (plan.writes === plan.limit || (plan.refusing && !plan.once)) {
        plan.refusing = true
        const key = typeof args[0] === "string" ? args[0] : Array.isArray(args[0]) ? args[0].join(",") : typeof args[0] === "number" ? "alarm" : Object.keys(args[0] ?? {}).join(",")
        if (plan.cuts.length < 20) plan.cuts.push({ at: plan.writes, op: kind, name: name(), key: key.slice(0, 120), calls: calls() })
        throw new RangeError("the storage refused the write (planned)")
      }
    }
    return v.apply(t, args)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(counted(txn, state, name, calls, true)), ...r)
  return v.bind(t)
} })
`
const dir = tempDir(join(tmpdir(), "shem-cf-crashes-"))
const workerOutOf = (variant) => join(dir, `worker-${variant}.mjs`)
const workerSource = [
  `import { Effect, Exit, Layer, Option, Schema } from "effect"`,
  `import { Actor, Fn, Timer, Call, Method } from "shem"`,
  `import { host } from "./shem-cloudflare.js"`,
  `import { limitedStorage } from ${JSON.stringify(new URL("./limits-shim.mjs", import.meta.url).pathname)}`,
  `const { a, b, sink, kid, starter, functions } = (${makeDefinitions.toString()})(Schema, Actor, Call, Method, Fn, Timer, Effect, Layer, undefined, Exit, Option)`,
  `const hosted = host({ actors: [a, b, sink, kid, starter], functions })`,
  cutSource,
  `export class ShemActor extends hosted.ShemActor {
  constructor(state, env) {
    const self = { name: "?", actor: undefined }
    super(new Proxy(state, { get: (t, k) => k === "storage" ? counted(limitedStorage(t.storage, __VARIANT__), t, () => self.name, () => self.actor?.calls?.size ?? 0) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env)
    self.actor = this
    this.self = self
  }
  async fetch(request) { try { const b = await request.clone().json(); if (typeof b?.name === "string") this.self.name = b.name } catch {} return super.fetch(request) }
}
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    if (path === "/plan") { const { limit, kind, once, keep, lift } = await request.json(); if (lift) { plan.refusing = false; plan.limit = Infinity; return new Response("ok") } plan.limit = limit ?? Infinity; if (kind) plan.kind = kind; plan.once = once !== false; plan.refusing = false; if (!keep) { plan.writes = 0; plan.cuts = [] } return new Response("ok") }
    if (path === "/count") return new Response(JSON.stringify({ writes: plan.writes, cuts: plan.cuts }))
    return hosted.worker.fetch(request, env)
  }
}`
].join("\n")
for (const variant of ["kv", "sqlite"]) await build({
  stdin: { contents: workerSource, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022", outfile: workerOutOf(variant), external: ["cloudflare:*"], logLevel: "error",
  define: { __VARIANT__: JSON.stringify(variant) }
})

// ---------------------------------------------------------------- the reference interpreter (restarts.ts's)

const fOf = (x) => x % 5 === 4 ? `ef${x}` : x % 7 === 6 ? "i" : `${2 * x + 1}`
const reference = (progs) => {
  const endLog = [], sink2 = [];
  let holds = 0;
  for (const p of progs) {
    const log = [], blog = [];
    let turn = [];
    const commit = () => {
      sink2.push(...turn);
      turn = [];
    };
    let ended = false;
    for (const s of p.steps) {
      if (s.t !== "tell" && s.t !== "crash" && !(s.t === "many" && s.xs.length === 0)) commit();
      switch (s.t) {
        case "fn":
          log.push(`f:${fOf(s.x)}`);
          break;
        case "sleep":
          log.push("z");
          break;
        case "work": {
          const r = fOf(s.x);
          log.push(`w:${r.startsWith("e") || r === "i" ? `ebw${s.x}` : r}`);
          break;
        }
        case "note":
          blog.push(`s${s.x}`);
          log.push("n:u");
          break;
        case "read":
          log.push(`r:${blog.join(",")}`);
          break;
        case "mode":
          log.push(`m:${s.x % 2 === 0 ? 2 * s.x : -s.x}`);
          break;
        case "many":
          log.push(`M:${s.xs.map(fOf).sort().join(",")}`);
          break;
        case "spawn":
          log.push(`k:${s.x * 10}`);
          break;
        case "cancel":
          log.push(`c:${fOf(s.x)}`);
          break;
        case "tell":
          turn.push(`${p.n}:t${s.x}`);
          break;
        case "crash":
          turn = [];
          ended = true;
          break;
        case "fail":
          endLog.push(`e${p.n}|${log.join(" ")}`);
          ended = true;
          break;
        case "hold":
          sink2.push(`${p.n}:held:${log.join(" ")}`);
          holds++;
          ended = true;
          break;
      }
      if (ended) break;
    }
    if (!ended) {
      commit();
      endLog.push(`${p.n}|${log.join(" ")}`);
    }
  }
  return { endLog: [...endLog].sort(), sink: [...sink2].sort(), holds };
};


// ---------------------------------------------------------------- the runner

const runs = (d) => { const n = Number(process.env.SHEM_PROPERTY_RUNS); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d }
const seedText = process.env.SHEM_PROPERTY_SEED ?? "shem"
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }
const rng = (label) => { let a = hash(`${seedText}:${label}`); return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
let failed = false
/**
 * Check `prop` (a case to undefined, or { reason, bucket? }) on `count` generated cases; a failing case is shrunk
 * greedily with `shrink`. Prints one line per check: unknown failures, then each known cause marked TODO.
 */
const property = async (name, count, gen, prop, { shrink = () => [], known = [], display = (c) => JSON.stringify(c) } = {}) => {
  const r = rng(name)
  const found = new Map()
  for (let i = 0; i < count; i++) {
    const c = gen(r)
    const f = await prop(c)
    if (f && !found.has(f.bucket ?? "")) found.set(f.bucket ?? "", { c, f, at: i + 1 })
    if (found.has("") && known.every((k) => found.has(k.bucket))) break
  }
  const report = async (bucket, label, mark) => {
    const hit = found.get(bucket)
    if (!hit) { console.log(`ok - ${label}${mark ? " # TODO known, not met in these runs (once fixed, remove the mark)" : ""}`); return }
    let { c, f } = hit
    for (let tries = 0, moved = true; moved && tries < 200;) {
      moved = false
      for (const s of shrink(c)) { if (++tries >= 200) break; const g = await prop(s); if (g && (g.bucket ?? "") === bucket) { c = s; f = g; moved = true; break } }
    }
    if (!mark) failed = true
    console.log(`not ok - ${label}${mark ? ` # TODO known: ${mark}` : ""}\n  counterexample (after ${hit.at} cases): ${display(c)}\n  why: ${f.reason}`)
  }
  await report("", name)
  for (const k of known) await report(k.bucket, `${name} [${k.bucket}]`, k.note)
  for (const [b, hit] of found) if (b !== "" && !known.some((k) => k.bucket === b)) { failed = true; console.log(`not ok - ${name}: a failure bucketed ${b} no known cause names\n  ${hit.f.reason}`) }
}

// ---------------------------------------------------------------- cases

const generate = (r, creates = false) => {
  const n = (k) => Math.floor(r() * k)
  const pickOf = (xs) => xs[n(xs.length)]
  const progs = []
  const count = 1 + n(3)
  for (let i = 0; i < count; i++) {
    const steps = []
    let cancelled = false
    const len = 1 + n(5)
    for (let j = 0; j < len; j++) {
      const t = pickOf(["fn", "fn", "sleep", "sleep", "work", "note", "note", "read", "mode", "many", "spawn", "cancel", "tell", "tell"])
      if (t === "cancel" && cancelled) continue
      if (t === "cancel") cancelled = true
      steps.push({ t, x: t === "sleep" ? n(25) : n(30), xs: t === "many" ? Array.from({ length: n(4) }, () => n(30)) : [] })
    }
    // (a creation to refuse: the first program spawns, pass 110)
    if (i === 0 && creates && !steps.some((x) => x.t === "spawn")) steps.splice(n(steps.length + 1), 0, { t: "spawn", x: n(30), xs: [] })
    const end = pickOf(["end", "end", "end", "fail", "crash", "hold"])
    if (end !== "end") steps.push({ t: end, x: 0, xs: [] })
    progs.push({ n: i + 1, steps })
  }
  return { progs, waits: progs.map(() => n(15)), cut: r() }
}
const showStep = (s) => s.t === "many" ? `many[${s.xs.join(",")}]` : ["read", "crash", "fail", "hold"].includes(s.t) ? s.t : `${s.t} ${s.x}`
const showCase = (c) => `${c.progs.map((p, i) => `go#${p.n}(${p.steps.map(showStep).join("; ")}), wait ${c.waits[i]}`).join(", ")}; cut at ${c.cut.toFixed(3)} of the writes\n    as JSON: ${JSON.stringify(c)}`
const shrinkCase = (c) => {
  const out = []
  if (c.progs.length > 1) c.progs.forEach((_, i) => out.push({ ...c, progs: c.progs.filter((_, j) => j !== i), waits: c.waits.filter((_, j) => j !== i) }))
  c.progs.forEach((p, i) => p.steps.forEach((s, j) => {
    const with_ = (steps) => ({ ...c, progs: c.progs.map((q, k) => k === i ? { n: q.n, steps } : q) })
    out.push(with_([...p.steps.slice(0, j), ...p.steps.slice(j + 1)]))
    if (s.x !== 0 && s.t !== "many") out.push(with_(p.steps.map((y, k) => k === j ? { ...y, x: 0 } : y)))
  }))
  return out
}

// ---------------------------------------------------------------- running a case

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const stats = { cases: 0, cuts: 0, cutsInTimers: 0, optional: 0, writes: 0 }
/** One run on a fresh Miniflare: `limit` the writes before the cut (null: none). */
const onWorker = async (c, limit) => {
  const mf = new Miniflare({ modules: true, scriptPath: workerOutOf(c.variant), modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], durableObjects: { SHEM: "ShemActor" } })
  const post = async (path, body, ms = 10000, headers = {}) => {
    // (`/count`, the test Worker's read, a GET, sent again when workerd closed its kept-open connection unread; every
    // other request a write, unkeyed, never sent again: ticket 624)
    const init = path === "/count" ? { signal: AbortSignal.timeout(ms) } : { method: "POST", /* write */ headers, body: body === undefined ? "" : JSON.stringify(body), signal: AbortSignal.timeout(ms) }
    try { const r = await send(mf, `http://shem${path}`, init); return { status: r.status, body: await r.text() } }
    catch (e) { return { status: 0, body: String(e).slice(0, 200) } }
  }
  // (a Shem method's call: `kick` and `stopAll` writes, unkeyed, never sent again; `status` and `log` only read, sent
  // with a key of their own, so `send` sends one again when workerd closed its kept-open connection unread, ticket 624.
  // A loop over them is a poll: for a state not there yet (settled, no run open), or for an object not yet answering
  // 200 after a cut; a read with no answer at all (its request failed, or timed out) is not asked again, it fails the
  // case. What a keyed read writes, its call kept in the actor's table by its key (decision 714), is counted with the
  // rest: the cut point is drawn over the clean run's writes until it settles, its polls' included, as it was for
  // what the unkeyed polls wrote, so a cut may fall in a read's write)
  let reads = 0
  const call = async (actor, method, body, ms) => {
    const read = method === "status" || method === "log"
    const r = await post(`/${actor}/${encodeURIComponent("arg:")}/${method}`, body, ms, read ? { "idempotency-key": `read-${process.pid}-${++reads}` } : {})
    if (read && r.status === 0) throw new Error(`${actor}'s ${method}, a read, had no answer: ${r.body}`)
    return r
  }
  try {
    await post("/plan", { limit, kind: c.kind, once: c.how === "refused once" })
    // (a refusal until lifted is lifted 300 ms after it first falls)
    let lifted = false
    const lifter = setInterval(async () => { if (lifted) return; const n = JSON.parse((await post("/count")).body); if (n.cuts.length > 0) { lifted = true; setTimeout(() => { post("/plan", { lift: true }) }, 300) } }, 50)
    const answers = new Map()
    for (let i = 0; i < c.progs.length; i++) {
      const p = c.progs[i]
      answers.set(p.n, await call("rsstart", "kick", p))
      await sleep(c.waits[i])
    }
    const want = reference(c.progs)
    let settled = false, settledAt = 0
    // (a refused send is sent again from an alarm, backing off up to 5 s: the settling waits longer than in crashes)
    for (let t = 0; t < 20000; t += 25) {
      const st = await call("rsa", "status")
      const sk = await call("rssink", "log")
      if (st.status === 200 && sk.status === 200) {
        const s = JSON.parse(st.body), k = JSON.parse(sk.body)
        if (s.endLog >= want.endLog.length && k.length >= want.sink.length && s.open <= want.holds) { settled = true; settledAt = JSON.parse((await post("/count")).body).writes; break }
      }
      await sleep(25)
    }
    await sleep(50)
    // (no cut from here on: what follows reads the outcome)
    clearInterval(lifter)
    await post("/plan", { lift: true })
    await post("/plan", { limit: null, keep: true })
    await call("rsa", "stopAll")
    let open = -1
    for (let t = 0; t < 3000; t += 25) { const r = await call("rsa", "status"); if (r.status === 200) { open = JSON.parse(r.body).open; if (open === 0) break } await sleep(25) }
    const read = async (actor) => { let r; for (let i = 0; i < 5; i++) { r = await call(actor, "log"); if (r.status === 200) break; await sleep(50) } return r }
    const log = await read("rsa"), sk = await read("rssink")
    const count = JSON.parse((await post("/count")).body)
    return {
      endLog: log.status === 200 ? JSON.parse(log.body).sort() : [`<log: ${log.status} ${log.body}>`],
      sink: sk.status === 200 ? JSON.parse(sk.body).sort() : [`<log: ${sk.status} ${sk.body}>`],
      open, settled, writes: count.writes, settledAt, cuts: count.cuts, lifted,
      answered: c.progs.filter((p) => answers.get(p.n)?.status === 200).map((p) => p.n)
    }
  } finally { await mf.dispose() }
}
const multiset = (xs) => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m }
const agrees = (got, want, optional) => {
  const g = multiset(got), w = multiset(want), o = multiset(optional)
  for (const [k, n] of w) if ((g.get(k) ?? 0) < n) return `missing ${JSON.stringify(k)}`
  for (const [k, n] of g) if (n > (w.get(k) ?? 0) + (o.get(k) ?? 0)) return `${(w.get(k) ?? 0) + (o.get(k) ?? 0) === 0 ? "unexpected" : "heard twice"} ${JSON.stringify(k)}`
  return undefined
}
// (ADV103-CF1 and ADV103-CF2, once known causes here, are fixed: a lost send or function call fails)
const KNOWN = []
const memo = new Map()
const runOnce = (c) => {
  const key = JSON.stringify(c)
  if (!memo.has(key)) memo.set(key, (async () => {
    const clean = await onWorker(c, null)
    // (over the writes the work makes, until it settles: the polling after it makes many more, and nothing to cut)
    // (or the first write of the kind, pass 110: a refusal falling at once, before any retry, and on the first turn)
    // (a clean run that never settled fails the case: its refusal point, drawn over its writes, could fall after the work)
    return { ...(await onWorker(c, c.at === "the first write" ? 1 : 1 + Math.floor(c.cut * Math.max(1, clean.settledAt || clean.writes)))), cleanSettled: clean.settled }
  })())
  return memo.get(key)
}
/** `agrees`, with one program `p` perturbed (a refusal of a request's turn: its caller hears interruption): its ended
 *  entry (or one interrupted) and its tells set aside, once each at most. */
const agreesBut = (r, required, optional, p) => {
  const others = required.filter((q) => q.n !== p.n)
  const want = reference(others), maybe = reference([...optional, p])
  const mine = (e) => e === "i" || e.startsWith(`${p.n}|`) || e.startsWith(`e${p.n}|`)
  const endLog = [...r.endLog]
  const at = endLog.findIndex(mine)
  if (at >= 0) endLog.splice(at, 1)
  if (endLog.some(mine)) return `program ${p.n} was heard ended twice`
  const sink = r.sink.filter((e) => !e.startsWith(`${p.n}:`))
  const tells = r.sink.filter((e) => e.startsWith(`${p.n}:`))
  if (new Set(tells).size !== tells.length) return `the Sink holds a tell of program ${p.n} twice`
  return agrees(endLog, want.endLog, maybe.endLog.filter((e) => !mine(e))) ?? agrees(sink, want.sink, maybe.sink.filter((e) => !e.startsWith(`${p.n}:`)))
}
const check = async (c) => {
  const r = await runOnce(c)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(c)}\n# ${JSON.stringify(r)}`)
  stats.cases++; stats.cuts += r.cuts.length; stats.writes += r.writes
  if (r.cuts.length > 0) fell.add(`${c.kind} / ${c.how} / ${c.at}`)
  // (a program whose kick answered ran; one whose kick a refusal broke may have, once at most)
  const required = c.progs.filter((p) => r.cuts.length === 0 || r.answered.includes(p.n))
  const optional = c.progs.filter((p) => !required.includes(p))
  stats.optional += optional.length
  const want = reference(required), maybe = reference(optional)
  const t = `${r.settled ? "" : "; it never settled"}; ${r.cuts.length > 0 ? `refused write(s) ${r.cuts.slice(0, 4).map((x) => `${x.at} (${x.op} ${x.key} on ${x.name}${x.calls > 0 ? `, ${x.calls} function call(s) in flight` : ""})`).join(", ")}${r.cuts.length > 4 ? ` and ${r.cuts.length - 4} more` : ""}` : "no refusal"} of ${r.writes} writes; answered: ${JSON.stringify(r.answered)}`
  if (!r.cleanSettled) return { reason: `Cloudflare: the run without a refusal never settled in 20 s, so its refusal point could not be drawn over its work${t}` }
  const exact = agrees(r.endLog, want.endLog, maybe.endLog) ?? agrees(r.sink, want.sink, maybe.sink)
  // (a refusal may perturb one program: the one whose request's turn it refused)
  if (exact !== undefined && !(r.cuts.length > 0 && required.some((p) => agreesBut(r, required, optional, p) === undefined)))
    return { reason: `Cloudflare: A's ended heard ${JSON.stringify(r.endLog)} and the Sink ${JSON.stringify(r.sink)}, the interpreter says ${JSON.stringify(want.endLog)} and ${JSON.stringify(want.sink)}${optional.length > 0 ? ` (and maybe ${JSON.stringify(maybe.endLog)})` : ""}: ${exact}${t}` }
  // (and the actors recover: a program whose kick answered, and that does not hold, ends by itself, heard ended once, even
  // one a refusal perturbed: a lost delivery, a timer's end or a function's answer, left it waiting for ever)
  for (const p of required) {
    if (p.steps.some((x) => x.t === "hold" || x.t === "crash")) continue
    const mine = r.endLog.filter((e) => e.startsWith(`${p.n}|`) || e.startsWith(`e${p.n}|`))
    if (mine.length !== 1 && !(mine.length === 0 && r.endLog.includes("i"))) return { reason: `Cloudflare: program ${p.n} (its kick answered) was heard ended ${mine.length} times: A's ended heard ${JSON.stringify(r.endLog)}${t}` }
  }
  if (r.open !== 0) return { reason: `Cloudflare: A still serves ${r.open} invocation(s) after its root interrupted every one${t}` }
  return undefined
}
const started = Date.now()
const fell = new Set()
// (a transaction's put is left out: the provider writes in a transaction only past 128 keys, which these programs never
// reach; test/properties-limits.mjs's large states do)
// (pass 110: a creation's record, a put of its own kind, and the first write of a kind as well as a drawn one; a refused
// creation record was taken for a failed start and the creation dropped, and an alarm refused while a send waited for
// its retry was never set again, ADV110-CF1 and ADV110-CF2)
const KINDS = ["put", "delete", "setAlarm", "creation put"], HOWS = ["refused once", "refused until lifted"], VARIANTS_ = ["kv", "sqlite"], ATS = ["a drawn write", "the first write"]
try { all: {
  if (process.env.SHEM_PROPERTY_CASE) {
    const c = JSON.parse(process.env.SHEM_PROPERTY_CASE)
    const f = await check(c)
    const r = await runOnce(c)
    if (f) { failed = true; console.log(`not ok - the case given: ${showCase(c)}\n    why: ${f.reason}`) }
    else if (r.cuts.length === 0) { failed = true; console.log(`not ok - the case given: no refusal fell (${r.writes} writes)`) }
    else console.log(`ok - the case given: ${c.variant} / ${c.kind} / ${c.how} / ${c.at}, ${r.cuts.length} refused write(s), the first at write ${r.cuts[0].at} (${r.cuts[0].op} ${r.cuts[0].key} on ${r.cuts[0].name})`)
    break all
  }
  const r = rng("refusals")
  const rows = VARIANTS_.flatMap((variant) => KINDS.flatMap((kind) => HOWS.flatMap((how) => ATS.map((at) => ({ variant, kind, how, at })))))
  const failures = []
  for (const row of rows) {
    // (another representative, up to three, while the refusal never falls: programs that write no alarm, say)
    for (let attempt = 0; attempt < 3; attempt++) {
      const c = { ...generate(r, row.kind === "creation put"), ...row }
      const f = await check(c)
      if (f) failures.push(`${row.variant} / ${row.kind} / ${row.how} / ${row.at}: ${showCase(c)}\n    why: ${f.reason}`)
      if (f || (await runOnce(c)).cuts.length > 0) break
    }
  }
  const name = "Cloudflare under the storage limits shim, the k-th write of each kind refused (once, or until lifted): programs whose kick answered hear what the interpreter says, once each, the actors recover, and nothing stays open"
  if (failures.length === 0) console.log(`ok - ${name} (every declared shape: ${rows.length} cases)`)
  else { failed = true; console.log(`not ok - ${name}\n  ${failures.length} of ${rows.length} cases fail; the first 3:\n  ${failures.slice(0, 3).join("\n  ")}`) }
  console.log(`# coverage refusals / variant: ${VARIANTS_.map((v) => `"${v}" ${rows.filter((x) => x.variant === v).length}`).join(", ")}; kind: ${KINDS.map((v) => `"${v}" ${rows.filter((x) => x.kind === v).length}`).join(", ")}; how: ${HOWS.map((v) => `"${v}" ${rows.filter((x) => x.how === v).length}`).join(", ")}; at: ${ATS.map((v) => `"${v}" ${rows.filter((x) => x.at === v).length}`).join(", ")}`)
  const never = KINDS.flatMap((k) => HOWS.flatMap((h) => ATS.map((a) => `${k} / ${h} / ${a}`))).filter((x) => !fell.has(x))
  if (never.length === 0) console.log("ok - coverage: refusals fell for every kind of write, every how and every place")
  else { failed = true; console.log(`not ok - coverage: refusals never fell for ${never.length} shape(s)\n  ${never.join("\n  ")}`) }
  console.log(`# ${stats.cases} cases, ${stats.cuts} refused writes, ${stats.optional} programs whose kick a refusal broke, ${stats.writes} storage writes; ran in ${Date.now() - started} ms`)
} } finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
