// Adversarial checks for the Cloudflare provider, pass 121, on Miniflare (as test/adversarial118.mjs). No finding: these
// check that the run time decision 313 left (literal children keys only) answers on Cloudflare as on memory
// (shem/test/adversarial121.ts): modes, linked children under a key that reads as a number, a Call.many fan-out with
// one request interrupted, a call to a busy slot or key replacing the request there (now documented), and receiving
// requests across actors (elements sent, an interrupt, a fan-out, elements sent after a timer). Each prints
// `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Schema, Exit } from "effect"
import { Actor, Fn, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const outcome = (response: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(response) ? \`ok \${String(response.value)}\` : Exit.hasInterrupts(response) ? "interrupted" : "failed"
const F1 = Fn.define("adv121ff", { argument: Schema.Number, result: Schema.Number })
const f1 = Fn.implement(F1)((n) => Effect.succeed(n + 1))
const Hold = Actor.define("adv121fhold", { make: { run: Schema.Number }, methods: { wait: { argument: { ms: Schema.Number }, result: Schema.String }, count: { result: Schema.String } } })
const hold = Actor.implement(Hold)({
  state: Schema.Struct({ heard: Schema.Number, ended: Schema.Number }),
  on: { start: () => ({ state: { heard: 0, ended: 0 } }), ended: { wait: ({ state, outcome }) => ({ state: Exit.isSuccess(outcome) ? { ...state, ended: state.ended + 1 } : { ...state, heard: state.heard + 1 } }) } },
  methods: {
    wait: Method.implement(Hold.methods.wait)({
      state: Schema.Number,
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => ({ state: argument.ms, do: [request.t({ millis: argument.ms })] }), response: { t: ({ succeed }) => [succeed("ended")] } }
    }),
    count: ({ state, succeed }) => [succeed(\`heard=\${state.heard} ended=\${state.ended}\`)]
  }
})
const B2 = Actor.define("adv121fbusy", { methods: { one: { argument: { run: Schema.Number }, result: Schema.String }, many: { argument: { run: Schema.Number }, result: Schema.String } } })
const b2 = Actor.implement(B2)({
  methods: {
    one: Method.implement(B2.methods.one)({
      state: Schema.Number,
      calls: { o: Call.one(Hold.methods.wait), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: argument.run, do: [request.o({ ms: 400 }, Actor.idFor(Hold)({ run: argument.run })), request.t({ millis: 100 })] }),
        response: { t: ({ state, request }) => [request.o({ ms: 100 }, Actor.idFor(Hold)({ run: state + 1 }))], o: ({ response, succeed }) => [succeed(outcome(response))] }
      }
    }),
    many: Method.implement(B2.methods.many)({
      state: Schema.Number,
      calls: { m: Call.many(Hold.methods.wait), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: argument.run, do: [request.m({ ms: 400 }, Actor.idFor(Hold)({ run: argument.run }), { key: "a" }), request.t({ millis: 100 })] }),
        response: { t: ({ state, request }) => [request.m({ ms: 100 }, Actor.idFor(Hold)({ run: state + 1 }), { key: "a" })], m: ({ response, key, succeed }) => [succeed(\`\${key} \${outcome(response)}\`)] }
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
    modes: Method.implement(Mo.methods.modes)({
      state: Schema.Struct({ run: Schema.Number, log: Schema.Array(Schema.String) }),
      calls: { t: Call.one(Timer.Sleep) },
  modes: { idle: Schema.Struct({ n: Schema.Number }), slow: Hold.methods.wait, "0": F1 },
      on: {
        start: ({ argument, enter, request }) => ({ state: { run: argument.run, log: [] }, do: [enter("slow", { ms: 60000 }, Actor.idFor(Hold)({ run: argument.run })), request.t({ millis: 300 })] }),
        response: {
          t: ({ state, enter }) => ({ state: { ...state, log: [...state.log, "t"] }, do: [enter("0", 21)] }),
          slow: ({ state, response, enter, succeed }) => ({ state: { ...state, log: [...state.log, \`m:\${outcome(response)}\`] }, do: [enter("idle", { n: 1 }), succeed([...state.log, \`m:\${outcome(response)}\`].join(" "))] }),
      "0": ({ state, response, enter, succeed }) => ({ state: { ...state, log: [...state.log, \`m:\${outcome(response)}\`] }, do: [enter("idle", { n: 1 }), succeed([...state.log, \`m:\${outcome(response)}\`].join(" "))] })
        }
      }
    }),
    linked: Method.implement(Mo.methods.linked)({
      state: Schema.Struct({ run: Schema.Number, ms: Schema.Number, parentMs: Schema.Number }),
      calls: { "1": Call.linked(Hold.methods.wait), t: Call.one(Timer.Sleep) },
      startWith: { "1": (argument) => ({ to: Actor.idFor(Hold)({ run: argument.run }), argument: { ms: argument.ms } }) },
      on: {
        start: ({ argument, request }) => ({ state: argument, do: [request.t({ millis: argument.parentMs })] }),
        response: { t: ({ succeed }) => [succeed("parent timer")] },
        stop: ({ reason, succeed }) => reason.kind === "child" ? [succeed("linked child ended")] : []
      }
    }),
    fan: Method.implement(Mo.methods.fan)({
      state: Schema.Struct({ run: Schema.Number, log: Schema.Array(Schema.String) }),
      calls: { many: Call.many(Hold.methods.wait) },
      // (it ends once the seven short requests have answered, interrupting the one still open: by their progress, not
      // a timer racing them, which a loaded machine lost here with all eight still open, ticket 541)
      on: {
        start: ({ argument, request }) => ({ state: { run: argument.run, log: [] }, do: [
          ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => request.many({ ms: i === 3 ? 60000 : 50 + i * 20 }, Actor.idFor(Hold)({ run: argument.run * 10 + i }), { key: \`k\${i}\` }))
        ] }),
        response: {
          many: ({ state, response, key, calls, interrupt, succeed }) => {
            const log = [...state.log, \`\${key}:\${outcome(response)}\`]
            if (log.length < 7) return { state: { ...state, log } }
            const open = Object.values(calls.many).flatMap((h) => h === undefined ? [] : [h])
            return { state: { ...state, log }, do: [...open.map((h) => interrupt(h)), succeed(\`\${[...log].sort().join(",")} open=\${open.length}\`)] }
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
  state: Schema.Struct({ heard: Schema.Number, ended: Schema.Number }),
  on: { start: () => ({ state: { heard: 0, ended: 0 } }), ended: { take: ({ state, outcome }) => ({ state: Exit.isSuccess(outcome) ? { ...state, ended: state.ended + 1 } : { ...state, heard: state.heard + 1 } }) } },
  methods: {
    take: Method.implement(Rcv.methods.take)({
      state: Schema.Struct({ need: Schema.Number, got: Schema.Number, sum: Schema.Number }),
      on: { start: ({ argument: { n } }) => ({ state: { need: n, got: 0, sum: 0 } }),
        received: ({ state, element, succeed }) => {
          const s = { ...state, got: state.got + 1, sum: state.sum + element }
          return s.got >= s.need ? { state: s, do: [succeed(\`sum=\${s.sum} got=\${s.got}\`)] } : { state: s }
        }
      }
    }),
    count: ({ state, succeed }) => [succeed(\`heard=\${state.heard} ended=\${state.ended}\`)]
  }
})
const sender = Call.handled(Rcv.methods.take, { on: { start: ({ callee, send }) => [send(callee, 1), send(callee, 2), send(callee, 3)] } })
/** A caller: \`send\` sends 3 elements to one callee; \`interrupt\` sends 3 to one awaiting 4, then interrupts it;
 *  \`many\` fans out 5 such requests to 5 callees, one of them awaiting 4, which it interrupts after 1.5 s. */
const Snd = Actor.define("adv121fsnd", { make: { run: Schema.Number }, methods: {
  send: { argument: { run: Schema.Number }, result: Schema.String },
  interrupt: { argument: { run: Schema.Number }, result: Schema.String },
  many: { argument: { run: Schema.Number }, result: Schema.String },
  slow: { argument: { run: Schema.Number }, result: Schema.String }
} })
const slowSender = Call.handled(Rcv.methods.take, {
  calls: { t: Call.one(Timer.Sleep) },
  on: { start: ({ callee, send, request }) => [send(callee, 1), request.t({ millis: 4000 })], response: { t: ({ callee, send }) => [send(callee, 2), send(callee, 3)] } }
})
const snd = Actor.implement(Snd)({
  methods: {
    send: Method.implement(Snd.methods.send)({
      calls: { r: Call.one(sender) },
      on: { start: ({ argument: state, request }) => [request.r({ n: 3 }, Actor.idFor(Rcv)({ run: state.run }))], response: { r: ({ response, succeed }) => [succeed(outcome(response))] } }
    }),
    interrupt: Method.implement(Snd.methods.interrupt)({
      calls: { r: Call.one(sender), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument: state, request }) => [request.r({ n: 4 }, Actor.idFor(Rcv)({ run: state.run })), request.t({ millis: 1500 })],
        response: {
          r: ({ response, succeed }) => [succeed(\`r ended first: \${outcome(response)}\`)],
          t: ({ calls, interrupt, succeed }) => calls.r ? [interrupt(calls.r), succeed("interrupted it")] : [succeed("no r")]
        }
      }
    }),
    slow: Method.implement(Snd.methods.slow)({
      calls: { r: Call.one(slowSender) },
      on: { start: ({ argument: state, request }) => [request.r({ n: 3 }, Actor.idFor(Rcv)({ run: state.run }))], response: { r: ({ response, succeed }) => [succeed(outcome(response))] } }
    }),
    many: Method.implement(Snd.methods.many)({
      state: Schema.Struct({ run: Schema.Number, heard: Schema.Array(Schema.String) }),
      calls: { m: Call.many(sender), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: { run: argument.run, heard: [] }, do: [
          ...[1, 2, 3, 4].map((i) => request.m({ n: 3 }, Actor.idFor(Rcv)({ run: argument.run * 10 + i }), { key: \`k\${i}\` })),
          request.m({ n: 4 }, Actor.idFor(Rcv)({ run: argument.run * 10 + 5 }), { key: "stuck" }),
          request.t({ millis: 1500 })
        ] }),
        response: {
          m: ({ state, response, key, succeed }) => {
            const heard = [...state.heard, \`\${key}:\${outcome(response)}\`]
            return heard.length >= 5 ? { state: { ...state, heard }, do: [succeed(heard.sort().join(","))] } : { state: { ...state, heard } }
          },
          t: ({ state, calls, interrupt, succeed }) => {
            const stuck = Object.values(calls.m).filter((h) => h !== undefined)
            const heard = [...state.heard, \`t:\${stuck.length} open\`]
            return { state: { ...state, heard }, do: [...stuck.map((h) => interrupt(h)), ...(heard.length >= 5 ? [succeed(heard.sort().join(","))] : [])] }
          }
        }
      }
    })
  }
})

const hosted = host({ actors: [mo, hold, b2, rcv, snd], functions: f1 })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-adv121-"))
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
const count = (run) => post("adv121fhold", `arg:{"run":${run}}`, "count")
const rcount = (run) => post("adv121frcv", `arg:{"run":${run}}`, "count")
const FAN = "k0:ok ended,k1:ok ended,k2:ok ended,k4:ok ended,k5:ok ended,k6:ok ended,k7:ok ended open=1"
const EXPECTED = [
  "modes: t m:ok 22", "modes hold: heard=1 ended=0",
  "linked child first: linked child ended", "linked hold 2: heard=0 ended=1",
  "linked parent first: parent timer", "linked hold 3: heard=1 ended=0",
  `fan: ${FAN}`, "fan hold 43: heard=1 ended=0",
  // (decision 385: the replaced request is heard, interrupted; this machine ends on it, interrupting the second)
  "busy one: interrupted", "busy one holds: heard=1 ended=0 / heard=1 ended=0",
  "busy many: a interrupted", "busy many holds: heard=1 ended=0 / heard=1 ended=0",
  "send: ok sum=6 got=3", "interrupt: interrupted it", "interrupted rcv: heard=1 ended=0",
  "many: k1:ok sum=6 got=3,k2:ok sum=6 got=3,k3:ok sum=6 got=3,k4:ok sum=6 got=3,t:1 open", "many stuck rcv: heard=1 ended=0",
  "slow: ok sum=6 got=3"
]
const saved = console.error
try {
  console.error = () => {}
  await check("ADV121-CF1 literal-keyed modes, linked children, fan-out, busy-slot replacement and receiving requests answer on Cloudflare as on memory", async () => {
    const lines = []
    lines.push(`modes: ${await post("adv121fmo", "arg:", "modes", { run: 1 })}`); await pause(); lines.push(`modes hold: ${await count(1)}`)
    lines.push(`linked child first: ${await post("adv121fmo", "arg:", "linked", { run: 2, ms: 100, parentMs: 3000 })}`); await pause(); lines.push(`linked hold 2: ${await count(2)}`)
    lines.push(`linked parent first: ${await post("adv121fmo", "arg:", "linked", { run: 3, ms: 3000, parentMs: 100 })}`); await pause(); lines.push(`linked hold 3: ${await count(3)}`)
    lines.push(`fan: ${await post("adv121fmo", "arg:", "fan", { run: 4 })}`); await pause(); lines.push(`fan hold 43: ${await count(43)}`)
    lines.push(`busy one: ${await post("adv121fbusy", "arg:", "one", { run: 10 })}`); await pause(); lines.push(`busy one holds: ${await count(10)} / ${await count(11)}`)
    lines.push(`busy many: ${await post("adv121fbusy", "arg:", "many", { run: 20 })}`); await pause(); lines.push(`busy many holds: ${await count(20)} / ${await count(21)}`)
    const s = `arg:{"run":1}`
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
