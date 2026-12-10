// Adversarial compile-time checks, pass 74: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A line marked "rejects a correct program" must
// compile once the hole is closed; each `@ts-expect-error` must be used once it is.
import { Effect, Layer, Schema } from "effect"
import * as Tool from "effect/ai/Tool"
import { Actor, ClaudeAgent, Fn, Harness, Model, ShemProvider, Workspace, Call, Method } from "../src/shem/index.js"

// 1. A tool whose argument may be left out (a void member: `number | void`) has its `value` optional in the tool
//    `Fn.toolkit` builds (decision 256: `Schema.optionalKey` in `toolOf`), so a model may send `{}`; the toolkit's
//    types (`ToolParams`) still require `value`.
const Opt74 = Fn.define("opt74", { argument: Schema.Union([Schema.Number, Schema.Void]), result: Schema.Number })
export const toolValueOptional74 = () => {
  const tk = Fn.toolkit(Opt74)
  // rejects a correct program: the parameters the tool decodes may leave `value` out
  const params: Tool.Parameters<typeof tk.toolkit.tools.opt74> = {}
  return params
}

// 2. `Harness.loop({ as })` and `ClaudeAgent.harness({ as })` take any `D extends HarnessDefinition<any>`, which a
//    definition with the harness's methods and more (or with a narrower result) satisfies structurally; the
//    implementation is typed as implementing `D` and hosting it provides `D`'s evidence. At run time it implements
//    only the harness's methods: `extra` has no handler (its invocation crashes the turn and ends interrupted), and
//    `compact` succeeds with any summary, which a narrower result Schema refuses (a crash, interrupted). Now typed
//    by `HarnessDefinition<N>` (so the lookalike gets no evidence) and refused by fingerprint when built.
const harnessMake74 = {
  instructions: Schema.String,
  workspace: Schema.NullOr(Actor.idSchema(Workspace.Workspace)),
  bindings: Schema.optional(Schema.Record(Schema.String, Schema.Struct({ actor: Schema.String, key: Schema.String })))
}
const Plus74 = Actor.define("plus74", {
  make: harnessMake74,
  methods: {
    prompt: { argument: { text: Schema.String, result: Schema.optional(Schema.Json) }, yields: Harness.Event, result: Harness.Reply, error: Harness.Failure },
    steer: { argument: { text: Schema.String } },
    compact: { result: Schema.String, error: Schema.Literal("model failed") },
    interrupt: {},
    history: { result: Schema.Array(Model.Entry) },
    extra: { result: Schema.Number }
  }
})
const Narrow74 = Actor.define("narrow74", {
  make: harnessMake74,
  methods: {
    prompt: { argument: { text: Schema.String, result: Schema.optional(Schema.Json) }, yields: Harness.Event, result: Harness.Reply, error: Harness.Failure },
    steer: { argument: { text: Schema.String } },
    compact: { result: Schema.Literal("ok"), error: Schema.Literal("model failed") },
    interrupt: {},
    history: { result: Schema.Array(Model.Entry) }
  }
})
declare const query74: ClaudeAgent.QueryFunction
export const harnessAsAnyDefinition74 = () => {
  // (each builds: typed by `HarnessDefinition<N>`, a lookalike gives no evidence of its own; refused when run)
  const plus = Harness.loop({ as: Plus74 })
  const narrow = ClaudeAgent.harness({ as: Narrow74 })
  const model = Model.scripted(() => ({ text: "hi" }))
  const extra = Effect.gen(function* () {
    const p = yield* Actor.create(Plus74)({ instructions: "x", workspace: null })
    return yield* p.extra()
  })
  // @ts-expect-error the loop harness implements no `extra`: hosting it gives no evidence for Plus74
  const ranExtra: Effect.Effect<number> = extra.pipe(Effect.provide(ShemProvider.host(plus).pipe(Layer.provide(model), Layer.provideMerge(ShemProvider.memory))))
  const compacted = Effect.gen(function* () {
    const n = yield* Actor.create(Narrow74)({ instructions: "x", workspace: null })
    return yield* n.compact()
  })
  const sdk = ClaudeAgent.run.pipe(Layer.provide(Layer.merge(ClaudeAgent.layer(query74), ClaudeAgent.memorySessions)))
  // @ts-expect-error the SDK harness's compact answers any summary: hosting it gives no evidence for Narrow74
  const ranCompact: Effect.Effect<"ok", "model failed"> = compacted.pipe(Effect.provide(ShemProvider.host(narrow).pipe(Layer.provide(sdk), Layer.provideMerge(ShemProvider.memory))))
  // a harness made by `Harness.named` is still hosted under its own name
  const Named74 = Harness.named("named74")
  const named: Effect.Effect<string, "model failed"> = Effect.flatMap(Actor.create(Named74)({ instructions: "x", workspace: null }), (h) => h.compact())
    .pipe(Effect.provide(ShemProvider.host(Harness.loop({ as: Named74 })).pipe(Layer.provide(model), Layer.provideMerge(ShemProvider.memory))))
  return [ranExtra, ranCompact, named]
}

