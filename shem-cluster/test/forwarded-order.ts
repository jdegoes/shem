/**
 * A function's stream forwarded by an actor (ticket 27's `Fwd`, `ticket27-app.ts`), its elements delivered to the actor
 * out of order: the contract keeps no order between a stream's elements and its end, and drops an element that arrives
 * after its end (the guide; decisions 293 and 307). Under load, lease lapses and shard moves made Effect Cluster deliver
 * them so (ticket 27's load rounds: an element processed after a later one, and after its run's end); here the order
 * is made at the transport, deterministically: the `Sharding` service the provider sends through is wrapped (as
 * `adversarial-drop307.ts` does) so the forwarder's delivery of element 2 is held, and sent right after a later one:
 *
 * - `after a later element`: after element 3. The forwarder hears 3, then 2, and forwards both: its caller hears
 *   1 3 2 4 5 6 and the run's result;
 * - `after its end`: after the run's end. Element 2 is dropped: its caller hears 1 3 4 5 6 and the run's result.
 *
 * Each is checked by the contract's check (`forwardedSafety`), which must pass it, and by the strict one (`runsSafety`:
 * one run's elements, each once, in order), which must refuse it: the strict check asked an order the contract does
 * not keep. Two controls the contract's check must refuse, so it is shown to catch what it is for:
 *
 * - `dropped before its end`: element 2 is never delivered (as a write lost, or an element skipped, would leave it):
 *   refused, its message never saved;
 * - `spliced`: element 3 is delivered as another run's (`r9:deadbeef:3`): refused, two runs in one answer (ticket 27).
 *
 * One runner on a SQLite file per case. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Sharding } from "effect/cluster"
import { Actor, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { endOf, runsSafety } from "./gates.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"
import { forwardedSafety } from "./forwarded-safety.js"

// (the function's elements 100 ms apart, read as ticket27-app.ts is loaded)
process.env.T27_GAP ??= "100"
const { COUNT, Fwd, fwd, stream } = await import("./ticket27-app.js")

let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-forwarded-order-"))
process.on("exit", () => { rmSync(dir, { recursive: true, force: true }) })

// ---------------------------------------------------------------- the reordering (a wrapped Sharding)

const CASES = ["after a later element", "after its end", "dropped before its end", "spliced"] as const
type Case = typeof CASES[number]
type Send = (payload: unknown, options?: unknown) => Effect.Effect<unknown, unknown>
type Wire = { readonly t: string; readonly value?: unknown }
const hold: { mode: Case; send?: () => Effect.Effect<unknown, unknown>; held: boolean; released: boolean } = { mode: "after a later element", held: false, released: false }
const wireOf = (payload: unknown): Wire | undefined => {
  const json = (payload as { wire?: unknown }).wire
  try { return typeof json === "string" ? JSON.parse(json) as Wire : undefined } catch { return undefined }
}
const nth = (w: Wire, i: number) => w.t === "element" && typeof w.value === "string" && w.value.endsWith(`:${i}`)
const wrapClient = (type: string, client: Record<string, Send>): Record<string, Send> => new Proxy(client, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (type !== "Shem/t27fwd" || k !== "Deliver" || typeof v !== "function") return v
    const original = v as Send
    return (payload: unknown, options?: unknown) => {
      const w = wireOf(payload)
      if (w === undefined) return original.call(t, payload, options)
      // (element 2 held, once: handed over, as far as its sender knows)
      if (nth(w, 2) && hold.mode !== "spliced") {
        if (hold.held) return Effect.void
        hold.held = true
        hold.send = () => original.call(t, payload, options)
        return Effect.void
      }
      if (nth(w, 3) && hold.mode === "spliced") {
        const value = `r9:deadbeef:3`
        return original.call(t, { ...(payload as object), wire: JSON.stringify({ ...w, value }) }, options)
      }
      const sent = original.call(t, payload, options)
      const after = (hold.mode === "after a later element" && nth(w, 3)) || (hold.mode === "after its end" && w.t === "end")
      if (after && hold.send !== undefined && !hold.released) {
        hold.released = true
        const send = hold.send
        return Effect.andThen(sent, Effect.suspend(send))
      }
      return sent
    }
  }
})
const wrapped = Layer.effect(Sharding.Sharding, Effect.map(Effect.service(Sharding.Sharding), (s) => new Proxy(s, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (k !== "makeClient" || typeof v !== "function") return typeof v === "function" ? (v as (...a: Array<unknown>) => unknown).bind(t) : v
    return (entity: { readonly type: string }) => Effect.map((v as (e: unknown) => Effect.Effect<(id: string) => Record<string, Send>>).call(t, entity),
      (make) => (id: string) => wrapClient(entity.type, make(id)))
  }
})))

// ---------------------------------------------------------------- one case

const one = (mode: Case, port: number) => Effect.gen(function* () {
  Object.assign(hold, { mode, send: undefined, held: false, released: false })
  const sqlite = join(dir, `${CASES.indexOf(mode)}.db`)
  const scope = yield* Scope.make()
  const layer = (ShemProvider.host(fwd) as Layer.Layer<never, never, any>).pipe(Layer.provide(stream as Layer.Layer<never, never, any>),
    Layer.provideMerge(ShemCluster.provider), Layer.provideMerge(wrapped), Layer.provideMerge(ShemCluster.runner({ sqlite, runner: { port } }) as Layer.Layer<any, unknown>))
  const ctx = yield* Layer.buildWithScope(layer as unknown as Layer.Layer<never>, scope)
  const elements: Array<string> = []
  const exit = yield* Effect.exit(Effect.timeout(Effect.provide(Ch.runForEach(Actor.client(Fwd)({ k: "o" }).relay({ call: "o" }) as never, (e: string) => Effect.sync(() => { elements.push(e) })), ctx), "60 seconds"))
  const h = { what: `Fwd o.relay (${mode})`, elements, end: endOf(exit) }
  // (what was delivered is read before the runner stops)
  const contract = forwardedSafety(sqlite, [h], COUNT)
  const strict = runsSafety([h], COUNT)
  yield* Scope.close(scope, Exit.void)
  return { h, contract, strict }
})

const report = (name: string, wrong: ReadonlyArray<string>) => {
  if (wrong.length === 0) { console.log(`ok - ${name}`); return }
  failed = true
  console.log(`not ok - ${name}`)
  for (const w of wrong) console.log(`  ${w}`)
}

const base = await portBlock(CASES.length)
const results = new Map<Case, { h: { what: string; elements: ReadonlyArray<string>; end: string }; contract: Array<string>; strict: Array<string> }>()
for (const [i, mode] of CASES.entries()) {
  const r: unknown = await Effect.runPromise(one(mode, base + i) as unknown as Effect.Effect<unknown, unknown>).catch((e: unknown) => ({ error: e }))
  if (typeof r === "object" && r !== null && "error" in r) { report(`forwarded order: ${mode} ran`, [`the case failed: ${String(r.error)}`]); continue }
  const ran = r as { h: { what: string; elements: ReadonlyArray<string>; end: string }; contract: Array<string>; strict: Array<string> }
  results.set(mode, ran)
  const released = mode === "after a later element" || mode === "after its end" ? (hold.released ? "" : " (the held element was not released)") : ""
  console.log(`# ${mode}: heard ${ran.h.elements.join(" ")} -> ${ran.h.end}${released}`)
}
const idx = (h: { elements: ReadonlyArray<string> }) => h.elements.map((e) => Number(e.split(":")[2]))
// (the two orders the contract allows: made as meant, kept by the contract's check, refused by the strict one)
for (const mode of ["after a later element", "after its end"] as const) {
  const r = results.get(mode)
  if (r === undefined) continue
  const wrong: Array<string> = []
  const got = idx(r.h).join(" ")
  const want = mode === "after a later element" ? "1 3 2 4 5 6" : "1 3 4 5 6"
  if (got !== want) wrong.push(`the control: heard ${got}, not ${want} (the order was not made as meant)`)
  if (!r.h.end.startsWith("result ")) wrong.push(`the control: ended ${r.h.end}, not with its run's result`)
  wrong.push(...r.contract.map((w) => `the contract's check refused what the contract allows: ${w}`))
  if (r.strict.length === 0) wrong.push("the strict check passed an order it refuses (the case did not reorder)")
  report(`forwarded order: element 2 delivered ${mode}, as the contract allows, is kept by the contract's check (strict check refuses: ${r.strict.length > 0})`, wrong)
}
// (the controls: refused by the contract's check, each for its reason)
const refused = (mode: Case, why: RegExp) => {
  const r = results.get(mode)
  if (r === undefined) return
  const wrong: Array<string> = []
  if (!r.contract.some((w) => why.test(w))) wrong.push(`the contract's check did not refuse it for ${why}: ${r.contract.join("; ") || "it passed"} (heard ${r.h.elements.join(" ")} -> ${r.h.end})`)
  report(`forwarded order: control, element 2 ${mode === "spliced" ? "with element 3 another run's" : "dropped before its end"}, is refused by the contract's check (${r.contract[0] ?? "-"})`, wrong)
}
refused("dropped before its end", /never saved/)
refused("spliced", /spliced runs/)
process.exit(failed ? 1 : 0)
