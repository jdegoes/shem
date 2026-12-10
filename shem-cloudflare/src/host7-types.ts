// Adversarial compile-time checks, pass 7 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 189). Each expected
// error below names a wrong program that once compiled.
import { Actor, Call, Method } from "shem"
import { Schema, Exit } from "effect"
import { host } from "./shem-cloudflare.js"

// CF-F. Decision 188 refuses two implementations of one actor type in
//       `ShemProvider.host` (`OneEach`), but `host` takes its `actors` list
//       unchecked and keeps the last per name (`new Map(...)`): s1 is never
//       run, yet `ActorTypesCalled` counts S1's m as hosted, so caller's
//       request (typed by S1: a number) is answered by s2 (a string).
const S1 = Actor.define("same7", { methods: { m: { result: Schema.Number } } })
const S2 = Actor.define("same7", { methods: { m: { result: Schema.String } } })
const s1 = Actor.implement(S1)({ methods: { m: ({ succeed }) => [succeed(1)] } })
const s2 = Actor.implement(S2)({ methods: { m: ({ succeed }) => [succeed("one")] } })
const Caller = Actor.define("caller7", { methods: { go: { result: Schema.Number } } })
const caller = Actor.implement(Caller)({
  methods: {
    go: Method.implement(Caller.methods.go)({
      calls: { m: Call.one(S1.methods.m) },
      on: {
        start: ({ request }) => [request.m(undefined, Actor.idFor(S1)())],
        response: { m: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : 0)] }
      }
    })
  }
})

export const typeOnly = () => {
  // (decision 192: the check is in host's result, so a generic helper's names, not known, still serve)
  // @ts-expect-error CF-F one actor type, two implementations: only s2 runs, yet S1's m counts as hosted
  const { worker } = host({ actors: [caller, s1, s2] })
  return worker
}
