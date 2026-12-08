/**
 * The property runner shared by the suites in this folder, over Effect's
 * `effect/Arbitrary` (generation, seeded runs, shrinking).
 *
 * Each property prints `ok - <name>` or `not ok - <name>` with its shrunk
 * counterexample. A property answers, for one generated case, `undefined`
 * (it holds) or a `Failure`: why, and, when the failure is one of a known
 * root cause, that cause's name (its bucket). One property is checked as
 * several: once for failures of no known cause (which must not occur), and
 * once per known cause, so each known bug is shown with its own shrunk
 * counterexample while the rest of the property still guards everything
 * else. A known cause's check is marked `# TODO` (it does not fail the
 * file); when no case of it is met, it says so (once the bug is fixed, remove
 * its mark).
 *
 * Environment:
 * - `SHEM_PROPERTY_RUNS`: runs per property (default: each property's own,
 *   small enough for `npm test`); raise it for a long sweep.
 * - `SHEM_PROPERTY_SEED`: the seed (default `shem`), so runs are repeatable.
 */
import { Arbitrary, Cause, Context, Effect, Exit, Schema } from "effect"
import * as Ch from "effect/Channel"
import { inspect } from "node:util"

/** Runs for a property: its default, or `SHEM_PROPERTY_RUNS`. */
export const runs = (byDefault: number): number => {
  const n = Number(process.env.SHEM_PROPERTY_RUNS)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : byDefault
}
/** Whether a long sweep was asked for (more runs than the defaults). */
export const sweeping = (): boolean => Number(process.env.SHEM_PROPERTY_RUNS) > 0
export const seed = process.env.SHEM_PROPERTY_SEED ?? "shem"

/** Why a case fails, and the known root cause it is one of, if any. */
export interface Failure { readonly reason: string; readonly bucket?: string }
export const fail = (reason: string, bucket?: string): Failure => bucket === undefined ? { reason } : { reason, bucket }

/** A known root cause: its bucket name, and what the report says of it. */
export interface Known { readonly bucket: string; readonly note: string }

let unknownFailures = 0
export const failedAny = () => unknownFailures > 0
/** Fails the file (a check outside `property`, such as a shape never generated: shapes.ts). */
export const markFailed = (): void => { unknownFailures++ }

/** A value, shown in full (undefined, -0 and NaN as themselves). */
export const show = (v: unknown): string => inspect(v, { depth: 12, breakLength: 160, maxArrayLength: 20, maxStringLength: 200 })

export interface PropertyOptions<A> {
  readonly runs: number
  readonly size?: number
  readonly maxShrinks?: number
  /** How the report shows a case (default: `show`). */
  readonly display?: (a: A) => string
  /** Root causes already known: each is checked on its own, as a marked (TODO) property. */
  readonly known?: ReadonlyArray<Known>
  /** A time limit per check (default 90 seconds). */
  readonly limit?: string
  /** Simpler cases than this one: after Effect's shrinking, a greedy pass keeps any that still fails the same way. */
  readonly shrink?: (a: A) => ReadonlyArray<A>
}

/**
 * Check `property` over `arbitrary`: once for unknown failures, then once per
 * known root cause. Prints one line per check.
 */
