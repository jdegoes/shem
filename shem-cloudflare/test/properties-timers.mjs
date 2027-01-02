// Property suite: timer schedules on the Cloudflare provider, under Miniflare (the Cloudflare half of
// code/shem/test/properties/timers.ts, pattern TM of the bug-pattern plan, decision 284). Trees of durable sleeps
// (Durable Object alarms) with durations of 0, small whole and fractional numbers (ties likely), NaN, a negative
// number, `Infinity`, 2^31 + 7, 4e12, 1e13 and a day either side of the start of 2189, each end setting more, some
// after slow work, some interrupting a sibling, started on one Durable Object (by a Starter actor's triggered request,
// durable once its call answers), with Miniflare restarted over its
// persisted storage at random points while timers are pending. The oracle is timers.ts's model (a timer's due time
// is its setting turn's time plus its duration, not above 0 read as 0; none at or past 2189; ties in the order set):
// every timer due ends once, none other does, in any order (decision 293: no order between messages, timers
// included). One run per case: a miss fails it, never run again.
// Calls triggered with `triggerAt(at)` have no route into a Worker (it answers calls), so they are not generated here.
//
// Each property prints `ok - <name>` or `not ok - <name>` with its first (shrunk) counterexample; a known cause's
// check is marked `# TODO` and does not fail the file. Environment: SHEM_PROPERTY_RUNS (cases per property),
// SHEM_PROPERTY_SEED, SHEM_PROPERTY_DEBUG.
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"
// (requests over connections kept open: Miniflare's dispatchFetch closes each, and its polls used up the ports)
import { send } from "./send.mjs"

// ---------------------------------------------------------------- the programs and their actor (the same source, in the Worker and here)

