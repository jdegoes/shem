/**
 * A function's stream forwarded by an actor (ticket 27's `Fwd`, `ticket27-app.ts`), its elements delivered to the actor
 * out of order. Under load, lease lapses and shard moves made Effect Cluster deliver them so (ticket 27's load rounds:
 * an element processed after a later one, and after its run's end); here the order is made at the transport,
 * deterministically: the `Sharding` service the provider sends through is wrapped (as `adversarial-drop307.ts` does)
 * so the forwarder's delivery of element 2 is held, and sent right after a later one. By decision 462 the forwarder's
 * host puts them back in order, by each element's index, and holds the run's end until it has every element the end
 * counts:
 *
 * - `after a later element`: after element 3. Its caller hears 1 2 3 4 5 6 and the run's result;
 * - `after its end`: after the run's end. Its caller hears 1 2 3 4 5 6 and the run's result (on main before 462,
 *   element 2 was dropped, and its caller heard 1 3 4 5 6 and the result);
 * - `toward its caller after its end`: the forwarder gets every element in order, and its send of element 2 toward its
 *   caller (`ShemCall`'s `Complete`) is the one held, and sent after its send of the run's end. Under load a runner
 *   killed after saving that send's message, before the runner holding the call heard of it, left it there until that
 *   runner next read its storage, and the end, sent again by the forwarder's next runner, came first (ticket 27's load
 *   round on main: `Fwd a3.relay ended result … without …:2: its message was processed before its run's end's`). By
 *   decision 462 the caller's record holds the end until element 2 comes: its caller hears 1 2 3 4 5 6 and the result
 *   (on main, and with that hold taken out, element 2 is dropped as come after its end).
 *
 * Each is checked by the contract's check (`forwardedSafety`) and by the strict one (`runsSafety`), which must both pass
 * it, and the order is shown made as meant from the file (element 2's message processed after element 3's, or after
 * the end's, by the forwarder; toward its caller, sent after the end's). Two controls the contract's check must refuse,
 * so it is shown to catch what it is for:
 *
 * - `duplicated`: element 2 is delivered again, numbered as a seventh element (index 6, after element 6), and the
 *   run's end counts 7 (as a sender that numbers a re-send anew would): its caller hears 1 2 3 4 5 6 2 and the result,
 *   refused, element 2 heard twice. A weakened check that ignores duplicates must keep it, so the control is shown to
 *   be what the check catches;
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
import { deliveries, forwardedSafety } from "./forwarded-safety.js"

// (the function's elements 100 ms apart, read as ticket27-app.ts is loaded)
process.env.T27_GAP ??= "100"
const { COUNT, Fwd, fwd, stream } = await import("./ticket27-app.js")

let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-forwarded-order-"))
process.on("exit", () => { rmSync(dir, { recursive: true, force: true }) })

// ---------------------------------------------------------------- the reordering (a wrapped Sharding)

const CASES = ["after a later element", "after its end", "toward its caller after its end", "duplicated", "spliced"] as const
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
    // (the forwarder's deliveries; in `toward its caller after its end`, its sends toward its caller instead)
    const caller = hold.mode === "toward its caller after its end"
    if ((caller ? type !== "ShemCall" || k !== "Complete" : type !== "Shem/t27fwd" || k !== "Deliver") || typeof v !== "function") return v
    const original = v as Send
    return (payload: unknown, options?: unknown) => {
      const w = wireOf(payload)
      if (w === undefined) return original.call(t, payload, options)
      if (hold.mode === "duplicated") {
        const as = (x: object, id: string) => ({ ...(payload as object), id, wire: JSON.stringify(x) })
        // (element 2 kept, and delivered again after element 6 as a seventh, index 6; the end counting 7)
        if (nth(w, 2)) hold.send = () => original.call(t, as({ ...w, i: 6 }, `${(payload as { id: string }).id}:again`), options)
        if (nth(w, 6) && hold.send !== undefined && !hold.released) {
          hold.released = true
          const again = hold.send
          return Effect.andThen(original.call(t, payload, options), Effect.suspend(again))
        }
        if (w.t === "end") return original.call(t, as({ ...w, count: 7 }, (payload as { id: string }).id), options)
        return original.call(t, payload, options)
      }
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
      const after = (hold.mode === "after a later element" && nth(w, 3)) || ((hold.mode === "after its end" || caller) && w.t === "end")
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
  // (the mutant: the contract's check over what was heard with its duplicates taken out)
  const weakened = forwardedSafety(sqlite, [{ ...h, elements: [...new Set(elements)] }], COUNT)
  // (when element 2's message was processed, against element 3's and the end's: the order made as meant)
  const at = mode === "toward its caller after its end" ? deliveries(sqlite, "ShemCall", "Complete", true) : deliveries(sqlite)
  const run = elements[0]?.split(":").slice(0, 2).join(":") ?? ""
  const order = typeof at === "string" ? { error: at } : { e2: at(`${run}:2`), e3: at(`${run}:3`), end: at(`end ${run}`) }
  yield* Scope.close(scope, Exit.void)
  return { h, contract, strict, order, weakened }
})
type Order = { readonly error: string } | { readonly e2: bigint | "unsaved" | undefined; readonly e3: bigint | "unsaved" | undefined; readonly end: bigint | "unsaved" | undefined }

const report = (name: string, wrong: ReadonlyArray<string>) => {
  if (wrong.length === 0) { console.log(`ok - ${name}`); return }
  failed = true
  console.log(`not ok - ${name}`)
  for (const w of wrong) console.log(`  ${w}`)
}

const base = await portBlock(CASES.length)
const results = new Map<Case, { h: { what: string; elements: ReadonlyArray<string>; end: string }; contract: Array<string>; strict: Array<string>; order: Order; weakened: Array<string> }>()
for (const [i, mode] of CASES.entries()) {
  const r: unknown = await Effect.runPromise(one(mode, base + i) as unknown as Effect.Effect<unknown, unknown>).catch((e: unknown) => ({ error: e }))
  if (typeof r === "object" && r !== null && "error" in r) { report(`forwarded order: ${mode} ran`, [`the case failed: ${String(r.error)}`]); continue }
  const ran = r as { h: { what: string; elements: ReadonlyArray<string>; end: string }; contract: Array<string>; strict: Array<string>; order: Order; weakened: Array<string> }
  results.set(mode, ran)
  const released = mode === "after a later element" || mode === "after its end" || mode === "toward its caller after its end" ? (hold.released ? "" : " (the held element was not released)") : ""
  console.log(`# ${mode}: heard ${ran.h.elements.join(" ")} -> ${ran.h.end}${released}`)
}
const idx = (h: { elements: ReadonlyArray<string> }) => h.elements.map((e) => Number(e.split(":")[2]))
// (the two orders: made as meant, and put back in order by the forwarder, its end after the last element: both checks
// pass them)
for (const mode of ["after a later element", "after its end", "toward its caller after its end"] as const) {
  const r = results.get(mode)
  if (r === undefined) continue
  const wrong: Array<string> = []
  const got = idx(r.h).join(" ")
  if (got !== "1 2 3 4 5 6") wrong.push(`heard ${got}, not 1 2 3 4 5 6 (in order, each once, decision 462)`)
  if (!r.h.end.startsWith("result ")) wrong.push(`ended ${r.h.end}, not with its run's result`)
  wrong.push(...r.contract.map((w) => `the contract's check refused it: ${w}`))
  wrong.push(...r.strict.map((w) => `the strict check refused it: ${w}`))
  const o = r.order
  if ("error" in o) wrong.push(`the control: ${o.error}`)
  else {
    const later = mode === "after a later element" ? o.e3 : o.end
    if (typeof o.e2 !== "bigint" || typeof later !== "bigint" || !(o.e2 > later)) wrong.push(`the control: element 2's message was not ${mode === "toward its caller after its end" ? "sent toward the caller" : "processed"} after ${mode === "after a later element" ? "element 3's" : "the end's"} (${String(o.e2)} against ${String(later)}): the order was not made as meant`)
  }
  report(`forwarded order: element 2 delivered ${mode}, the forwarder's caller hears 1 2 3 4 5 6 and the run's result (decision 462), kept by both checks`, wrong)
}
// (the controls: refused by the contract's check, each for its reason)
const refused = (mode: Case, why: RegExp) => {
  const r = results.get(mode)
  if (r === undefined) return
  const wrong: Array<string> = []
  if (!r.contract.some((w) => why.test(w))) wrong.push(`the contract's check did not refuse it for ${why}: ${r.contract.join("; ") || "it passed"} (heard ${r.h.elements.join(" ")} -> ${r.h.end})`)
  report(`forwarded order: control, ${mode === "spliced" ? "element 3 another run's" : "element 2 delivered again as a seventh"}, is refused by the contract's check (${r.contract[0] ?? "-"})`, wrong)
}
refused("duplicated", /more than once/)
refused("spliced", /spliced runs/)
// (the mutant: a check that ignores duplicates keeps the duplicated control, so the control is what the check catches)
{
  const r = results.get("duplicated")
  if (r !== undefined) {
    const wrong: Array<string> = []
    if (idx(r.h).join(" ") !== "1 2 3 4 5 6 2" || !r.h.end.startsWith("result ")) wrong.push(`the control: heard ${idx(r.h).join(" ")} -> ${r.h.end}, not 1 2 3 4 5 6 2 and the result (the duplicate was not made as meant)`)
    const weakened = r.weakened
    if (weakened.length > 0) wrong.push(`the weakened check refused it too, for another reason: ${weakened.join("; ")}`)
    report("forwarded order: mutant, a check that ignores duplicates keeps the duplicated control", wrong)
  }
}
process.exit(failed ? 1 : 0)
