/**
 * The bookkeeping model (pass 109): `bookkeeping.ts`'s actors, without dependencies (Shem's modules are passed in), so
 * the Cluster and Cloudflare suites (`shem/test-properties/bookkeeping`) run the same requests on their providers.
 *
 * `bkk`'s `go` invocation makes one request of a kind (a call to an actor, a stream from an actor, a function call, a
 * forgotten request, a sleep) and ends it a way (answered, the caller interrupts it, the callee fails, the callee
 * crashes, the caller's invocation ends with it open); `bkc` is the callee, `bkf` the function (its implementation is
 * the provider's: `fnImplementation` gives one).
 */
export const KINDS = ["actor call", "stream", "function call", "forgotten request", "sleep"] as const
export const ENDS = ["answered", "the caller interrupts it", "the callee fails", "the callee crashes", "the caller's invocation ends"] as const

export const makeBookkeeping = (Schema: any, Actor: any, Child: any, Timer: any, Fn: any) => {
  const F = Fn.define("bkf", { argument: { how: Schema.String }, result: Schema.Number, error: Schema.String })
  const C = Actor.define("bkc", {
    methods: {
      ping: { argument: { how: Schema.String }, result: Schema.Number, error: Schema.String },
      feed: { argument: { how: Schema.String }, yields: Schema.Number, result: Schema.Number, error: Schema.String },
      log: { result: Schema.Array(Schema.String) }
    }
  })
  /** What a callee does for `how`: answers after a while (so a caller can interrupt it first), fails, or crashes. */
  const c = Actor.implement(C)({
    state: Schema.Array(Schema.String), init: () => [],
    methods: {
      ping: Child.invocation(C.methods.ping, {
        state: Schema.String, init: ({ how }: { how: string }) => how, children: { z: Child.one(Timer.Sleep) },
        on: {
          start: ({ state, call, fail }: any) => { if (state === "crash") throw new Error("planned crash"); return state === "fail" ? [fail("planned")] : [call("z", { millis: 20 })] },
          done: { z: ({ succeed }: any) => [succeed(1)] }
        }
      }),
      feed: Child.invocation(C.methods.feed, {
        state: Schema.String, init: ({ how }: { how: string }) => how, children: { z: Child.one(Timer.Sleep) },
        on: {
          start: ({ state, emit, call, fail }: any) => { if (state === "crash") throw new Error("planned crash"); return state === "fail" ? [emit(1), fail("planned")] : [emit(1), emit(2), call("z", { millis: 20 })] },
          done: { z: ({ emit, succeed }: any) => [emit(3), succeed(3)] }
        }
      }),
      log: ({ state, succeed }: any) => [succeed(state)]
    }
  })
  const K = Actor.define("bkk", { methods: { go: { argument: { kind: Schema.String, end: Schema.String }, result: Schema.String } } })
  const k = Actor.implement(K)({
    methods: {
      go: Child.invocation(K.methods.go, {
        state: Schema.Struct({ kind: Schema.String, end: Schema.String }), init: (x: { kind: string; end: string }) => x,
        children: { r: Child.one(C.methods.ping), s: Child.one(C.methods.feed), f: Child.one(F), z: Child.one(Timer.Sleep), t: Child.one(Timer.Sleep) },
        on: {
          start: ({ state, call, client, succeed }: any) => {
            const how = state.end === "the callee fails" ? "fail" : state.end === "the callee crashes" ? "crash" : "ok"
            const req = state.kind === "actor call" ? [call("r", { how }, Actor.upsert(C)())]
              : state.kind === "stream" ? [call("s", { how }, Actor.upsert(C)())]
              : state.kind === "function call" ? [call("f", { how })]
              : state.kind === "sleep" ? [call("z", { millis: state.end === "answered" ? 5 : 1e9 })]
              : [client(Actor.upsert(C)()).ping({ how }).forget()]
            if (state.kind === "forgotten request" || state.end === "the caller's invocation ends") return [...req, succeed("ended with it open")]
            // (the caller interrupts it in a turn of its own, after a 2 ms timer; a sleep it ends so too, as a long one)
            return state.end === "the caller interrupts it" || (state.kind === "sleep" && state.end !== "answered") ? [...req, call("t", { millis: 2 })] : req
          },
          done: {
            t: ({ children, interrupt, succeed }: any) => [...[children.r, children.s, children.f, children.z].filter(Boolean).map((h: unknown) => interrupt(h)), succeed("interrupted it")],
            r: ({ succeed, input }: any) => [succeed(input.ok ? "answered" : "failed")],
            s: ({ succeed, input }: any) => [succeed(input.ok ? "answered" : "failed")],
            f: ({ succeed, input }: any) => [succeed(input.ok ? "answered" : "failed")],
            z: ({ succeed }: any) => [succeed("slept")]
          }
        }
      })
    }
  })
  /** The function: answers after 20 ms, fails, or dies, as `how` says (given Effect and Shem's `Fn`). */
  const fnImplementation = (Effect: any) => Fn.implement(F)(({ how }: { how: string }) => how === "fail" ? Effect.fail("planned") : how === "crash" ? Effect.die(new Error("planned crash")) : Effect.as(Effect.sleep(20), 1))
  return { F, C, c, K, k, fnImplementation }
}
