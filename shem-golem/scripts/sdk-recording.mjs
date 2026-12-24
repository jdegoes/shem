// The real Effect SDK, with `defineAgent` recording each agent's spec and the implementation it is given
// (`implemented`), for scripts/snapshot-check.ts, which bundles it in place of "@golemcloud/effect-golem" with
// Golem's host modules stubbed (scripts/host-stub-plugin.mjs). An implementation the SDK refuses outside Golem is
// recorded all the same; its refusal is kept with it.
import * as Real from "@golemcloud/effect-golem/real"
export * from "@golemcloud/effect-golem/real"
export const implemented = []
export const defineAgent = (spec) => {
  const d = Real.defineAgent(spec)
  // (a copy of the definition, its own properties as they are (the SDK freezes them), but `implement`, which records)
  const out = Object.create(Object.getPrototypeOf(d))
  for (const k of Reflect.ownKeys(d)) if (k !== "implement") Object.defineProperty(out, k, Object.getOwnPropertyDescriptor(d, k))
  Object.defineProperty(out, "implement", { enumerable: true, value: (impl) => {
    const entry = { spec, impl }
    implemented.push(entry)
    try { return d.implement(impl) } catch (e) { entry.refused = e; return d }
  } })
  return out
}