const LAST = Date.UTC(2189, 0, 1);
const DAY = 864e5;
const millisOf = (d, t0) => d === "nan" ? NaN : d === "neg" ? -7 : d === "inf" ? Infinity : d === "big" ? 2 ** 31 + 7 : d === "far" ? 4e12 : d === "past" ? 1e13 : d === "edge-" ? LAST - t0 - DAY : d === "edge+" ? LAST - t0 + DAY : Number(d);
/** The actor: copied from timers.ts (keep in step); stringified into the Worker's source. */
const makeDefinitions = (Schema, Actor, Call, Method, Timer, Exit, Option, LAST, DAY, millisOf) => {
  const SpecS = Schema.Struct({ k: Schema.String, d: Schema.String, slow: Schema.Number, cancel: Schema.optionalKey(Schema.String), then: Schema.Array(Schema.suspend(() => SpecS)) });
  const GoArg = Schema.Struct({ n: Schema.Number, timers: Schema.Array(SpecS), expect: Schema.Number, t0: Schema.Number, run: Schema.String });
  const firstSeen = /* @__PURE__ */ new Map();
  const seenAt = (key, now) => {
    if (!firstSeen.has(key)) firstSeen.set(key, now);
  };
  const HeardS = Schema.Struct({ k: Schema.String, set: Schema.Number, end: Schema.Number });
  const GoState = Schema.Struct({
    n: Schema.Number,
    expect: Schema.Number,
    t0: Schema.Number,
    run: Schema.String,
    // each pending timer's spec and its setting time
    pending: Schema.Record(Schema.String, Schema.Struct({ spec: SpecS, set: Schema.Number })),
    heard: Schema.Array(HeardS),
    first: Schema.Array(SpecS)
  });
  const T = Actor.define("tmrs", {
    methods: {
      go: { argument: GoArg, result: Schema.String },
      status: { result: Schema.Struct({ endLog: Schema.Number, open: Schema.Number }) },
      stopAll: { result: Schema.Number },
      log: { result: Schema.Array(Schema.String) }
    }
  });
  const setAll = (ctx, st, specs, now) => {
    const pending = { ...st.pending };
    const out = [];
    for (const s of specs) {
      seenAt(`${st.run}:set:${s.k}`, now);
      pending[s.k] = { spec: s, set: now };
      out.push(ctx.request.s({ millis: millisOf(s.d, st.t0) }, { key: s.k }));
    }
    return { pending, out };
  };
  const busy = (ms) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
    }
  };
  const go = Method.implement(T.methods.go)({
    state: GoState,
    calls: { s: Call.many(Timer.Sleep) },
    on: {
      start: (ctx) => {
        const now = Date.now();
        const a = ctx.argument;
        const st = { n: a.n, expect: a.expect, t0: a.t0, run: a.run, pending: {}, heard: [], first: a.timers };
        const { pending, out } = setAll(ctx, st, st.first, now);
        if (st.expect === 0) out.push(ctx.succeed(JSON.stringify({ n: st.n, heard: [] })));
        return { state: { ...st, pending, first: [] }, do: out };
      },
      response: {
        s: (ctx) => {
          const now = Date.now();
          const st = ctx.state;
          const k = String(ctx.key);
          const p = st.pending[k];
          if (p === void 0) return { state: { ...st, heard: [...st.heard, { k: `?${k}`, set: 0, end: now }] } };
          seenAt(`${st.run}:end:${k}`, now);
          const { [k]: _gone, ...rest } = st.pending;
          const heard = [...st.heard, { k, set: p.set, end: now }];
          if (p.spec.slow > 0) busy(p.spec.slow);
          const out = [];
          let pending = rest;
          if (p.spec.cancel !== void 0 && pending[p.spec.cancel] !== void 0) {
            const h = ctx.calls.s?.[p.spec.cancel];
            if (h !== void 0) out.push(ctx.interrupt(h));
            const { [p.spec.cancel]: _c, ...left } = pending;
            pending = left;
          }
          const set = setAll(ctx, { ...st, pending }, p.spec.then, now);
          out.push(...set.out);
          if (heard.length >= st.expect) out.push(ctx.succeed(JSON.stringify({ n: st.n, heard })));
          return { state: { ...st, pending: set.pending, heard }, do: out };
        }
      }
    }
  });
  const tmrs = Actor.implement(T)({
    state: Schema.Struct({ endLog: Schema.Array(Schema.String) }),
    methods: {
      go,
      status: ({ state, serving, succeed }) => [succeed({ endLog: state.endLog.length, open: Object.keys(serving.go).length })],
      stopAll: ({ serving, interrupt, succeed }) => [...Object.values(serving.go).map((h) => interrupt(h)), succeed(Object.keys(serving.go).length)],
      log: ({ state, succeed }) => [succeed(state.endLog)]
    },
    on: { start: () => ({ state: { endLog: [] } }), ended: { go: ({ state, outcome }) => ({ state: { endLog: [...state.endLog, Exit.isSuccess(outcome) ? String(outcome.value) : Exit.hasInterrupts(outcome) ? "interrupted" : `error ${String(Option.getOrUndefined(Exit.findErrorOption(outcome)))}`] } }) } }
  });
  // (a program starts by a triggered request from Starter, kept in its outbox once its call answers: a restart after
  // that loses nothing)
  const Starter = Actor.define("tmrsstart", { methods: { kick: { argument: GoArg } } })
  const starter = Actor.implement(Starter)({ calls: { go: Call.one(T.methods.go) }, methods: { kick: ({ argument, trigger }) => [trigger.go(argument, Actor.idFor(T)())] } })
  return { tmrs, starter }
}
const dir = tempDir(join(tmpdir(), "shem-cf-timers-"))
const workerOut = join(dir, "worker.mjs")
await build({
  stdin: { contents: `import { Schema, Exit, Option } from "effect"
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const LAST = Date.UTC(2189, 0, 1), DAY = 864e5
const millisOf = ${millisOf.toString()}
const { tmrs, starter } = (${makeDefinitions.toString()})(Schema, Actor, Call, Method, Timer, Exit, Option, LAST, DAY, millisOf)
const hosted = host({ actors: [tmrs, starter] })
export class ShemActor extends hosted.ShemActor {}
export default hosted.worker
`, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022", outfile: workerOut, external: ["cloudflare:*"], logLevel: "error"
})

// ---------------------------------------------------------------- the model and the generator (timers.ts's)

const model = (p, horizon, t0) => {
  const q = [];
  let seq = 0;
  const set = (specs, at, group) => {
    for (const s of specs) {
      const m = millisOf(s.d, t0);
      const dur = m > 0 ? m : 0;
      if (!(t0 + at + dur < LAST)) {
        seq++;
        continue;
      }
      q.push({ s, e: at + dur, seq: seq++, setAt: at, group, dur });
    }
  };
  set(p.timers, 0, "root");
  const out = [];
  for (; ; ) {
    let best = -1;
    for (let i = 0; i < q.length; i++) if (best < 0 || q[i].e < q[best].e || q[i].e === q[best].e && q[i].seq < q[best].seq) best = i;
    if (best < 0) break;
    const x = q.splice(best, 1)[0];
    if (x.e > horizon) break;
    out.push({ k: x.s.k, e: x.e, seq: x.seq, setAt: x.setAt, group: x.group, dur: x.dur });
    if (x.s.cancel !== void 0) {
      const j = q.findIndex((y) => y.s.k === x.s.cancel);
      if (j >= 0) q.splice(j, 1);
    }
    set(x.s.then, x.e, x.s.k);
  }
  return out;
};
const WINDOW = 1e6;
const rngOf = (seed) => () => {
  seed = seed + 1831565813 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
};
const ORDINARY = ["0", "0", "1", "2", "3", "3", "5", "5", "8", "13", "20", "20", "40", "0.5", "1.5", "2.25", "7.75"];
const SPECIAL = ["nan", "neg", "inf", "big", "far", "past", "edge-", "edge+"];
const farTok = (d) => ["inf", "big", "far", "past", "edge-", "edge+"].includes(d);
const effective = (d) => farTok(d) ? Infinity : Math.max(0, Number.isNaN(Number(d)) ? 0 : Number(d));
const generate = (seed) => {
  const r = rngOf(seed);
  const n = (k) => Math.floor(r() * k);
  const pick = (xs) => xs[n(xs.length)];
  const progs = [];
  const count = 1 + n(3);
  for (let i = 0; i < count; i++) {
    let next = 0;
    const level = (depth) => {
      const len = depth === 0 ? 1 + n(5) : n(depth > 2 ? 1 : 3);
      const xs = [];
      for (let j = 0; j < len; j++) {
        const d = r() < 0.2 ? pick(SPECIAL) : pick(ORDINARY);
        const tied = xs.length > 0 && r() < 0.3 ? xs[n(xs.length)].d : d;
        xs.push({ k: `p${i + 1}t${next++}`, d: tied, slow: r() < 0.15 ? 2 + n(12) : 0, then: [] });
      }
      for (const x of xs) if (!farTok(x.d) && r() < 0.5) x.then = level(depth + 1);
      for (const x of xs) {
        if (farTok(x.d) || r() >= 0.25) continue;
        const ex = effective(x.d);
        const targets = xs.filter((y) => y !== x && (effective(y.d) >= ex + 40 || y.d === x.d && xs.indexOf(y) > xs.indexOf(x) || effective(y.d) === ex && effective(y.d) === Infinity));
        if (targets.length > 0) x.cancel = pick(targets).k;
      }
      return xs;
    };
    progs.push({ n: i + 1, timers: level(0) });
  }
  const script = [];
  for (const prog of progs) {
    script.push({ s: "go", prog });
    const extra = n(3);
    for (let k = 0; k < extra; k++) script.push(r() < 0.5 ? { s: "wait", ms: n(30) } : { s: "restart" });
  }
  const tail = n(4);
  for (let k = 0; k < tail; k++) script.push(r() < 0.5 ? { s: "wait", ms: n(40) } : { s: "restart" });
  return { script };
};
// (whether a timer cancels a sibling of the same duration: the two tie)
const tiedCancel = (specs) => specs.some((s) => (s.cancel !== undefined && specs.some((t) => t.k === s.cancel && effective(t.d) === effective(s.d))) || tiedCancel(s.then))
const keysOf = (specs) => specs.flatMap((s) => [s.k, ...keysOf(s.then)])
const progsOf = (c) => c.script.flatMap((i) => i.s === "go" ? [i.prog] : []);
const showSpec = (s) => `${s.k}:${s.d}${s.slow > 0 ? `~${s.slow}` : ""}${s.cancel ? `!${s.cancel}` : ""}${s.then.length > 0 ? `(${s.then.map(showSpec).join(" ")})` : ""}`;
const showCase = (c) => `${c.script.map((i) => i.s === "go" ? `go#${i.prog.n}[${i.prog.timers.map(showSpec).join(" ")}]` : i.s === "wait" ? `wait ${i.ms}` : "restart").join(", ")}
    as JSON: ${JSON.stringify(c)}`;
const shrinkCase = (c) => {
  const out = [];
  c.script.forEach((it, i) => {
    if (it.s !== "go" || progsOf(c).length > 1) out.push({ script: [...c.script.slice(0, i), ...c.script.slice(i + 1)] });
  });
  const variants = (specs) => {
    const vs = [];
    specs.forEach((s, j) => {
      const drop = [...specs.slice(0, j), ...specs.slice(j + 1)];
      vs.push(drop.map((x) => x.cancel === s.k ? (({ cancel: _c, ...y }) => y)(x) : x));
      if (s.slow > 0) vs.push(specs.map((x, m) => m === j ? { ...x, slow: 0 } : x));
      if (s.cancel !== void 0) vs.push(specs.map((x, m) => m === j ? (({ cancel: _c, ...y }) => y)(x) : x));
      if (s.then.length > 0) for (const t of variants(s.then)) vs.push(specs.map((x, m) => m === j ? { ...x, then: t } : x));
    });
    return vs;
  };
  c.script.forEach((it, i) => {
    if (it.s !== "go") return;
    for (const timers of variants(it.prog.timers)) if (timers.length > 0) out.push({ script: c.script.map((x, k) => k === i ? { s: "go", prog: { n: it.prog.n, timers } } : x) });
  });
  return out;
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

// ---------------------------------------------------------------- running a case

const make = (persist) => new Miniflare({ modules: true, scriptPath: workerOut, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const stats = { cases: 0, timers: 0, special: 0, ties: 0, cancels: 0, slow: 0, restarts: 0 }
let caseNo = 0
/** One case on a fresh Miniflare (its storage persisted in a folder of its own, so a restart keeps it). */
const onWorker = async (c) => {
  const persist = tempDir(join(dir, "persist-"))
  let mf = make(persist)
  const key = encodeURIComponent(`arg:`)
  const actor = `tmrs`
  const troubles = []
  // (`status` and `log` only read: sent with a key of their own, so `send` sends them again when workerd closed its
  // kept-open connection unread; `kick` and `stopAll` writes, unkeyed, never sent again: ticket 624. A loop over
  // `status` is a poll for a state not there yet; a read with no answer at all is not asked again, it fails the case)
  let reads = 0
  const post = async (method, body, to = actor, ms = 10000) => {
    const read = method === "status" || method === "log"
    const headers = read ? { "idempotency-key": `read-${process.pid}-${++reads}` } : {}
    let r
    try { const a = await send(mf, `http://shem/${to}/${key}/${method}`, { method: "POST", /* write */ headers, body: body === undefined ? "" : JSON.stringify(body), signal: AbortSignal.timeout(ms) }); r = { status: a.status, body: await a.text() } }
    catch (e) { r = { status: 0, body: String(e).slice(0, 200) } }
    if (read && r.status === 0) throw new Error(`${to}'s ${method}, a read, had no answer: ${r.body}`)
    return r
  }
  const runIds = new Map()
  const tag = `c${++caseNo}`
  try {
    for (const it of c.script) {
      if (it.s === "go") {
        runIds.set(it.prog.n, `${tag}p${it.prog.n}`)
        const k = await post("kick", { ...it.prog, expect: model(it.prog, WINDOW, Date.now()).length, t0: Date.now(), run: runIds.get(it.prog.n) }, "tmrsstart")
        if (k.status !== 200) troubles.push(`go#${it.prog.n}: ${k.status} ${k.body}`)
      } else if (it.s === "wait") await sleep(it.ms)
      else { stats.restarts++; await mf.dispose(); mf = make(persist) }
    }
    const progs = progsOf(c)
    let status = { endLog: -1, open: -1 }
    for (let t = 0; t < 6000; t += 25) {
      const r = await post("status")
      if (r.status === 200) { status = JSON.parse(r.body); if (status.endLog >= progs.length) break }
      await sleep(25)
    }
    await sleep(30)
    await post("stopAll")
    let open = -1
    for (let t = 0; t < 2000; t += 25) { const r = await post("status"); if (r.status === 200) { open = JSON.parse(r.body).open; if (open === 0) break } await sleep(25) }
    const log = await post("log")
    const endLog = log.status === 200 ? JSON.parse(log.body) : [`<log failed: ${log.status} ${log.body}>`]
    const heard = new Map()
    for (const s of endLog) {
      let h, n = NaN
      try { const o = JSON.parse(s); h = o.heard; n = o.n } catch { /* not a log */ }
      if (h && Number.isFinite(n)) heard.set(n, heard.has(n) ? `heard ended twice: ${JSON.stringify(heard.get(n))} and ${s}` : h)
      else heard.set(-1 - heard.size, `heard ended ${s}`)
    }
    for (const p of progs) if (!heard.has(p.n)) heard.set(p.n, "never heard ended")
    return { heard, open, troubles }
  } finally { await mf.dispose(); rmSync(persist, { recursive: true, force: true }) }
}
const describe = (r) => r.troubles.length > 0 ? `; troubles: ${r.troubles.join("; ")}` : ""
const onClock = (c, r) => {
  for (const prog of progsOf(c)) {
    const want = model(prog, WINDOW, Date.now())
    const got = r.heard.get(prog.n)
    // (a timer that cancels a sibling of the same duration: which ends first is not ordered, decision 293: only that
    // the program hears no timer twice and none it never set)
    if (tiedCancel(prog.timers)) {
      if (typeof got === "string") continue
      const ks = (got ?? []).map((h) => h.k)
      if (new Set(ks).size !== ks.length || ks.some((k) => !keysOf(prog.timers).includes(k))) return { reason: `Cloudflare: program ${prog.n} heard ${JSON.stringify(ks)}${describe(r)}` }
      continue
    }
    if (typeof got === "string") return { reason: `Cloudflare: program ${prog.n} ${got}; the model ends ${JSON.stringify(want.map((e) => e.k))}${describe(r)}` }
    const keys = (got ?? []).map((h) => h.k)
    if ([...keys].sort().join(" ") !== want.map((e) => e.k).sort().join(" ")) return { reason: `Cloudflare: program ${prog.n} heard ${JSON.stringify(keys)}, the model ends ${JSON.stringify(want.map((e) => e.k))} (once each)${describe(r)}` }
  }
  for (const [n, v] of r.heard) if (n < 0) return { reason: `Cloudflare: ${v}` }
  if (r.open !== 0) return { reason: `Cloudflare: ${r.open} invocation(s) still open after stopAll${describe(r)}` }
  return undefined
}
const tally = (c) => {
  stats.cases++
  const walk = (specs) => {
    const ds = specs.map((s) => s.d)
    stats.ties += ds.filter((d, i) => ds.indexOf(d) !== i).length
    for (const s of specs) { stats.timers++; if (SPECIAL.includes(s.d)) stats.special++; if (s.cancel) stats.cancels++; if (s.slow > 0) stats.slow++; walk(s.then) }
  }
  for (const p of progsOf(c)) walk(p.timers)
}
// (one run, judged as it went: a miss fails the case)
const check = async (c) => { tally(c); return onClock(c, await onWorker(c)) }
const started = Date.now()
try {
  await property("Cloudflare (Miniflare restarted while timers are pending): each timer due ends once, in any order", runs(12),
    (r) => generate(Math.floor(r() * 4294967296)), check, { shrink: shrinkCase, display: showCase })
  console.log(`# ${stats.cases} cases, ${stats.timers} timers (${stats.special} of special durations, ${stats.ties} tied with a sibling, ${stats.cancels} cancelling one, ${stats.slow} slow), ${stats.restarts} Miniflare restarts; ran in ${Date.now() - started} ms`)
} finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
