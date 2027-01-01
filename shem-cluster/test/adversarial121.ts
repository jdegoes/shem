/**
 * Adversarial checks, pass 121, on Effect Cluster. No finding: these check that the run time decision 313 left (literal
 * children keys only) answers on Cluster as on memory (shem/test/adversarial121.ts): modes, linked children under a
 * key that reads as a number, a Call.many fan-out with one request interrupted, a call to a busy slot or key
 * replacing the request there (now documented), and receiving requests across actors (elements sent, an interrupt,
 * a fan-out, elements sent after a timer). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits
 * non-zero.
 */
import { Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Fn, ShemProvider, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "120 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const outcome = (response: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(response) ? `ok ${String(response.value)}` : Exit.hasInterrupts(response) ? "interrupted" : "failed"
const F1 = Fn.define("adv121cf", { argument: Schema.Number, result: Schema.Number })
const f1 = Fn.implement(F1)((n) => Effect.succeed(n + 1))
const Hold = Actor.define("adv121chold", { make: { run: Schema.Number }, methods: { wait: { argument: { ms: Schema.Number }, result: Schema.String }, count: { result: Schema.String } } })
const hold = Actor.implement(Hold)({
  state: Schema.Struct({ heard: Schema.Number, ended: Schema.Number }), on: { start: () => ({ state: { heard: 0, ended: 0 } }), ended: { wait: ({ state, outcome }) => ({ state: Exit.isSuccess(outcome) ? { ...state, ended: state.ended + 1 } : { ...state, heard: state.heard + 1 } }) } },
  methods: {
    wait: Method.implement(Hold.methods.wait)({
      state: Schema.Number, calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => ({ state: argument.ms, do: [request.t({ millis: argument.ms })] }), response: { t: ({ succeed }) => [succeed("ended")] } }
    }),
    count: ({ state, succeed }) => [succeed(`heard=${state.heard} ended=${state.ended}`)]
  }
})
const B2 = Actor.define("adv121cbusy", { methods: { one: { argument: { run: Schema.Number }, result: Schema.String }, many: { argument: { run: Schema.Number }, result: Schema.String } } })
const b2 = Actor.implement(B2)({
  methods: {
    one: Method.implement(B2.methods.one)({
      state: Schema.Number, calls: { o: Call.one(Hold.methods.wait), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: argument.run, do: [request.o({ ms: 400 }, Actor.idFor(Hold)({ run: argument.run })), request.t({ millis: 100 })] }),
        response: { t: ({ state, request }) => [request.o({ ms: 100 }, Actor.idFor(Hold)({ run: state + 1 }))], o: ({ response, succeed }) => [succeed(outcome(response))] }
      }
    }),
    many: Method.implement(B2.methods.many)({
      state: Schema.Number, calls: { m: Call.many(Hold.methods.wait), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: argument.run, do: [request.m({ ms: 400 }, Actor.idFor(Hold)({ run: argument.run }), { key: "a" }), request.t({ millis: 100 })] }),
        response: { t: ({ state, request }) => [request.m({ ms: 100 }, Actor.idFor(Hold)({ run: state + 1 }), { key: "a" })], m: ({ response, key, succeed }) => [succeed(`${key} ${outcome(response)}`)] }
      }
    })
  }
})
const Mo = Actor.define("adv121cmo", { methods: {
  modes: { argument: { run: Schema.Number }, result: Schema.String },
  linked: { argument: { run: Schema.Number, ms: Schema.Number, parentMs: Schema.Number }, result: Schema.String },
  fan: { argument: { run: Schema.Number }, result: Schema.String }
} })
const mo = Actor.implement(Mo)({
  methods: {
    modes: Method.implement(Mo.methods.modes)({
      state: Schema.Struct({ run: Schema.Number, log: Schema.Array(Schema.String) }), calls: { t: Call.one(Timer.Sleep) },
  modes: { idle: Schema.Struct({ n: Schema.Number }), slow: Hold.methods.wait, "0": F1 },
      on: {
        start: ({ argument, enter, request }) => ({ state: { run: argument.run, log: [] }, do: [enter("slow", { ms: 60000 }, Actor.idFor(Hold)({ run: argument.run })), request.t({ millis: 300 })] }),
        response: {
          t: ({ state, enter }) => ({ state: { ...state, log: [...state.log, "t"] }, do: [enter("0", 21)] }),
          slow: ({ state, response, enter, succeed }) => ({ state: { ...state, log: [...state.log, `m:${outcome(response)}`] }, do: [enter("idle", { n: 1 }), succeed([...state.log, `m:${outcome(response)}`].join(" "))] }),
      "0": ({ state, response, enter, succeed }) => ({ state: { ...state, log: [...state.log, `m:${outcome(response)}`] }, do: [enter("idle", { n: 1 }), succeed([...state.log, `m:${outcome(response)}`].join(" "))] })
        }
      }
    }),
    linked: Method.implement(Mo.methods.linked)({
      state: Schema.Struct({ run: Schema.Number, ms: Schema.Number, parentMs: Schema.Number }), calls: { "1": Call.linked(Hold.methods.wait), t: Call.one(Timer.Sleep) },
      startWith: { "1": (argument) => ({ to: Actor.idFor(Hold)({ run: argument.run }), argument: { ms: argument.ms } }) },
      on: {
        start: ({ argument, request }) => ({ state: argument, do: [request.t({ millis: argument.parentMs })] }),
        response: { t: ({ succeed }) => [succeed("parent timer")] },
        stop: ({ reason, succeed }) => reason.kind === "child" ? [succeed("linked child ended")] : []
      }
    }),
    fan: Method.implement(Mo.methods.fan)({
      state: Schema.Struct({ run: Schema.Number, log: Schema.Array(Schema.String) }), calls: { many: Call.many(Hold.methods.wait) },
      // (it ends once the seven short requests have answered, interrupting the one still open: by their progress, not
      // a timer racing them, which a loaded machine lost on Cloudflare with all eight still open, ticket 541)
      on: {
        start: ({ argument, request }) => ({ state: { run: argument.run, log: [] }, do: [
          ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => request.many({ ms: i === 3 ? 60000 : 50 + i * 20 }, Actor.idFor(Hold)({ run: argument.run * 10 + i }), { key: `k${i}` }))
        ] }),
        response: {
          many: ({ state, response, key, calls, interrupt, succeed }) => {
            const log = [...state.log, `${key}:${outcome(response)}`]
            if (log.length < 7) return { state: { ...state, log } }
            const open = Object.values(calls.many).flatMap((h) => h === undefined ? [] : [h])
            return { state: { ...state, log }, do: [...open.map((h) => interrupt(h)), succeed(`${[...log].sort().join(",")} open=${open.length}`)] }
          }
        }
      }
    })
  }
})

