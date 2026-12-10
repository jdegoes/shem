// Adversarial compile-time checks, pass 4 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 186). Each expected
// error below names a wrong program that once compiled.
import { Actor, Harness, Model, Call, Method } from "shem"
import { Schema, Exit } from "effect"
import { host } from "./shem-cloudflare.js"

// CF-C. `ActorTypesCalled` compares actor types by name only, though
//       creations (`ActorsRequired`) and `Actor.Available` compare whole
//       definitions: a Worker hosting another definition named "b" passes
//       for an actor that calls B1's method `m`, which B2 does not have.
const B1 = Actor.define("b", { methods: { m: { result: Schema.Number } } })
const B2 = Actor.define("b", { methods: { other: { argument: Schema.String } } })
const b2 = Actor.implement(B2)({ methods: { other: () => [] } })
const Caller = Actor.define("caller", { methods: { go: { result: Schema.Number } } })
const caller = Actor.implement(Caller)({
  methods: {
    go: Method.implement(Caller.methods.go)({
      calls: { m: Call.one(B1.methods.m) },
      on: { start: ({ request }) => [request.m(undefined, Actor.idFor(B1)())], response: { m: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : 0)] } }
    })
  }
})

// CF-D. A loop harness calls the workspace actor type (its workspace
//       tools, `ws:<method>`, and its context files, `ctx:read`), but
//       `LoopSlots` lists only the model, function tools and method
//       tools, so `ActorTypesCalled` does not see "workspace".
const model = Model.scripted(() => ({ text: "done" }))

export const typeOnly = () => {
  // @ts-expect-error CF-C the "b" hosted here is not the "b" whose method m caller calls
  host({ actors: [caller, b2] })
  // not checked: a harness's workspace is constructor data (an id, or null), so the types do not
  // say whether its instances reach one; the README says to host the workspace type with harnesses
  host({ actors: [Harness.loop({ as: Harness.named("scribe2") })], functions: model })
}
