// Property suite: crash points on the Cloudflare provider, under Miniflare (pattern RD of the bug-pattern plan,
// decision 284; the Cloudflare half of code/shem/test/properties/crashes.ts). The programs, actors and reference
// interpreter are code/shem/test/properties/restarts.ts's (copied; keep them in step). The test Worker wraps each
// Durable Object's storage: once the objects have made a generated number of storage writes (put, delete, a
// transaction's, setAlarm), the next write aborts its object (`state.abort`, as an eviction: what it had not
// committed is lost, and the next request or alarm finds it restored from storage), once per case; the number is
// drawn over the writes a run without a cut makes until it settles, so cuts fall inside deliveries, alarms (which the runtime then
// retries) and outbox sends alike.
//
// Programs are started through the Worker by a Starter actor's one-turn `kick`, which sends A's `go` as a triggered
// request (kept in Starter's outbox once its turn commits). A program whose kick answered is required; one whose
// kick the cut broke may have run or not, but at most once. Checks, once everything
// settled: A's ended and the Sink hear exactly the interpreter's ends and tells, once each (B and the Sink
// deduplicate by caller handle, as restarts.ts allows: requests are re-sent at least once), and nothing stays open
// after A's root interrupts what it holds.
//
// Each property prints `ok - <name>` or `not ok - <name>` with its first (shrunk) counterexample; a known cause's
// check is marked `# TODO` and does not fail the file. Environment: SHEM_PROPERTY_RUNS (cases per property),
// SHEM_PROPERTY_SEED, SHEM_PROPERTY_DEBUG, SHEM_CRASHES_CASE=<JSON> (one case).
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
  // (pass 112, as core's faults.ts: a function that receives; a request node's opening turn sends it one element, 4,
  // and it answers 4 * 10 + 2)
  const FRecv = Fn.define("rsfrecv", { argument: { x: Schema.Number }, receives: Schema.Number, result: Schema.Number });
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
        case "frecv":
          out.push(ctx.request.fq({ x: s.x }));
          return { state: st, do: out };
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
    calls: { f: Call.one(F), z: Call.one(Timer.Sleep), w: Call.one(B.methods.work), nt: Call.one(B.methods.note), r: Call.one(B.methods.read), many: Call.many(F), mk: Call.one(Actor.create(Kid)), kv: Call.one(Kid.methods.value), l: Call.one(Timer.Sleep), cf: Call.one(F), note: Call.one(Sink.methods.note), fq: Call.one(Call.handled(FRecv, { on: { start: ({ callee, send }) => [send(callee, 4)] } })) },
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
        fq: (ctx) => proceed(ctx, ctx.state, [`fq:${outcome(ctx.response)}`]),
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
    Fn.implement(Negate)(({ x }) => Effect.succeed(-x)),
    Fn.implement(FRecv)(() => Fn.fold(0, (_, n) => Cause.Done(n * 10 + 2)))
  );
  // (a program starts by a triggered request from Starter, kept in Starter's outbox once its call answers: a cut of A
  // later breaks no caller's wait)
  const Starter = Actor.define("rsstart", { methods: { kick: { argument: ProgS } } })
  const starter = Actor.implement(Starter)({ calls: { go: Call.one(A.methods.go) }, methods: { kick: ({ argument, trigger }) => [trigger.go(argument, Actor.idFor(A)())] } })
  return { a, b, sink, kid, starter, functions }
}
/** The storage cut: a count of the objects' writes (module-wide); the write after the planned number aborts its object. */
const cutSource = `
const plan = { limit: Infinity, writes: 0, cuts: [], inFlight: false }
const counted = (storage, state, name, calls) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put" || k === "delete" || k === "deleteAll" || k === "setAlarm" || k === "deleteAlarm") return (...args) => {
    // (\`inFlight\`: only a put of an object running a function call, pass 112: its commit of the call's answer, say)
    if (plan.writes >= plan.limit && (!plan.inFlight || (k === "put" && calls() > 0))) {
      plan.limit = Infinity
      const key = typeof args[0] === "string" ? args[0] : Array.isArray(args[0]) ? args[0].join(",") : typeof args[0] === "number" ? "alarm" : Object.keys(args[0] ?? {}).join(",")
      plan.cuts.push({ at: plan.writes, op: k, name: name(), key: key.slice(0, 120), calls: calls() })
      state.abort("cut")
    }
    plan.writes++
    return v.apply(t, args)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(counted(txn, state, name, calls)), ...r)
  return v.bind(t)
} })
`
const dir = tempDir(join(tmpdir(), "shem-cf-crashes-"))
const workerOut = join(dir, "worker.mjs")
const workerSource = [
  `import { Cause, Effect, Exit, Layer, Option, Schema } from "effect"`,
  `import { Actor, Fn, Timer, Call, Method } from "shem"`,
  `import { host } from "./shem-cloudflare.js"`,
  `const { a, b, sink, kid, starter, functions } = (${makeDefinitions.toString()})(Schema, Actor, Call, Method, Fn, Timer, Effect, Layer, Cause, Exit, Option)`,
  `const hosted = host({ actors: [a, b, sink, kid, starter], functions })`,
  cutSource,
  `export class ShemActor extends hosted.ShemActor {
  constructor(state, env) {
    const self = { name: "?", actor: undefined }
    super(new Proxy(state, { get: (t, k) => k === "storage" ? counted(t.storage, t, () => self.name, () => self.actor?.calls?.size ?? 0) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env)
    self.actor = this
    this.self = self
  }
  async fetch(request) { try { const b = await request.clone().json(); if (typeof b?.name === "string") this.self.name = b.name } catch {} return super.fetch(request) }
}
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    if (path === "/plan") { const { limit, keep, inFlight } = await request.json(); plan.limit = limit ?? Infinity; plan.inFlight = inFlight === true; if (!keep) { plan.writes = 0; plan.cuts = [] } return new Response("ok") }
    if (path === "/count") return new Response(JSON.stringify({ writes: plan.writes, cuts: plan.cuts }))
    return hosted.worker.fetch(request, env)
  }
}`
].join("\n")
await build({
  stdin: { contents: workerSource, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022", outfile: workerOut, external: ["cloudflare:*"], logLevel: "error"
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
        case "frecv":
          log.push("fq:42");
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

const generate = (r) => {
  const n = (k) => Math.floor(r() * k)
  const pickOf = (xs) => xs[n(xs.length)]
  const progs = []
  const count = 1 + n(3)
  for (let i = 0; i < count; i++) {
    const steps = []
    let cancelled = false
    const len = 1 + n(5)
    for (let j = 0; j < len; j++) {
      const t = pickOf(["fn", "fn", "sleep", "sleep", "work", "note", "note", "read", "mode", "many", "spawn", "cancel", "tell", "tell", "frecv"])
      if (t === "cancel" && cancelled) continue
      if (t === "cancel") cancelled = true
      steps.push({ t, x: t === "sleep" ? n(25) : n(30), xs: t === "many" ? Array.from({ length: n(4) }, () => n(30)) : [] })
    }
    const end = pickOf(["end", "end", "end", "fail", "crash", "hold"])
    if (end !== "end") steps.push({ t: end, x: 0, xs: [] })
    progs.push({ n: i + 1, steps })
  }
  // (half the cases cut only an object running a function call: the cut then loses the call, which runs again)
  // (and such a case holds a function that receives, whose call the cut loses with the elements it had had)
  const inFlight = r() < 0.5
  if (inFlight && !progs.some((p) => p.steps.some((s) => s.t === "frecv"))) progs[0] = { n: 1, steps: [{ t: "frecv", x: n(30), xs: [] }, ...progs[0].steps] }
  return { progs, waits: progs.map(() => n(15)), cut: r(), inFlight }
}
const showStep = (s) => s.t === "many" ? `many[${s.xs.join(",")}]` : ["read", "crash", "fail", "hold"].includes(s.t) ? s.t : `${s.t} ${s.x}`
const showCase = (c) => `${c.progs.map((p, i) => `go#${p.n}(${p.steps.map(showStep).join("; ")}), wait ${c.waits[i]}`).join(", ")}; cut at ${c.cut.toFixed(3)} of the writes${c.inFlight ? ", at a write of an object running a function call" : ""}\n    as JSON: ${JSON.stringify(c)}`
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
  const inFlight = c.inFlight === true
  const mf = new Miniflare({ modules: true, scriptPath: workerOut, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], durableObjects: { SHEM: "ShemActor" } })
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
    await post("/plan", { limit, inFlight })
    const answers = new Map()
    for (let i = 0; i < c.progs.length; i++) {
      const p = c.progs[i]
      answers.set(p.n, await call("rsstart", "kick", p))
      await sleep(c.waits[i])
    }
    const want = reference(c.progs)
    let settled = false, settledAt = 0
    for (let t = 0; t < 8000; t += 25) {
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
      open, settled, writes: count.writes, settledAt, cuts: count.cuts,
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
    // (a case cutting only an object running a function call: at the first such put after one of the first few writes)
    // (a clean run that never settled fails the case: its cut point, drawn over its writes, could fall after the work)
    return { ...(await onWorker(c, 1 + Math.floor(c.cut * (c.inFlight ? 4 : Math.max(1, clean.settledAt || clean.writes))))), cleanSettled: clean.settled }
  })())
  return memo.get(key)
}
const check = async (c) => {
  const r = await runOnce(c)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(c)}\n# ${JSON.stringify(r)}`)
  stats.cases++; stats.cuts += r.cuts.length; stats.writes += r.writes
  if (r.cuts.some((x) => x.key.includes("timer:") || x.op === "setAlarm")) stats.cutsInTimers++
  // (a program whose call was answered ran; one whose call the cut broke may have, once at most)
  const required = c.progs.filter((p) => r.cuts.length === 0 || r.answered.includes(p.n))
  const optional = c.progs.filter((p) => !required.includes(p))
  stats.optional += optional.length
  const want = reference(required), maybe = reference(optional)
  const t = `${r.settled ? "" : "; it never settled"}; ${r.cuts.length > 0 ? `cut at write ${r.cuts.map((x) => `${x.at} (${x.op} ${x.key} on ${x.name}${x.calls > 0 ? `, ${x.calls} function call(s) in flight` : ""})`).join(", ")}` : "no cut"} of ${r.writes}; answered: ${JSON.stringify(r.answered)}`
  const s = agrees(r.endLog, want.endLog, maybe.endLog)
  if (!r.cleanSettled) return { reason: `Cloudflare: the run without a cut never settled in 8 s, so its cut point could not be drawn over its work${t}` }
  if (s !== undefined) return { reason: `Cloudflare: A's ended heard ${JSON.stringify(r.endLog)}, the interpreter says ${JSON.stringify(want.endLog)}${optional.length > 0 ? ` (and maybe ${JSON.stringify(maybe.endLog)})` : ""}: ${s}${t}` }
  const k = agrees(r.sink, want.sink, maybe.sink)
  if (k !== undefined) return { reason: `Cloudflare: the Sink heard ${JSON.stringify(r.sink)}, the interpreter says ${JSON.stringify(want.sink)}${optional.length > 0 ? ` (and maybe ${JSON.stringify(maybe.sink)})` : ""}: ${k}${t}` }
  if (r.open !== 0) return { reason: `Cloudflare: A still serves ${r.open} invocation(s) after its root interrupted every one${t}` }
  return undefined
}
const started = Date.now()
try {
  await property("Cloudflare, an object aborted at a generated storage write (in a delivery, an alarm or an outbox send): A's ended and the Sink hear what the interpreter says, once each, and nothing stays open", process.env.SHEM_CRASHES_CASE ? 1 : runs(10),
    process.env.SHEM_CRASHES_CASE ? () => JSON.parse(process.env.SHEM_CRASHES_CASE) : generate, check, { shrink: shrinkCase, display: showCase, known: KNOWN })
  console.log(`# ${stats.cases} cases, ${stats.cuts} cuts (${stats.cutsInTimers} in a timer's write), ${stats.optional} programs whose call the cut broke, ${stats.writes} storage writes; ran in ${Date.now() - started} ms`)
} finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
