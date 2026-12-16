/**
 * The deploy property's model and case (ticket 13, decision 409), shared by every provider's deploy property
 * (`properties/deploys.ts` here, `shem-cluster/test/properties-deploys.ts`; `shem/test-properties/deploys`). A provider
 * gives the case its actors (`deploys-app.ts`, or its copy), Shem's `Actor` and `Invocation`, and `deployed`: a
 * provider of a version's code over the case's one store, running a program and then stopped.
 *
 * Every case starts on v1: an actor takes a state (n = 5), an invocation of `hold` and one of `watch` are opened and
 * kept by receipts, and `watch` has one element (1). Then one or two deploys follow, each of any version (v1, a field
 * added, renamed by a transform, a field removed with or without a transform, a field's type changed, `hold`
 * removed). After each deploy the case calls `add` once (or sees it refused) and, where the actor is hosted, pushes an
 * element (the deploy's number + 1, scaled by the version); after the last it releases `hold` and stops `watch`, and
 * attaches both receipts with the definition the last code has.
 *
 * The model: which state shapes each version reads (strictly: a key its Schema does not declare is an error), so
 * whether each deploy hosts the actor, and so the state it ends with (5, plus one for each deploy that hosted it), and
 * each receipt's elements and end. An end comes once, the first wins: `Unavailable` naming its state from a deploy that
 * could not read the snapshot (which it leaves as it was, so a later deploy may read it), `Unavailable` "no such method
 * hold" from one without `hold`, and the result of the last deploy's code (scaled by its version) otherwise. A
 * receipt of `hold` attached by code without `hold` dies with `Unavailable` "no such method hold" whatever its record
 * holds (that code cannot read it). A call to an actor that is not hosted dies with `Unavailable`.
 */
import { Effect } from "effect"
import * as Ch from "effect/Channel"

export const VERSIONS = ["v1", "compatible", "renamed", "dropped", "droppedFixed", "incompatible", "removed"] as const
export type Version = typeof VERSIONS[number]
const scaleOf = (v: Version): number => v === "v1" ? 1 : 100
/** The shape of the state a version writes. */
const shapeOf = (v: Version): string => ({ v1: "v1", compatible: "added", removed: "added", renamed: "renamed", dropped: "dropped", droppedFixed: "dropped", incompatible: "retyped" })[v]
/** The shapes a version's Schema reads. */
const READS: Record<Version, ReadonlyArray<string>> = {
  v1: ["v1"], compatible: ["v1", "added"], removed: ["v1", "added"], renamed: ["renamed", "v1"],
  dropped: ["dropped"], droppedFixed: ["dropped", "v1"], incompatible: ["retyped"]
}
export interface Heard { readonly elements: ReadonlyArray<unknown>; readonly end: string }
export interface Expected { readonly hosted: ReadonlyArray<boolean>; readonly n: number | undefined; readonly hold: Heard; readonly watch: Heard }
/** An open invocation's end when its actor's state does not decode (it ran, under the earlier code). */
export const STATE = "unavailable (ran): its state does not decode under the current Schemas"
/** A new call's end then (it did not run). */
export const STATE_CALL = "unavailable (not run): its state does not decode under the current Schemas"

/** What the model says a case of `deploys` (after v1) ends with. */
export const model = (deploys: ReadonlyArray<Version>): Expected => {
  let shape = "v1", n = 5
  let hold: { end?: string } = {}
  const watch: { elements: Array<unknown>; end?: string } = { elements: [1] }
  const hosted: Array<boolean> = []
  deploys.forEach((v, i) => {
    const last = i === deploys.length - 1
    const reads = READS[v].includes(shape)
    hosted.push(reads)
    if (!reads) {
      // (not hosted: each open invocation's caller hears `Unavailable`; the snapshot stays as it was)
      hold.end ??= STATE
      watch.end ??= STATE
      return
    }
    if (v === "removed") hold.end ??= "unavailable (ran): no such method hold"
    n += 1
    shape = shapeOf(v)
    if (watch.end === undefined) watch.elements.push((i + 2) * scaleOf(v))
    if (last) {
      if (v !== "removed") hold.end ??= `ok ${(n + 1) * scaleOf(v)}`
      watch.end ??= `ok ${scaleOf(v)}`
    }
  })
  if (deploys[deploys.length - 1] === "removed") hold = { end: "unavailable (ran): no such method hold" }
  return { hosted, n: hosted[hosted.length - 1] ? n : undefined, hold: { elements: [], end: hold.end ?? "open" }, watch: { elements: watch.elements, end: watch.end ?? "open" } }
}

