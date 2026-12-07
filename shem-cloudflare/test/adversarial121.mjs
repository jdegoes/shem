// Adversarial checks for the Cloudflare provider, pass 121, on Miniflare (as test/adversarial118.mjs). No finding: these
// check that the run time decision 313 left (literal children keys only) answers on Cloudflare as on memory
// (shem/test/adversarial121.ts): modes, linked children under a key that reads as a number, a Child.many fan-out with
// one request interrupted, a call to a busy slot or key replacing the request there (now documented), and receiving
// requests across actors (elements sent, an interrupt, a fan-out, elements sent after a timer). Each prints
// `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

const source = `
import { Effect, Schema } from "effect"
import { Actor, Child, Fn, Timer } from "shem"
import { serve } from "./shem-cloudflare.js"
const outcome = (input: { readonly ok: boolean; readonly result?: unknown; readonly interrupted?: boolean }) =>
  input.ok ? \`ok \${String(input.result)}\` : input.interrupted ? "interrupted" : "failed"
const F1 = Fn.define("adv121ff", { argument: Schema.Number, result: Schema.Number })
const f1 = Fn.implement(F1)((n) => Effect.succeed(n + 1))
const Hold = Actor.define("adv121fhold", { make: { run: Schema.Number }, methods: { wait: { argument: { ms: Schema.Number }, result: Schema.String }, count: { result: Schema.String } } })
const hold = Actor.implement(Hold)({
  state: Schema.Struct({ heard: Schema.Number, ended: Schema.Number }), init: () => ({ heard: 0, ended: 0 }),
  on: { served: { wait: ({ state, input }) => ({ state: input.ok ? { ...state, ended: state.ended + 1 } : { ...state, heard: state.heard + 1 } }) } },
  methods: {
    wait: Child.invocation(Hold.methods.wait, {
      state: Schema.Number, init: ({ ms }) => ms,
      children: { t: Child.one(Timer.Sleep) },
      on: { start: ({ state, call }) => [call("t", { millis: state })], done: { t: ({ succeed }) => [succeed("ended")] } }
    }),
    count: ({ state, succeed }) => [succeed(\`heard=\${state.heard} ended=\${state.ended}\`)]
  }
})
const B2 = Actor.define("adv121fbusy", { methods: { one: { argument: { run: Schema.Number }, result: Schema.String }, many: { argument: { run: Schema.Number }, result: Schema.String } } })
const b2 = Actor.implement(B2)({
  methods: {
    one: Child.invocation(B2.methods.one, {
      state: Schema.Number, init: ({ run }) => run,
      children: { o: Child.one(Hold.methods.wait), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, call }) => [call("o", { ms: 400 }, Actor.upsert(Hold)({ run: state })), call("t", { millis: 100 })],
        done: { t: ({ state, call }) => [call("o", { ms: 100 }, Actor.upsert(Hold)({ run: state + 1 }))], o: ({ input, succeed }) => [succeed(outcome(input))] }
      }
    }),
    many: Child.invocation(B2.methods.many, {
      state: Schema.Number, init: ({ run }) => run,
      children: { m: Child.many(Hold.methods.wait), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, call }) => [call("m", { ms: 400 }, Actor.upsert(Hold)({ run: state }), { key: "a" }), call("t", { millis: 100 })],
        done: { t: ({ state, call }) => [call("m", { ms: 100 }, Actor.upsert(Hold)({ run: state + 1 }), { key: "a" })], m: ({ input, succeed }) => [succeed(\`\${input.key} \${outcome(input)}\`)] }
      }
    })
  }
})
const Mo = Actor.define("adv121fmo", { methods: {
  modes: { argument: { run: Schema.Number }, result: Schema.String },
  linked: { argument: { run: Schema.Number, ms: Schema.Number, parentMs: Schema.Number }, result: Schema.String },
  fan: { argument: { run: Schema.Number }, result: Schema.String }
} })
const mo = Actor.implement(Mo)({
  methods: {
    modes: Child.invocation(Mo.methods.modes, {
      state: Schema.Struct({ run: Schema.Number, log: Schema.Array(Schema.String) }), init: ({ run }) => ({ run, log: [] }),
      children: { m: Child.modes({ idle: Schema.Struct({ n: Schema.Number }), slow: Hold.methods.wait, "0": F1 }), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, enter, call }) => [enter("m", "slow", { ms: 60000 }, Actor.upsert(Hold)({ run: state.run })), call("t", { millis: 300 })],
        done: {
          t: ({ state, enter }) => ({ state: { ...state, log: [...state.log, "t"] }, do: [enter("m", "0", 21)] }),
          m: ({ state, input, enter, succeed }) => ({ state: { ...state, log: [...state.log, \`m:\${outcome(input)}\`] }, do: [enter("m", "idle", { n: 1 }), succeed([...state.log, \`m:\${outcome(input)}\`].join(" "))] })
        }
      }
    }),
    linked: Child.invocation(Mo.methods.linked, {
      state: Schema.Struct({ run: Schema.Number, ms: Schema.Number, parentMs: Schema.Number }), init: (a) => a,
      children: { "1": Child.linked(Hold.methods.wait), t: Child.one(Timer.Sleep) },
      startWith: { "1": (s) => ({ to: Actor.upsert(Hold)({ run: s.run }), argument: { ms: s.ms } }) },
      on: {
        start: ({ state, call }) => [call("t", { millis: state.parentMs })],
        done: { t: ({ succeed }) => [succeed("parent timer")] },
        stopping: ({ input, succeed }) => input.cause.kind === "child" ? [succeed("linked child ended")] : []
      }
    }),
    fan: Child.invocation(Mo.methods.fan, {
      state: Schema.Struct({ run: Schema.Number, log: Schema.Array(Schema.String) }), init: ({ run }) => ({ run, log: [] }),
      children: { many: Child.many(Hold.methods.wait), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, call }) => [
          ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => call("many", { ms: i === 3 ? 60000 : 50 + i * 20 }, Actor.upsert(Hold)({ run: state.run * 10 + i }), { key: \`k\${i}\` })),
          call("t", { millis: 1000 })
        ],
        done: {
          many: ({ state, input }) => ({ state: { ...state, log: [...state.log, \`\${input.key}:\${outcome(input)}\`] } }),
          t: ({ state, children, interrupt, succeed }) => {
            const open = Object.values(children.many).flatMap((h) => h === undefined ? [] : [h])
            return [...open.map((h) => interrupt(h)), succeed(\`\${[...state.log].sort().join(",")} open=\${open.length}\`)]
          }
        }
      }
    })
  }
})

const Rcv = Actor.define("adv121frcv", { make: { run: Schema.Number }, methods: {
  take: { argument: { n: Schema.Number }, receives: Schema.Number, result: Schema.String },
  count: { result: Schema.String }
} })
const rcv = Actor.implement(Rcv)({
  state: Schema.Struct({ heard: Schema.Number, ended: Schema.Number }), init: () => ({ heard: 0, ended: 0 }),
  on: { served: { take: ({ state, input }) => ({ state: input.ok ? { ...state, ended: state.ended + 1 } : { ...state, heard: state.heard + 1 } }) } },
  methods: {
    take: Child.invocation(Rcv.methods.take, {
      state: Schema.Struct({ need: Schema.Number, got: Schema.Number, sum: Schema.Number }),
      init: ({ n }) => ({ need: n, got: 0, sum: 0 }),
      on: {
        received: ({ state, input, succeed }) => {
          const s = { ...state, got: state.got + 1, sum: state.sum + input.value }
          return s.got >= s.need ? { state: s, do: [succeed(\`sum=\${s.sum} got=\${s.got}\`)] } : { state: s }
        }
      }
    }),
    count: ({ state, succeed }) => [succeed(\`heard=\${state.heard} ended=\${state.ended}\`)]
  }
})
const sender = Child.request(Rcv.methods.take, { on: { start: ({ callee, send }) => [send(callee, 1), send(callee, 2), send(callee, 3)] } })
/** A caller: \`send\` sends 3 elements to one callee; \`interrupt\` sends 3 to one awaiting 4, then interrupts it;
 *  \`many\` fans out 5 such requests to 5 callees, one of them awaiting 4, which it interrupts after 1.5 s. */
const Snd = Actor.define("adv121fsnd", { make: { run: Schema.Number }, methods: {
  send: { argument: { run: Schema.Number }, result: Schema.String },
  interrupt: { argument: { run: Schema.Number }, result: Schema.String },
  many: { argument: { run: Schema.Number }, result: Schema.String },
  slow: { argument: { run: Schema.Number }, result: Schema.String }
} })
const slowSender = Child.request(Rcv.methods.take, {
  children: { t: Child.one(Timer.Sleep) },
  on: { start: ({ callee, send, call }) => [send(callee, 1), call("t", { millis: 4000 })], done: { t: ({ callee, send }) => [send(callee, 2), send(callee, 3)] } }
})
const snd = Actor.implement(Snd)({
  methods: {
    send: Child.invocation(Snd.methods.send, {
      children: { r: Child.one(sender) },
      on: { start: ({ state, call }) => [call("r", { n: 3 }, Actor.upsert(Rcv)({ run: state.run }))], done: { r: ({ input, succeed }) => [succeed(outcome(input))] } }
    }),
    interrupt: Child.invocation(Snd.methods.interrupt, {
      children: { r: Child.one(sender), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, call }) => [call("r", { n: 4 }, Actor.upsert(Rcv)({ run: state.run })), call("t", { millis: 1500 })],
        done: {
          r: ({ input, succeed }) => [succeed(\`r ended first: \${outcome(input)}\`)],
          t: ({ children, interrupt, succeed }) => children.r ? [interrupt(children.r), succeed("interrupted it")] : [succeed("no r")]
        }
      }
    }),
    slow: Child.invocation(Snd.methods.slow, {
      children: { r: Child.one(slowSender) },
      on: { start: ({ state, call }) => [call("r", { n: 3 }, Actor.upsert(Rcv)({ run: state.run }))], done: { r: ({ input, succeed }) => [succeed(outcome(input))] } }
    }),
    many: Child.invocation(Snd.methods.many, {
      state: Schema.Struct({ run: Schema.Number, heard: Schema.Array(Schema.String) }),
      init: ({ run }) => ({ run, heard: [] }),
      children: { m: Child.many(sender), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, call }) => [
          ...[1, 2, 3, 4].map((i) => call("m", { n: 3 }, Actor.upsert(Rcv)({ run: state.run * 10 + i }), { key: \`k\${i}\` })),
          call("m", { n: 4 }, Actor.upsert(Rcv)({ run: state.run * 10 + 5 }), { key: "stuck" }),
          call("t", { millis: 1500 })
        ],
        done: {
          m: ({ state, input, succeed }) => {
            const heard = [...state.heard, \`\${input.key}:\${outcome(input)}\`]
            return heard.length >= 5 ? { state: { ...state, heard }, do: [succeed(heard.sort().join(","))] } : { state: { ...state, heard } }
          },
          t: ({ state, children, interrupt, succeed }) => {
            const stuck = Object.values(children.m).filter((h) => h !== undefined)
            const heard = [...state.heard, \`t:\${stuck.length} open\`]
            return { state: { ...state, heard }, do: [...stuck.map((h) => interrupt(h)), ...(heard.length >= 5 ? [succeed(heard.sort().join(","))] : [])] }
          }
        }
      }
    })
  }
})

const served = serve({ actors: [mo, hold, b2, rcv, snd], functions: f1 })
export class ShemActor extends served.ShemActor {}
export default { fetch: (request, env) => served.worker.fetch(request, env) }
`
const dir = mkdtempSync(join(tmpdir(), "shem-cf-adv121-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
/** The answer's JSON value (a string result), or the status and body. */
const post = async (actor, key, method, body, ms = 30000) => {
  try {
    const r = await mf.dispatchFetch(`http://shem/${actor}/${encodeURIComponent(key)}/${method}`, { method: "POST", body: body === undefined ? "" : JSON.stringify(body), signal: AbortSignal.timeout(ms) })
    const text = await r.text()
    return r.status === 200 ? JSON.parse(text) : `${r.status} ${text.slice(0, 200)}`
  } catch (e) { return `no answer in ${ms / 1000} s` }
}
const pause = () => new Promise((r) => setTimeout(r, 500))
const count = (run) => post("adv121fhold", `upsert:{"run":${run}}`, "count")
const rcount = (run) => post("adv121frcv", `upsert:{"run":${run}}`, "count")
const FAN = "k0:ok ended,k1:ok ended,k2:ok ended,k4:ok ended,k5:ok ended,k6:ok ended,k7:ok ended open=1"
const EXPECTED = [
  "modes: t m:ok 22", "modes hold: heard=1 ended=0",
  "linked child first: linked child ended", "linked hold 2: heard=0 ended=1",
  "linked parent first: parent timer", "linked hold 3: heard=1 ended=0",
  `fan: ${FAN}`, "fan hold 43: heard=1 ended=0",
  "busy one: ok ended", "busy one holds: heard=1 ended=0 / heard=0 ended=1",
  "busy many: a ok ended", "busy many holds: heard=1 ended=0 / heard=0 ended=1",
  "send: ok sum=6 got=3", "interrupt: interrupted it", "interrupted rcv: heard=1 ended=0",
  "many: k1:ok sum=6 got=3,k2:ok sum=6 got=3,k3:ok sum=6 got=3,k4:ok sum=6 got=3,t:1 open", "many stuck rcv: heard=1 ended=0",
  "slow: ok sum=6 got=3"
]
const saved = console.error
try {
  console.error = () => {}
  await check("ADV121-CF1 literal-keyed modes, linked children, fan-out, busy-slot replacement and receiving requests answer on Cloudflare as on memory", async () => {
    const lines = []
    lines.push(`modes: ${await post("adv121fmo", "upsert:", "modes", { run: 1 })}`); await pause(); lines.push(`modes hold: ${await count(1)}`)
    lines.push(`linked child first: ${await post("adv121fmo", "upsert:", "linked", { run: 2, ms: 100, parentMs: 3000 })}`); await pause(); lines.push(`linked hold 2: ${await count(2)}`)
    lines.push(`linked parent first: ${await post("adv121fmo", "upsert:", "linked", { run: 3, ms: 3000, parentMs: 100 })}`); await pause(); lines.push(`linked hold 3: ${await count(3)}`)
    lines.push(`fan: ${await post("adv121fmo", "upsert:", "fan", { run: 4 })}`); await pause(); lines.push(`fan hold 43: ${await count(43)}`)
    lines.push(`busy one: ${await post("adv121fbusy", "upsert:", "one", { run: 10 })}`); await pause(); lines.push(`busy one holds: ${await count(10)} / ${await count(11)}`)
    lines.push(`busy many: ${await post("adv121fbusy", "upsert:", "many", { run: 20 })}`); await pause(); lines.push(`busy many holds: ${await count(20)} / ${await count(21)}`)
    const s = `upsert:{"run":1}`
    lines.push(`send: ${await post("adv121fsnd", s, "send", { run: 11 })}`)
    lines.push(`interrupt: ${await post("adv121fsnd", s, "interrupt", { run: 12 })}`); await pause(); lines.push(`interrupted rcv: ${await rcount(12)}`)
    lines.push(`many: ${await post("adv121fsnd", s, "many", { run: 13 })}`); await pause(); lines.push(`many stuck rcv: ${await rcount(135)}`)
    lines.push(`slow: ${await post("adv121fsnd", s, "slow", { run: 14 })}`)
    const wrong = EXPECTED.flatMap((e, i) => lines[i] === e ? [] : [`${lines[i]}, not ${e}`])
    if (wrong.length > 0) throw new Error(wrong.join("\n"))
  })
} finally {
  console.error = saved
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
