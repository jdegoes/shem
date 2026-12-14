import { Schema } from "effect"
import { Actor, Call, Method, Mode, Timer } from "shem"
import { makeDefinitions } from "./delivery-defs.js"

// (properties-delivery.mjs's restart part: every handler of these actors spins first, so each turn is a Golem
// invocation that runs long enough for a crash or an interrupt to land in it; the spin changes no state and no send)
const SPIN = 1_000_000
// (its result kept on globalThis, so the bundler cannot drop the loop as without effect)
const spin = () => { let x = 0; for (let i = 0; i < SPIN; i++) x = (x + i * 7) % 1000003; (globalThis as any).shemOrderingSpin = x }
const wrapAll = (o: any): any => {
  if (typeof o === "function") return (...a: Array<unknown>) => { spin(); return o(...a) }
  if (o === null || typeof o !== "object") return o
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, wrapAll(v)]))
}
const spun = (impl: any) => ({
  ...impl,
  ...(impl.methods ? { methods: Object.fromEntries(Object.entries(impl.methods).map(([k, m]) => [k, typeof m === "function" ? wrapAll(m) : m])) } : {}),
  ...(impl.on ? { on: wrapAll(impl.on) } : {})
})
const SpunActor = { ...Actor, implement: (d: any) => (impl: any) => (Actor as any).implement(d)(spun(impl)) }
const SpunMethod = { ...Method, implement: (d: any) => (impl: any) => (Method as any).implement(d)(spun(impl)) }
const d = makeDefinitions(Schema, SpunActor, Call, SpunMethod, Mode, Timer)
export const orderingActors = [d.recv, d.send, d.backRecv, d.backer]
