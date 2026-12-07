// Compile-time checks for the Effect Cluster provider's `serve`, adversarial pass 85 (type-only; never run).
// Each line marked "rejects a correct program" fails to compile while the hole is open (closed by decision 268).
// (`ServeOptions` types `functions` as `Layer.Layer<FunctionsNeeded<As>, never, Host>`, in shem's
// internal/launch.ts: a functions Layer that may fail to build is refused, though `serve` provides it to the hosted
// actors under a Layer whose error is already `unknown`, so its failure is the runner's start failing, as any Layer's)
import { Config, Layer } from "effect"
import type * as LanguageModel from "effect/ai/LanguageModel"
import { Harness, Model } from "shem"
import { serve } from "./shem-cluster.js"

const at = { sqlite: "cluster.db", runner: { port: 34431 } } as const
// an Effect AI provider's model, its API key read from the environment (a missing key fails the build)
declare const anthropic85: Layer.Layer<LanguageModel.LanguageModel, Config.ConfigError>
declare const anthropicOk85: Layer.Layer<LanguageModel.LanguageModel>

export const failingFunctions85 = () =>
  // rejects a correct program: the functions Layer may fail to build (ConfigError); serve's Layer fails with it
  serve({ actors: [Harness.native({ workspaceTools: false })], functions: Model.languageModel.pipe(Layer.provide(anthropic85)), ...at })

// (a functions Layer that cannot fail is taken)
export const okFunctions85 = () =>
  serve({ actors: [Harness.native({ workspaceTools: false })], functions: Model.languageModel.pipe(Layer.provide(anthropicOk85)), ...at })