/** The actors and Shem modules a provider's case runs with (its own copies). */
export interface Kit {
  readonly Actor: { readonly client: (d: any) => (id: any) => any }
  readonly Invocation: { readonly attach: (d: any) => (receipt: any) => any }
  readonly Counter: unknown
  readonly CounterLess: unknown
  readonly describe: (exit: any) => string
}
export type Deployed = <A>(v: Version, program: Effect.Effect<A, unknown, any>) => Effect.Effect<A, unknown>

/** One case: v1, then `deploys`; a failure's reason, or undefined. */
export const deploysCase = (kit: Kit, deploys: ReadonlyArray<Version>, deployed: Deployed): Effect.Effect<string | undefined, unknown> => {
  const { Actor, Invocation, Counter, CounterLess, describe } = kit
  const id = { id: "p" }
  const definitionOf = (v: Version) => v === "removed" ? CounterLess : Counter
  const attached = (d: unknown, receipt: unknown) => Effect.gen(function* () {
    const call = (yield* (Invocation.attach(d)(receipt) as Effect.Effect<unknown>)) as unknown
    const elements: Array<unknown> = []
    const exit = yield* Effect.exit(Effect.timeout(Effect.isEffect(call) ? call as Effect.Effect<unknown, unknown> : Ch.runForEach(call as never, (e: unknown) => Effect.sync(() => { elements.push(e) })) as Effect.Effect<unknown, unknown>, "3 seconds"))
    return { elements, end: describe(exit) } as Heard
  })
  const want = model(deploys)
  return Effect.gen(function* () {
    const receipts = yield* deployed("v1", Effect.gen(function* () {
      const c = Actor.client(Counter)(id)
      yield* c.add({ by: 5 })
      const hold = yield* c.hold.submit(), watch = yield* c.watch.submit()
      yield* c.push({ x: 1 })
      return { hold, watch } as { hold: unknown; watch: unknown }
    }))
    let n: number | undefined
    let holdHeard: Heard | undefined, watchHeard: Heard | undefined
    for (const [i, v] of deploys.entries()) {
      const last = i === deploys.length - 1
      const got: { added: string; hold?: Heard; watch?: Heard; n?: number } = yield* deployed(v, Effect.gen(function* () {
        const c = Actor.client(definitionOf(v))(id)
        const added = describe(yield* Effect.exit(c.add({ by: 1 }) as Effect.Effect<unknown, unknown>))
        if (added.startsWith("ok ")) {
          yield* c.push({ x: i + 2 })
          if (last) { if (v !== "removed") yield* c.release({ x: 1 }); yield* c.stop() }
        }
        if (!last) return { added }
        // (after the last: the receipts, attached with the definition this code has)
        const d = definitionOf(v)
        return { added, hold: yield* attached(d, receipts.hold), watch: yield* attached(d, receipts.watch), n: added.startsWith("ok ") ? Number(added.slice(3)) : undefined }
      }))
      const hostedHere = got.added.startsWith("ok ")
      if (hostedHere !== want.hosted[i]) return `deploy ${i + 1} (${v}) ${hostedHere ? "hosted" : "did not host"} the actor (its add: ${got.added}); the model says it ${want.hosted[i] ? "does" : "does not"}`
      if (!hostedHere && !got.added.startsWith(STATE_CALL)) return `deploy ${i + 1} (${v}) refused a call with ${got.added}, not ${STATE_CALL}`
      if (last) { n = got.n; holdHeard = got.hold; watchHeard = got.watch }
    }
    if (n !== want.n) return `the state ended ${n}, the model says ${want.n}`
    const norm = (h: Heard | undefined) => h === undefined ? undefined : { elements: h.elements, end: h.end.startsWith(STATE) ? STATE : h.end.replace(/^failed .*Timeout.*/s, "open") }
    if (JSON.stringify(norm(holdHeard)) !== JSON.stringify(want.hold)) return `hold's receipt heard ${JSON.stringify(holdHeard)}, the model says ${JSON.stringify(want.hold)}`
    if (JSON.stringify(norm(watchHeard)) !== JSON.stringify(want.watch)) return `watch's receipt heard ${JSON.stringify(watchHeard)}, the model says ${JSON.stringify(want.watch)}`
    return undefined
  })
}
