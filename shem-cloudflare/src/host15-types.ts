// Adversarial compile-time checks, pass 15 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 197). Each expected
// error names a wrong program that once compiled.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, Harness, Model } from "shem"
import { host } from "./shem-cloudflare.js"

const model = Model.scripted(() => ({ text: "done" }))

// CF-15a. A loop harness's declared requirements (`"~shem/requirements"`: its tool
//         checks) are dropped by Cloudflare's `host`: its rest parameter
//         checks `ActorsRequired<As> | ActorTypesCalled<As>`, and
//         `ActorsRequired` keeps only actor evidence. Golem's `host` checks
//         `DeclaredRequirements<As>` and rejects both programs below; so does
//         `ShemProvider.host`.
//   (a) a tool name used twice (refused only when the harness is built)
const A15 = Fn.define("a15", { argument: { x: Schema.Number }, result: Schema.Number })
const a15 = Fn.implement(A15)(({ x }) => Effect.succeed(x))
export const hostHarnessToolNamedTwice = () =>
  // @ts-expect-error the tool name a15 is used twice
  host({ actors: [Harness.loop({ tools: [A15, A15], workspaceTools: false })], functions: Layer.merge(model, a15) })
//   (b) a bound tool whose id's definition has another method of that name
const Approver = Actor.define("approver15", { methods: { approve: { result: Schema.String } } })
const Approver2 = Actor.define("approver15", { methods: { approve: { result: Schema.Number } } })
const approver = Actor.implement(Approver)({ methods: { approve: ({ succeed }) => [succeed("yes")] } })
export const hostHarnessToolOfOtherDefinition = () =>
  // @ts-expect-error the id names a definition whose approve is not the tool's
  host({ actors: [Harness.loop({ tools: [Actor.tool(Approver.methods.approve, { to: Actor.idFor(Approver2)() })], workspaceTools: false }), approver], functions: model })
