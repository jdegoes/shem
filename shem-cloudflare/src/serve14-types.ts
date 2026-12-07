// Adversarial compile-time checks, pass 14 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 196). Each expected
// error names a wrong program that once compiled.
import { Effect, Schema } from "effect"
import { Fn, Harness } from "shem"
import { serve } from "./shem-cloudflare.js"

// CF-14a. (Incomplete, decision 195; see shem/test/adversarial14-types.ts 1.)
//         A native harness given its tools as a tuple holding a `Fn.AnyTool`
//         requests `any` (its slot `fn:1`), so `FunctionsNeeded` is
//         `FnAvailable<string, any>`, which any function's Layer provides:
//         `serve` takes a `functions` without the model or the tool f14.
const F14 = Fn.define("f14", { argument: { x: Schema.Number }, result: Schema.Number })
const G14 = Fn.define("g14", { argument: { x: Schema.Number }, result: Schema.Number })
const g14 = Fn.implement(G14)(({ x }) => Effect.succeed(x))
declare const anyTool: Fn.AnyTool
export const serveHarnessWithAnyToolInTuple = () =>
  // @ts-expect-error neither the model nor the tool f14 is in `functions`
  serve({ actors: [Harness.native({ tools: [F14, anyTool], workspaceTools: false })], functions: g14 })
