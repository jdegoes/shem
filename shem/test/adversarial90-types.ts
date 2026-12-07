// Adversarial compile-time checks, pass 90: type-safety holes an adversarial read found (decision 273).
// Type-only: every check is inside a function never called. Each `@ts-expect-error` is unused while its hole is open.
// (1: `Harness.structured(client, schema)` bounds its client's definition by `HarnessDefinition<any>`, a structural
// type whose methods' signatures are read covariantly, so a client of a definition shaped like the harness's but
// with a narrower `prompt` argument (a `text` that is a literal, say) is taken, and `structured` calls its `prompt`
// with whatever text it is given: the call's argument check refuses it when it runs, a defect.)
import { Effect, Schema } from "effect"
import { Actor, Harness, Model, Workspace } from "../src/shem/index.js"

// 1. A harness lookalike whose prompt takes only some texts
const Commands90 = Actor.define("commands90", {
  make: {
    instructions: Schema.String,
    workspace: Schema.NullOr(Actor.idSchema(Workspace.Workspace)),
    bindings: Schema.optional(Schema.Record(Schema.String, Schema.Struct({ actor: Schema.String, key: Schema.String })))
  },
  methods: {
    prompt: { argument: { text: Schema.Literals(["summarize", "review"]), result: Schema.optional(Schema.Json) },
      yields: Harness.Event, result: Harness.Reply, error: Harness.Failure },
    steer: { argument: { text: Schema.String } },
    compact: { result: Schema.String, error: Schema.Literal("model failed") },
    abort: {},
    history: { result: Schema.Array(Model.Entry) }
  }
})
const Report90 = Schema.Struct({ summary: Schema.String })

export const structuredLookalike90 = () => Effect.gen(function* () {
  const commands = yield* Actor.client(Commands90)({ instructions: "Run commands.", workspace: null })
  // @ts-expect-error the lookalike's prompt takes only "summarize" or "review"; `structured` sends any text
  const a = yield* Harness.structured(commands, Report90)("Fix the README")
  // (controls: a harness's client, and a named harness's)
  const h = yield* Actor.client(Harness.Harness)({ instructions: "Help.", workspace: null })
  const b = yield* Harness.structured(h, Report90)("Review it.")
  const r = yield* Actor.client(Harness.named("reviewer90"))({ instructions: "Review.", workspace: null })
  const c = yield* Harness.structured(r, Report90)("Review it.")
  return [a, b, c]
})