// 3. An invocation child without a `state` holds its argument as its state (`compile` gives it the argument's
//    Schema and `init: (a) => a`), as `on.start` sees it; `startWith` is typed with `V0<ST>`, which is `null`.
const Watch74 = Fn.define("watch74", { argument: { q: Schema.String }, yields: Schema.String })
const Feeder74 = Actor.define("feeder74", { methods: { run: { argument: { q: Schema.String }, yields: Schema.String } } })
export const startWithSeesArgument74 = () =>
  Actor.implement(Feeder74)({
    methods: {
      run: Method.implement(Feeder74.methods.run)({
        calls: { feed: Call.linked(Watch74) },
        // rejects a correct program: the state a linked child starts from is the invocation's argument
        startWith: { feed: (s) => ({ q: s.q }) },
        on: { start: ({ argument: state }) => state.q === "" ? [] : [] }
      })
    }
  })

// 4. When a linked child ends, its parent ends too, and its `stopping` handler runs after the child was removed
//    (`end` removes the child, then the parent): there `children.feed` is undefined at run time, yet it is typed
//    as the child's handle (a linked slot's handle has no `undefined`), so reading it compiles and crashes the turn.
export const stoppingAfterLinkedEnd74 = () =>
  Actor.implement(Feeder74)({
    methods: {
      run: Method.implement(Feeder74.methods.run)({
        state: Schema.String,
        calls: { feed: Call.linked(Watch74) },
        startWith: { feed: (argument) => ((q) => ({ q }))((({ q }) => q)(argument)) },
        on: { start: ({ argument: { q } }) => ({ state: q }),
          stop: ({ calls, reason, emit }) => reason.kind !== "child" ? [] : [
            // @ts-expect-error the linked child that ended (the cause names it) is gone: no handle here
            emit(calls.feed.id)
          ]
        }
      })
    }
  })

// 5. `CallOptions` (`{ key }`, which names a request in a `Call.many`) are accepted where the run time drops them:
//    a `Call.one` call (the engine keys it "" whatever is given) and `enter` (whose runtime takes
//    `(child, mode, argument, to)`: the key is ignored, and for a function's mode the options object is read as
//    `to`). `done` then hears the key "" or the mode's name, not the one given.
const Look74 = Fn.define("look74", { argument: { q: Schema.String }, result: Schema.Number })
const Pinged74 = Actor.define("pinged74", { methods: { ping: { argument: { n: Schema.Number }, result: Schema.Number } } })
const Keyed74 = Actor.define("keyed74", { methods: { go: { argument: { q: Schema.String } } } })
export const keysDropped74 = () => [
  // a Call.many request is keyed by the options: still taken
  Actor.implement(Keyed74)({
    calls: { many: Call.many(Look74) },
    methods: { go: ({ argument, request }) => [request.many({ q: argument.q }, { key: "k0" })] }
  }),
  Actor.implement(Keyed74)({
    calls: { one: Call.one(Look74) },
    methods: {
      go: ({ argument, request }) => [
        // @ts-expect-error a Call.one request is keyed "": the key is dropped
        request.one({ q: argument.q }, { key: "k1" })
      ]
    }
  }),
  Actor.implement(Keyed74)({
    modes: { idle: Schema.Null, looking: Look74, pinging: Pinged74.methods.ping },
    methods: {
      go: ({ argument, enter }) => [
        // @ts-expect-error enter takes no options: the key is read as `to` and dropped
        enter("looking", { q: argument.q }, { key: "k2" }),
        // @ts-expect-error enter takes no options: the key is dropped
        enter("pinging", { n: 1 }, Actor.idFor(Pinged74)(), { key: "k3" })
      ]
    }
  })
]
