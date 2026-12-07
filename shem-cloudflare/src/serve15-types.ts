// Adversarial compile-time checks, pass 15 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 197). Each expected
// error names a wrong program that once compiled.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, Harness, Model } from "shem"
import { serve } from "./shem-cloudflare.js"

const model = Model.scripted(() => ({ text: "done" }))

// CF-15a. A native harness's declared needs (`"~shem/needs"`: its tool
//         checks) are dropped by Cloudflare's `serve`: its rest parameter
//         checks `ActorsNeeded<As> | ActorTypesCalled<As>`, and
//         `ActorsNeeded` keeps only actor evidence. Golem's `serve` checks
//         `DeclaredNeeds<As>` and rejects both programs below; so does
//         `ShemProvider.host`.
//   (a) a tool name used twice (refused only when the harness is built)
const A15 = Fn.define("a15", { argument: { x: Schema.Number }, result: Schema.Number })
const a15 = Fn.implement(A15)(({ x }) => Effect.succeed(x))
export const serveHarnessToolNamedTwice = () =>
  // @ts-expect-error the tool name a15 is used twice
  serve({ actors: [Harness.native({ tools: [A15, A15], workspaceTools: false })], functions: Layer.merge(model, a15) })
//   (b) a bound tool whose id's definition has another method of that name
const Approver = Actor.define("approver15", { methods: { approve: { result: Schema.String } } })
const Approver2 = Actor.define("approver15", { methods: { approve: { result: Schema.Number } } })
const approver = Actor.implement(Approver)({ methods: { approve: ({ succeed }) => [succeed("yes")] } })
export const serveHarnessToolOfOtherDefinition = () =>
  // @ts-expect-error the id names a definition whose approve is not the tool's
  serve({ actors: [Harness.native({ tools: [Actor.tool(Approver.methods.approve, { to: Actor.upsert(Approver2)() })], workspaceTools: false }), approver], functions: model })
