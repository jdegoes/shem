/**
 * Adversarial checks, pass 121, on Effect Cluster. No finding: these check that the run time decision 313 left (literal
 * children keys only) answers on Cluster as on memory (shem/test/adversarial121.ts): modes, linked children under a
 * key that reads as a number, a Child.many fan-out with one request interrupted, a call to a busy slot or key
 * replacing the request there (now documented), and receiving requests across actors (elements sent, an interrupt,
 * a fan-out, elements sent after a timer). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits
 * non-zero.
 */
import { Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Child, Fn, ShemProvider, Timer } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "120 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const outcome = (input: { readonly ok: boolean; readonly result?: unknown; readonly interrupted?: boolean }) =>
  input.ok ? `ok ${String(input.result)}` : input.interrupted ? "interrupted" : "failed"
const F1 = Fn.define("adv121cf", { argument: Schema.Number, result: Schema.Number })
const f1 = Fn.implement(F1)((n) => Effect.succeed(n + 1))
const Hold = Actor.define("adv121chold", { make: { run: Schema.Number }, methods: { wait: { argument: { ms: Schema.Number }, result: Schema.String }, count: { result: Schema.String } } })
const hold = Actor.implement(Hold)({
  state: Schema.Struct({ heard: Schema.Number, ended: Schema.Number }), init: () => ({ heard: 0, ended: 0 }),
  on: { served: { wait: ({ state, input }) => ({ state: input.ok ? { ...state, ended: state.ended + 1 } : { ...state, heard: state.heard + 1 } }) } },
  methods: {
    wait: Child.invocation(Hold.methods.wait, {
      state: Schema.Number, init: ({ ms }) => ms,
      children: { t: Child.one(Timer.Sleep) },
      on: { start: ({ state, call }) => [call("t", { millis: state })], done: { t: ({ succeed }) => [succeed("ended")] } }
    }),
    count: ({ state, succeed }) => [succeed(`heard=${state.heard} ended=${state.ended}`)]
  }
})
const B2 = Actor.define("adv121cbusy", { methods: { one: { argument: { run: Schema.Number }, result: Schema.String }, many: { argument: { run: Schema.Number }, result: Schema.String } } })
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
        done: { t: ({ state, call }) => [call("m", { ms: 100 }, Actor.upsert(Hold)({ run: state + 1 }), { key: "a" })], m: ({ input, succeed }) => [succeed(`${input.key} ${outcome(input)}`)] }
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
    modes: Child.invocation(Mo.methods.modes, {
      state: Schema.Struct({ run: Schema.Number, log: Schema.Array(Schema.String) }), init: ({ run }) => ({ run, log: [] }),
      children: { m: Child.modes({ idle: Schema.Struct({ n: Schema.Number }), slow: Hold.methods.wait, "0": F1 }), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, enter, call }) => [enter("m", "slow", { ms: 60000 }, Actor.upsert(Hold)({ run: state.run })), call("t", { millis: 300 })],
        done: {
          t: ({ state, enter }) => ({ state: { ...state, log: [...state.log, "t"] }, do: [enter("m", "0", 21)] }),
          m: ({ state, input, enter, succeed }) => ({ state: { ...state, log: [...state.log, `m:${outcome(input)}`] }, do: [enter("m", "idle", { n: 1 }), succeed([...state.log, `m:${outcome(input)}`].join(" "))] })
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
          ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => call("many", { ms: i === 3 ? 60000 : 50 + i * 20 }, Actor.upsert(Hold)({ run: state.run * 10 + i }), { key: `k${i}` })),
          call("t", { millis: 1000 })
        ],
        done: {
          many: ({ state, input }) => ({ state: { ...state, log: [...state.log, `${input.key}:${outcome(input)}`] } }),
          t: ({ state, children, interrupt, succeed }) => {
            const open = Object.values(children.many).flatMap((h) => h === undefined ? [] : [h])
            return [...open.map((h) => interrupt(h)), succeed(`${[...state.log].sort().join(",")} open=${open.length}`)]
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
  state: Schema.Struct({ heard: Schema.Number, ended: Schema.Number }), init: () => ({ heard: 0, ended: 0 }),
  on: { served: { take: ({ state, input }) => ({ state: input.ok ? { ...state, ended: state.ended + 1 } : { ...state, heard: state.heard + 1 } }) } },
  methods: {
    take: Child.invocation(Rcv.methods.take, {
      state: Schema.Struct({ need: Schema.Number, got: Schema.Number, sum: Schema.Number }),
      init: ({ n }) => ({ need: n, got: 0, sum: 0 }),
      on: {
        received: ({ state, input, succeed }) => {
          const s = { ...state, got: state.got + 1, sum: state.sum + input.value }
          return s.got >= s.need ? { state: s, do: [succeed(`sum=${s.sum} got=${s.got}`)] } : { state: s }
        }
      }
    }),
    count: ({ state, succeed }) => [succeed(`heard=${state.heard} ended=${state.ended}`)]
  }
})
const sender = Child.request(Rcv.methods.take, { on: { start: ({ callee, send }) => [send(callee, 1), send(callee, 2), send(callee, 3)] } })
/** A caller: `send` sends 3 elements to one callee; `interrupt` sends 3 to one awaiting 4, then interrupts it;
 *  `many` fans out 5 such requests to 5 callees, one of them awaiting 4, which it interrupts after 1.5 s. */