export const property = <A, R = never>(name: string, arbitrary: Arbitrary.Arbitrary<A>,
  check: (a: A) => Failure | undefined | Effect.Effect<Failure | undefined, never, R>, options: PropertyOptions<A>): Effect.Effect<void, never, R> =>
  Effect.gen(function* () {
    const display = options.display ?? show
    const asEffect = (a: A) => { const r = check(a); return Effect.isEffect(r) ? r : Effect.succeed(r) }
    /** One check: the cases it counts as failing. */
    const run = (label: string, counts: (f: Failure) => boolean, known?: Known) => Effect.gen(function* () {
      const exit = yield* Effect.exit(Arbitrary.checkEffect(arbitrary, (a) => Effect.flatMap(asEffect(a), (f) => f !== undefined && counts(f) ? Effect.fail(f) : Effect.succeed(true)),
        { runs: options.runs, seed, ...(options.size !== undefined ? { size: options.size } : {}), maxShrinks: options.maxShrinks ?? 200 }).pipe(Effect.timeout((options.limit ?? "90 seconds") as never)))
      const mark = known ? ` # TODO known: ${known.note}` : ""
      if (Exit.isFailure(exit)) {
        if (!known) unknownFailures++
        console.log(`not ok - ${label}${mark}\n  the check itself failed: ${Cause.pretty(exit.cause).split("\n").slice(0, 12).join("\n  ")}`)
        return
      }
      const r = exit.value
      if (r._tag === "Passed") { console.log(`ok - ${label}${known ? ` # TODO known, not met in these runs (once fixed, remove the mark)` : ""}`); return }
      if (r._tag === "Falsified") {
        if (!known) unknownFailures++
        let input = r.shrunkInput
        let failure = r.failure._tag === "PropertyError" ? r.failure.error as Failure : undefined
        let shrinks = r.shrinks
        if (options.shrink) {
          // greedy: the first simpler candidate failing in this check, until none does (bounded)
          for (let tries = 0, moved = true; moved && tries < 400;) {
            moved = false
            for (const c of options.shrink(input)) {
              if (++tries >= 400) break
              const f = yield* asEffect(c)
              if (f !== undefined && counts(f)) { input = c; failure = f; shrinks++; moved = true; break }
            }
          }
        }
        const why = failure ? failure.reason : "returned false"
        console.log(`not ok - ${label}${mark}\n  counterexample (shrunk ${shrinks} times, after ${r.runs} runs): ${display(input).split("\n").join("\n    ")}\n  why: ${why.split("\n").join("\n    ")}`)
        return
      }
      if (!known) unknownFailures++
      console.log(`not ok - ${label}${mark}\n  ${r._tag}: ${show(r)}`)
    })
    yield* run(name, (f) => f.bucket === undefined)
    for (const k of options.known ?? []) yield* run(`${name} [${k.bucket}]`, (f) => f.bucket === k.bucket, k)
  })

/** An Arbitrary choosing among these, the first preferred when shrinking. */
export const oneOf = <A>(...arbitraries: ReadonlyArray<Arbitrary.Arbitrary<A>>): Arbitrary.Arbitrary<A> =>
  Arbitrary.flatMap(Arbitrary.schema(Schema.Literals(arbitraries.map((_, i) => i) as never) as never) as Arbitrary.Arbitrary<number>, (i) => arbitraries[i]!)
/** One of these values, the first preferred when shrinking. */
export const elementOf = <A>(values: ReadonlyArray<A>): Arbitrary.Arbitrary<A> =>
  Arbitrary.map(Arbitrary.schema(Schema.Literals(values.map((_, i) => i) as never) as never) as Arbitrary.Arbitrary<number>, (i) => values[i]!)
/** An integer in [min, max], shrinking towards min. */
export const int = (min: number, max: number): Arbitrary.Arbitrary<number> => elementOf(Array.from({ length: max - min + 1 }, (_, i) => min + i))

/** Ends the process: non-zero if a property failed for a cause not known. */
export const finish = (program: Effect.Effect<void, unknown, never>): void => {
  Effect.runPromise(program).then(() => process.exit(failedAny() ? 1 : 0), (e) => { console.error(e); process.exit(1) })
}

/** A JSON value through JSON text, as the wire and the store carry it. */
export const viaText = (j: unknown): unknown => { const t = JSON.stringify(j); return t === undefined ? undefined : JSON.parse(t) }
/**
 * Whether two values are the same: primitives by `Object.is`, arrays element
 * by element, objects key by key (own keys, a key holding undefined unlike
 * one missing; prototypes ignored). `nullish`: undefined reads as null;
 * `zero`: -0 reads as 0 (to tell known causes apart).
 */
export const same = (a: unknown, b: unknown, ignoring: { readonly nullish?: boolean; readonly zero?: boolean } = {}): boolean => {
  const norm = (x: unknown) => x === undefined && ignoring.nullish ? null : Object.is(x, -0) && ignoring.zero ? 0 : x
  a = norm(a); b = norm(b)
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i], ignoring))
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime())
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    // (ignoring nullish: a key holding undefined or null reads as missing)
    const held = (o: object) => Object.keys(o).filter((k) => !(ignoring.nullish && ((o as Record<string, unknown>)[k] ?? undefined) === undefined)).sort()
    const ka = held(a), kb = held(b)
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], ignoring))
  }
  return Object.is(a, b)
}

/**
 * A client whose calls each run through `run`, which provides a context (read when each call is made, so a
 * restart's new context serves later calls). Clients are values whose calls need the provider (decision 346); a test that
 * holds one outside that provider's scope binds it here.
 */
export const inContext = <C extends object>(client: C, run: (e: Effect.Effect<any, any, any>) => Effect.Effect<any, any>): C => {
  const bind = (r: unknown): unknown => Effect.isEffect(r) ? run(r)
    : Ch.isChannel(r) ? Ch.unwrap(run(Effect.map(Effect.context<never>(), (ctx) => Ch.provide(r, ctx))))
    : r
  const method = (f: any) =>
    Object.assign((...a: Array<unknown>) => bind(f(...a)), Object.fromEntries(["trigger", "triggerAt", "submit"]
      .filter((k) => typeof f[k] === "function").map((k) => [k, (...a: Array<unknown>) => bind(f[k](...a))])))
  return new Proxy(client, { get: (t, k, rcv) => { const v = Reflect.get(t, k, rcv); return typeof v === "function" ? method(v) : v } })
}
