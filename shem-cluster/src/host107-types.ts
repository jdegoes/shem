// Adversarial compile-time checks, pass 107 (type-only; never run, and not bundled). Each expected error names a
// wrong program that compiles while its hole is open.
// (the cases of `Child.modes` typed as a union of records request nothing: `Child.modes` maps the union to
// `Modes<A | B>`, and `SlotChild` (shem's internal/requirements.ts) reads a modes slot as `Cs[keyof Cs]`, the keys every
// member shares, here none. So `host` asks no `functions` for the function the mode entered calls; children typed
// as a union are refused since decision 290; since decision 373 the cases are the top-level `modes`, and a union keeps
// each member's.)
import { Schema } from "effect"
import { Actor, Fn } from "shem"
import { host } from "./shem-cluster.js"

const F107 = Fn.define("f107cluster", { argument: Schema.String, result: Schema.Number })
const G107 = Fn.define("g107cluster", { argument: Schema.String, result: Schema.Number })
const A107 = Actor.define("a107cluster", { methods: { go: { result: Schema.Number } } })

export const unionModesCases107 = (cases: { x: typeof F107 } | { y: typeof G107 }) => {
  const a = Actor.implement(A107)({ modes: cases, methods: { go: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error the mode entered calls F107 or G107, and no `functions` implements them
  return host({ actors: [a], sqlite: "shem107.db", runner: { port: 34107 } })
}
