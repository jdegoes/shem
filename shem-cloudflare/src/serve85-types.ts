// Adversarial compile-time checks, pass 85 (type-only; never run, and not bundled). Each line marked
// "rejects a correct program" fails to compile while the hole is open (closed by decision 268).
// (`ServeOptions` types `functions` as `Layer.Layer<FunctionsNeeded<As>, never, Host>`, in shem's
// internal/launch.ts: a functions Layer that may fail to build is refused, though Cloudflare's Durable Object
// builds it per object and answers a call whose Layer failed, building it again next time, decision 200)
import { Config, Effect, Layer } from "effect"
import type * as LanguageModel from "effect/ai/LanguageModel"
import { Harness, Model } from "shem"
import { serve } from "./shem-cloudflare.js"

// an Effect AI provider's model, its API key read from the Worker's configuration (a missing key fails the build)
declare const anthropic85: Layer.Layer<LanguageModel.LanguageModel, Config.ConfigError>

export const failingFunctions85 = () =>
  // rejects a correct program: the functions Layer may fail to build (ConfigError), which Cloudflare answers per call
  serve({ actors: [Harness.native({ workspaceTools: false })], functions: Model.languageModel.pipe(Layer.provide(anthropic85)) })

// (a functions Layer that cannot fail is taken)
declare const anthropicOk85: Layer.Layer<LanguageModel.LanguageModel>
export const okFunctions85 = () =>
  serve({ actors: [Harness.native({ workspaceTools: false })], functions: Model.languageModel.pipe(Layer.provide(anthropicOk85)) })
export const unused85 = Effect.void
