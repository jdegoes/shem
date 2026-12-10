/**
 * The bookkeeping model (pass 109): `bookkeeping.ts`'s actors, without dependencies (Shem's modules are passed in), so
 * the Cluster and Cloudflare suites (`shem/test-properties/bookkeeping`) run the same requests on their providers.
 *
 * `bkk`'s `go` invocation makes one request of a kind (a call to an actor, a stream from an actor, a function call, a
 * triggered request, a sleep) and ends it a way (answered, the caller interrupts it, the callee fails, the callee
 * crashes, the caller's invocation ends with it open); `bkc` is the callee, `bkf` the function (its implementation is
 * the provider's: `fnImplementation` gives one).
 */
// (a response or outcome, an Effect Exit, read by its tag: the model is given no Effect module)
const succeeded = (e: any): boolean => e._tag === "Success"
export const KINDS = ["actor call", "stream", "function call", "triggered request", "sleep"] as const
export const ENDS = ["answered", "the caller interrupts it", "the callee fails", "the callee crashes", "the caller's invocation ends"] as const

export const makeBookkeeping = (Schema: any, Actor: any, Call: any, Method: any, Mode: any, Timer: any, Fn: any) => {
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
    state: Schema.Array(Schema.String), methods: {
      ping: Method.implement(C.methods.ping)({
        calls: { z: Call.one(Timer.Sleep) },
        on: {
          start: ({ argument: { how }, request, fail }: any) => { if (how === "crash") throw new Error("planned crash"); return how === "fail" ? [fail("planned")] : [request.z({ millis: 20 })] },
          response: { z: ({ succeed }: any) => [succeed(1)] }
        }
      }),
      feed: Method.implement(C.methods.feed)({
        calls: { z: Call.one(Timer.Sleep) },
        on: {
          start: ({ argument: { how }, emit, request, fail }: any) => { if (how === "crash") throw new Error("planned crash"); return how === "fail" ? [emit(1), fail("planned")] : [emit(1), emit(2), request.z({ millis: 20 })] },
          response: { z: ({ emit, succeed }: any) => [emit(3), succeed(3)] }
        }
      }),
      log: ({ state, succeed }: any) => [succeed(state)]
    },
    on: { start: () => ({ state: [] }) }
  })
  const K = Actor.define("bkk", { methods: { go: { argument: { kind: Schema.String, end: Schema.String }, result: Schema.String } } })
  const k = Actor.implement(K)({
    methods: {
      go: Method.implement(K.methods.go)({
        calls: { r: Call.one(C.methods.ping), s: Call.one(C.methods.feed), f: Call.one(F), z: Call.one(Timer.Sleep), t: Call.one(Timer.Sleep) },
        on: {
          start: ({ argument: state, request, succeed, trigger }: any) => {
            const how = state.end === "the callee fails" ? "fail" : state.end === "the callee crashes" ? "crash" : "ok"
            const req = state.kind === "actor call" ? [request.r({ how }, Actor.idFor(C)())]
              : state.kind === "stream" ? [request.s({ how }, Actor.idFor(C)())]
              : state.kind === "function call" ? [request.f({ how })]
              : state.kind === "sleep" ? [request.z({ millis: state.end === "answered" ? 5 : 1e9 })]
              : [trigger(Actor.idFor(C)()).ping({ how })]
            if (state.kind === "triggered request" || state.end === "the caller's invocation ends") return [...req, succeed("ended with it open")]
            // (the caller interrupts it in a turn of its own, after a 2 ms timer; a sleep it ends so too, as a long one)
            return state.end === "the caller interrupts it" || (state.kind === "sleep" && state.end !== "answered") ? [...req, request.t({ millis: 2 })] : req
          },
          response: {
            t: ({ calls, interrupt, succeed }: any) => [...[calls.r, calls.s, calls.f, calls.z].filter(Boolean).map((h: unknown) => interrupt(h)), succeed("interrupted it")],
            r: ({ succeed, response }: any) => [succeed(succeeded(response) ? "answered" : "failed")],
            s: ({ succeed, response }: any) => [succeed(succeeded(response) ? "answered" : "failed")],
            f: ({ succeed, response }: any) => [succeed(succeeded(response) ? "answered" : "failed")],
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
