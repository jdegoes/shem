/**
 * `shem run`: invoke an actor's method from the command line, as Flue's
 * `flue run` runs an agent. An application module default-exports its
 * actor definitions and the Layer that runs them; the command builds the
 * application's `Http.handler`, sends it one request, and prints the answer
 * (a streaming method's elements line by line, as they arrive). So a run
 * means exactly what an HTTP call means: same encoding, statuses and keys.
 *
 *     // app.ts
 *     export default Cli.app([Harness.Harness], env)
 *
 *     shem run ./dist/app.js harness 'upsert:{"instructions":"Help.","workspace":null}' prompt '{"text":"hi"}'
 *
 * The key is the actor id's key (`upsert:` for a singleton). The exit code
 * is 0 for a result, 1 for an error, interruption or defect, 2 for a usage
 * mistake.
 */
import { Cause, Effect, Exit, Layer } from "effect"
import type { ActorDefinitionBase } from "./internal/actor.js"
import type { ActorAvailableOf, ShemProvider } from "./internal/launch.js"
import * as Http from "./Http.js"
import { keySegment } from "./internal/path.js"

/** What an application module default-exports for `shem run`. */
// (generic in its actors: its Layer provides the provider and each of them, so one built by hand is checked as
// `Cli.app` checks it; `Layer<never>` would take any Layer, `Layer<unknown>` would provide every service)
/** The key an application's actors and Layer sit under: only `Cli.app` makes one (a hand-built object, or a
 *  spread with other actors, is no application). */
export const appKey: unique symbol = Symbol.for("shem/cli-app")
// (the bare `App`, an application of some actors, any `Cli.app` value: its Layer is read as providing the provider
// only; a typed one, of the actors its list holds (in any order or form), is a bare one, never the other way)
export type App<Ds extends ReadonlyArray<ActorDefinitionBase<any, any, any>> = never> = [Ds] extends [never] ? AnyApp : TypedApp<Ds[number]>
export interface AnyApp { readonly [appKey]: MadeApp }
export interface TypedApp<D extends ActorDefinitionBase<any, any, any>> { readonly [appKey]: Made<D> }
/** Some application's actors and Layer, as only `Cli.app` makes them: a class private to this module (its type
 *  exported, not its value: no subclass, no `instanceof`), with a private method a spread drops, so an object
 *  written by hand under the key (exported, for declarations), or `Cli.app`'s entry respread, is none. */
class MadeAppClass {
  protected constructor(readonly actors: ReadonlyArray<ActorDefinitionBase<any, any, any>>, readonly layer: Layer.Layer<ShemProvider, unknown, never>) {}
  private made(): true { return true }
}
/** One application's: its Layer provides the provider and each of its actors (invariant in them: an
 *  application of some is not one of others). */
class MadeClass<in out D extends ActorDefinitionBase<any, any, any>> extends MadeAppClass {
  declare readonly layer: Layer.Layer<ShemProvider | ActorAvailableOf<D>, unknown, never>
  private declare readonly d: D
}
export type MadeApp = MadeAppClass
export type Made<D extends ActorDefinitionBase<any, any, any>> = MadeClass<D>
const made = <D extends ActorDefinitionBase<any, any, any>>(actors: ReadonlyArray<D>, layer: Layer.Layer<ShemProvider | ActorAvailableOf<D>, unknown, never>): Made<D> =>
  new (MadeClass as unknown as new (a: typeof actors, l: typeof layer) => Made<D>)(actors, layer)
/** An application for `shem run`: its actor definitions and the Layer
 *  that runs them, which must provide the provider and every listed actor
 *  type (as `Http.handler` requires; a missing one does not compile). */
export const app = <const Ds extends ReadonlyArray<ActorDefinitionBase<any, any, any>>, E>(
  actors: Ds, layer: Layer.Layer<ShemProvider | ActorAvailableOf<Ds[number]>, E, never>
): App<Ds> => ({ [appKey]: made<Ds[number]>(actors, layer) }) as App<Ds>
const isApp = (x: unknown): x is App =>
  typeof x === "object" && x !== null && (x as App)[appKey] instanceof MadeAppClass && Array.isArray((x as App)[appKey].actors) && Layer.isLayer((x as App)[appKey].layer)

const usage = "usage: shem run <module> <actor> <key> <method> [argument as JSON]\n  (the key is the actor id's key: upsert:<constructor argument as JSON>, or upsert: for a singleton)"

/** Run one invocation of `application` and write what it answers; the
 *  answer is the process's exit code. */
// (any application: one of several, `prod ? a : ab`, runs too)
export const run = (application: App, actor: string, key: string, method: string, argument: string | undefined,
  write: (line: string) => void): Promise<number> =>
  Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const handle = yield* (Http.handler(...application[appKey].actors) as Effect.Effect<Http.Handler, never, never>)
    const response = yield* Effect.promise(() => handle(new Request(
      `http://shem/${encodeURIComponent(actor)}/${keySegment(key)}/${encodeURIComponent(method)}`,
      { method: "POST", ...(argument === undefined ? {} : { body: argument }) })))
    if (response.headers.get("content-type") === "application/x-ndjson" && response.body) {
      // each element as it arrives; the last line is the end
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let rest = "", last = ""
      while (true) {
        const { done, value } = yield* Effect.promise(() => reader.read())
        if (done) break
        const lines = (rest + value).split("\n")
        rest = lines.pop() ?? ""
        for (const line of lines) if (line !== "") { write(line); last = line }
      }
      if (rest !== "") { write(rest); last = rest }
      return "result" in (JSON.parse(last || "{}") as object) ? 0 : 1
    }
    write(yield* Effect.promise(() => response.text()))
    return response.status === 200 ? 0 : response.status === 400 || response.status === 404 ? 2 : 1
  })).pipe(Effect.provide(application[appKey].layer as unknown as Layer.Layer<never>), Effect.exit, Effect.map((exit) => {
    if (Exit.isSuccess(exit)) return exit.value
    // the application did not start (its Layer failed): say why, without a stack
    console.error(`shem run: the application did not start: ${Cause.pretty(exit.cause).split("\n")[0]}`)
    return 1
  })))

/** The command: `shem run <module> <actor> <key> <method> [argument]`. */
export const main = async (args: ReadonlyArray<string>, load: (module: string) => Promise<{ readonly default?: unknown }>): Promise<number> => {
  const [command, module, actor, key, method, argument, ...extra] = args
  if (command !== "run" || !module || !actor || key === undefined || !method || extra.length > 0) { console.error(usage); return 2 }
  if (key === "") { console.error(`shem run: an empty key; a singleton's key is upsert:\n${usage}`); return 2 }
  let loaded: { readonly default?: unknown }
  try { loaded = await load(module) } catch (e) { console.error(`shem run: cannot load ${module}: ${e instanceof Error ? e.message : String(e)}`); return 2 }
  if (!isApp(loaded.default)) { console.error(`shem run: ${module} does not default-export Cli.app(definitions, layer)`); return 2 }
  return run(loaded.default, actor, key, method, argument, (line) => { console.log(line) })
}