const Rcv = Actor.define("adv121crcv", { make: { run: Schema.Number }, methods: {
  take: { argument: { n: Schema.Number }, receives: Schema.Number, result: Schema.String },
  count: { result: Schema.String }
} })
const rcv = Actor.implement(Rcv)({
  state: Schema.Struct({ heard: Schema.Number, ended: Schema.Number }), on: { start: () => ({ state: { heard: 0, ended: 0 } }), ended: { take: ({ state, outcome }) => ({ state: Exit.isSuccess(outcome) ? { ...state, ended: state.ended + 1 } : { ...state, heard: state.heard + 1 } }) } },
  methods: {
    take: Method.implement(Rcv.methods.take)({
      state: Schema.Struct({ need: Schema.Number, got: Schema.Number, sum: Schema.Number }),
      on: { start: ({ argument: { n } }) => ({ state: { need: n, got: 0, sum: 0 } }),
        received: ({ state, element, succeed }) => {
          const s = { ...state, got: state.got + 1, sum: state.sum + element }
          return s.got >= s.need ? { state: s, do: [succeed(`sum=${s.sum} got=${s.got}`)] } : { state: s }
        }
      }
    }),
    count: ({ state, succeed }) => [succeed(`heard=${state.heard} ended=${state.ended}`)]
  }
})
const sender = Call.handled(Rcv.methods.take, { on: { start: ({ callee, send }) => [send(callee, 1), send(callee, 2), send(callee, 3)] } })
/** A caller: `send` sends 3 elements to one callee; `interrupt` sends 3 to one awaiting 4, then interrupts it;
 *  `many` fans out 5 such requests to 5 callees, one of them awaiting 4, which it interrupts after 1.5 s. */
