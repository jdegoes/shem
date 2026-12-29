/**
 * Ticket 118 F2 (decision 868): what `test/function-table.ts` drives on Effect Cluster. Functions whose runs the test
 * counts and holds, as code/shem/test/function-table-app.ts's are on memory and SQLite.
 *
 * - `cftsafe` and `cftunsafe` (`replay: "unsafe"`) answer `<x>:<run>`, their run counted from 1 across the whole test
 *   (`counts`), so a second run answers otherwise; a run waits while `hold` is set.
 * - `cftstream` emits `e<x>.0` to `e<x>.<n - 1>` (`n` 3 by default), waiting after the first while `hold` is set, and
 *   answers `<x>:<run>`.
 * - `cftloose` returns what its result Schema refuses (a number for a string): CFT10.
 */
import { Cause, Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Fn, ShemProvider } from "shem"

/** What the functions have done: runs begun (all functions, numbered from 1), and the runs begun and ended, each as
 *  `<function>:<x>`. */
export const counts = { runs: 0, begun: [] as Array<string>, ended: [] as Array<string> }
let hold: { readonly wait: Promise<void>; readonly release: () => void } | undefined
/** Hold every run that begins from now (at its first wait) until `release`. */
export const holdRuns = (): void => { let release!: () => void; const wait = new Promise<void>((r) => { release = r }); hold = { wait, release } }
export const release = (): void => { const h = hold; hold = undefined; h?.release() }
export const reset = (): void => { counts.runs = 0; counts.begun = []; counts.ended = []; release() }
const waitHeld = Effect.suspend(() => { const h = hold; return h === undefined ? Effect.void : Effect.promise(() => h.wait) })

const Arg = { x: Schema.Number, n: Schema.optional(Schema.Number) }
export const CftSafe = Fn.define("cftsafe", { argument: Arg, result: Schema.String })
export const CftUnsafe = Fn.define("cftunsafe", { argument: Arg, result: Schema.String, replay: "unsafe" })
export const CftStream = Fn.define("cftstream", { argument: Arg, emits: Schema.String, result: Schema.String })
const one = (name: string) => ({ x }: { readonly x: number }) => Effect.gen(function* () {
  const run = ++counts.runs
  counts.begun.push(`${name}:${x}`)
  yield* waitHeld
  counts.ended.push(`${name}:${x}`)
  return `${x}:${run}`
})
export const cftSafe = Fn.implement(CftSafe)(one("safe"))
export const cftUnsafe = Fn.implement(CftUnsafe)(one("unsafe"))
export const cftStream = Fn.implement(CftStream)(({ x, n }) => Ch.suspend(() => {
  const run = ++counts.runs
  counts.begun.push(`stream:${x}`)
  return Ch.fromAsyncIterable((async function* () {
    for (let i = 0; i < (n ?? 3); i++) {
      if (i === 1 && hold !== undefined) await hold.wait
      yield `e${x}.${i}`
    }
    counts.ended.push(`stream:${x}`)
    return `${x}:${run}`
  })(), (e) => e as never)
}))
export const CftLoose = Fn.define("cftloose", { argument: Arg, result: Schema.String })
export const cftLoose = Fn.implement(CftLoose)(({ x }) => Effect.sync(() => { counts.runs++; counts.begun.push(`loose:${x}`); return x as unknown as string }))
export const functions = Layer.mergeAll(cftSafe, cftUnsafe, cftStream, cftLoose)

/** What a caller heard of a call's end: `v:<value>`, `u:<reason>` for an `Unavailable` (`u:Unconfirmed` one that may
 *  have run), `i` interrupted, `f:<error>` a failure. */
export const describe = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) return `v:${String(exit.value)}`
  const d = exit.cause.reasons.find((r) => Cause.isDieReason(r))
  const defect = d !== undefined && Cause.isDieReason(d) ? d.defect : undefined
  if (defect instanceof ShemProvider.Unavailable) return `u:${defect.reason._tag}`
  if (Cause.hasInterruptsOnly(exit.cause)) return "i"
  const f = exit.cause.reasons.find((r) => Cause.isFailReason(r))
  return f !== undefined && Cause.isFailReason(f) ? `f:${String(f.error)}` : `d:${String(defect)}`
}