const Snd = Actor.define("adv121csnd", { make: { run: Schema.Number }, methods: {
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
          r: ({ input, succeed }) => [succeed(`r ended first: ${outcome(input)}`)],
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
          ...[1, 2, 3, 4].map((i) => call("m", { n: 3 }, Actor.upsert(Rcv)({ run: state.run * 10 + i }), { key: `k${i}` })),
          call("m", { n: 4 }, Actor.upsert(Rcv)({ run: state.run * 10 + 5 }), { key: "stuck" }),
          call("t", { millis: 1500 })
        ],
        done: {
          m: ({ state, input, succeed }) => {
            const heard = [...state.heard, `${input.key}:${outcome(input)}`]
            return heard.length >= 5 ? { state: { ...state, heard }, do: [succeed(heard.sort().join(","))] } : { state: { ...state, heard } }
          },
          t: ({ state, children, interrupt, succeed }) => {
            const stuck = Object.values(children.m).filter((h) => h !== undefined)
            const heard = [...state.heard, `t:${stuck.length} open`]
            return { state: { ...state, heard }, do: [...stuck.map((h) => interrupt(h)), ...(heard.length >= 5 ? [succeed(heard.sort().join(","))] : [])] }
          }
        }
      }
    })
  }
})

const count = (run: number) => Effect.flatMap(Actor.client(Hold)({ run }), (h) => h.count())
const rcount = (run: number) => Effect.flatMap(Actor.client(Rcv)({ run }), (h) => h.count())
const pause = Effect.sleep("500 millis")
const scenario = Effect.gen(function* () {
  const lines: Array<string> = []
  const c = yield* Actor.client(Mo)()
  lines.push(`modes: ${yield* c.modes({ run: 1 })}`); yield* pause; lines.push(`modes hold: ${yield* count(1)}`)
  lines.push(`linked child first: ${yield* c.linked({ run: 2, ms: 100, parentMs: 3000 })}`); yield* pause; lines.push(`linked hold 2: ${yield* count(2)}`)
  lines.push(`linked parent first: ${yield* c.linked({ run: 3, ms: 3000, parentMs: 100 })}`); yield* pause; lines.push(`linked hold 3: ${yield* count(3)}`)
  lines.push(`fan: ${yield* c.fan({ run: 4 })}`); yield* pause; lines.push(`fan hold 43: ${yield* count(43)}`)
  const b = yield* Actor.client(B2)()
  lines.push(`busy one: ${yield* b.one({ run: 10 })}`); yield* pause; lines.push(`busy one holds: ${yield* count(10)} / ${yield* count(11)}`)
  lines.push(`busy many: ${yield* b.many({ run: 20 })}`); yield* pause; lines.push(`busy many holds: ${yield* count(20)} / ${yield* count(21)}`)
  const s = yield* Actor.client(Snd)({ run: 1 })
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
  "busy one: ok ended", "busy one holds: heard=1 ended=0 / heard=0 ended=1",
  "busy many: a ok ended", "busy many holds: heard=1 ended=0 / heard=0 ended=1",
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