const Snd = Actor.define("adv121csnd", { make: { run: Schema.Number }, methods: {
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
          r: ({ response, succeed }) => [succeed(`r ended first: ${outcome(response)}`)],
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
          ...[1, 2, 3, 4].map((i) => request.m({ n: 3 }, Actor.idFor(Rcv)({ run: argument.run * 10 + i }), { key: `k${i}` })),
          request.m({ n: 4 }, Actor.idFor(Rcv)({ run: argument.run * 10 + 5 }), { key: "stuck" }),
          request.t({ millis: 1500 })
        ] }),
        response: {
          m: ({ state, response, key, succeed }) => {
            const heard = [...state.heard, `${key}:${outcome(response)}`]
            return heard.length >= 5 ? { state: { ...state, heard }, do: [succeed(heard.sort().join(","))] } : { state: { ...state, heard } }
          },
          t: ({ state, calls, interrupt, succeed }) => {
            const stuck = Object.values(calls.m).filter((h) => h !== undefined)
            const heard = [...state.heard, `t:${stuck.length} open`]
            return { state: { ...state, heard }, do: [...stuck.map((h) => interrupt(h)), ...(heard.length >= 5 ? [succeed(heard.sort().join(","))] : [])] }
          }
        }
      }
    })
  }
})

const count = (run: number) => Actor.client(Hold)({ run }).count()
const rcount = (run: number) => Actor.client(Rcv)({ run }).count()
const pause = Effect.sleep("500 millis")
const scenario = Effect.gen(function* () {
  const lines: Array<string> = []
  const c = Actor.client(Mo)()
  lines.push(`modes: ${yield* c.modes({ run: 1 })}`); yield* pause; lines.push(`modes hold: ${yield* count(1)}`)
  lines.push(`linked child first: ${yield* c.linked({ run: 2, ms: 100, parentMs: 3000 })}`); yield* pause; lines.push(`linked hold 2: ${yield* count(2)}`)
  lines.push(`linked parent first: ${yield* c.linked({ run: 3, ms: 3000, parentMs: 100 })}`); yield* pause; lines.push(`linked hold 3: ${yield* count(3)}`)
  lines.push(`fan: ${yield* c.fan({ run: 4 })}`); yield* pause; lines.push(`fan hold 43: ${yield* count(43)}`)
  const b = Actor.client(B2)()
  lines.push(`busy one: ${yield* b.one({ run: 10 })}`); yield* pause; lines.push(`busy one holds: ${yield* count(10)} / ${yield* count(11)}`)
  lines.push(`busy many: ${yield* b.many({ run: 20 })}`); yield* pause; lines.push(`busy many holds: ${yield* count(20)} / ${yield* count(21)}`)
  const s = Actor.client(Snd)({ run: 1 })
  lines.push(`send: ${yield* s.send({ run: 11 })}`)
  lines.push(`interrupt: ${yield* s.interrupt({ run: 12 })}`); yield* pause; lines.push(`interrupted rcv: ${yield* rcount(12)}`)
  lines.push(`many: ${yield* s.many({ run: 13 })}`); yield* pause; lines.push(`many stuck rcv: ${yield* rcount(135)}`)
  lines.push(`slow: ${yield* s.slow({ run: 14 })}`)
  return lines
})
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
const run = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const env = ShemProvider.host(mo, hold, b2, rcv, snd).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(f1),
    Layer.provide(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config))), Layer.provide(Logger.layer([])))
  const ctx = (yield* Layer.buildWithScope(env as unknown as Layer.Layer<never>, scope)) as Context.Context<never>
  yield* check("ADV121-C1 literal-keyed modes, linked children, fan-out, busy-slot replacement and receiving requests answer on Cluster as on memory", Effect.gen(function* () {
    const lines = yield* (Effect.provide(scenario, ctx) as unknown as Effect.Effect<Array<string>, unknown>)
    const wrong = EXPECTED.flatMap((e, i) => lines[i] === e ? [] : [`${lines[i]}, not ${e}`])
    if (wrong.length > 0) return yield* Effect.fail(wrong.join("\n"))
  }))
  yield* Scope.close(scope, Exit.void)
})
await Effect.runPromise(run)
process.exit(failed ? 1 : 0)
