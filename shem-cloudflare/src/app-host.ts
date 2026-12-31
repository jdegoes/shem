/**
 * A `Cli.app` module's application as a Worker (ticket 57's `--provider cloudflare-local`; the entry ticket 75's
 * `deploy cloudflare` generates): `hostApp(application)` gives `host`'s `{ ShemActor, worker }` for a module that
 * leaves its provider out, `Cli.app(definitions, implementations)`. `host` takes the actor implementations as a list
 * and the functions as a Layer; the module has one Layer of both, so it is split: built once over a provider that only
 * collects what it hosts (the actor implementations), and given whole as `functions`, over the Worker's provider with
 * hosting left out (`host` hosts the actors itself).
 *
 *     // the generated entry
 *     import application from "./app.js"
 *     import { hostApp } from "shem-cloudflare/app-host"
 *     const { ShemActor, worker } = hostApp(application)
 *     export { ShemActor }
 *     export default worker
 */
import { Context, Effect, Layer } from "effect"
import { type Http, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"

/** What `Cli.app` keeps under its key (`shem/cli`'s `appKey`): the definitions, the Layer and the inspection routes'
 *  verifier (`Cli.app`'s `inspection`). */
interface Made {
  readonly definitions: ReadonlyArray<unknown>
  readonly layer: Layer.Layer<never, unknown, ShemProvider.ShemProvider>
  readonly inspection?: Http.Verifier | undefined
}
const appKey = Symbol.for("shem/cli-app")
/** Who may use the inspection routes (decision 496), as `shem serve` decides it (its `InspectionMode`): `open`, anyone
 *  (bound to loopback, or a command in process); `module`, what the module's verifier (`Cli.app`'s `inspection`)
 *  accepts, none without one (403); `off`, no one (403). */
export type InspectionMode = "open" | "module" | "off"
const MODES: ReadonlyArray<unknown> = ["open", "module", "off"]
/** `host`'s `inspection` for a mode (ticket 413): the module's verifier only in `module`. */
const inspectionFor = (mode: InspectionMode, own: Http.Verifier | undefined): Http.Verifier | undefined =>
  mode === "open" ? (_request, _body) => Effect.succeed(true) : mode === "module" ? own : undefined

/** A provider operation the module's Layer used while its actor implementations were collected, which only a request
 *  may do. */
const notWhileCollecting = (what: string) => () => Effect.die(new Error(`the application's Layer ${what} while the Worker started (a Worker starts with no requests)`))

/** `options.inspection`: who may use the inspection routes (cloudflare-local's entry gives `serve`'s mode, or `open`
 *  for a command in process, ticket 413); left out, none may (403), as a deployed Worker's entry has it. */
export const hostApp = (application: unknown, options?: { readonly inspection?: InspectionMode }) => {
  const made = (application as Record<symbol, unknown> | null | undefined)?.[appKey] as Made | undefined
  if (made === undefined || !Layer.isLayer(made.layer))
    throw new Error("hostApp: the module's default export is not Cli.app(definitions, implementations)")
  const mode = options?.inspection
  if (mode !== undefined && !MODES.includes(mode)) throw new Error(`hostApp: inspection ${JSON.stringify(mode)} is not "open", "module" or "off"`)
  const inspection = mode === undefined ? undefined : inspectionFor(mode, made.inspection)
  // (the actor implementations its Layer hosts, collected by a provider that keeps them and does nothing else)
  const actors: Array<unknown> = []
  const collector: ShemProvider.Provider = {
    platform: "cloudflare",
    host: (impl) => Effect.sync(() => { actors.push(impl) }),
    register: () => Effect.void,
    resolve: () => Effect.void,
    implemented: () => {},
    start: notWhileCollecting("created an actor") as never,
    client: () => { throw new Error("the application's Layer made a client while the Worker started") },
    call: notWhileCollecting("called a function") as never,
    registry: Effect.die(new Error("the application's Layer read the registry while the Worker started")),
    submit: notWhileCollecting("submitted a call") as never,
    attach: notWhileCollecting("attached to a call") as never,
    trigger: notWhileCollecting("triggered a call") as never
  }
  const built = Effect.runSync(Effect.scoped(Layer.build(made.layer.pipe(Layer.provide(Layer.succeed(ShemProvider.ShemProvider, collector))) as unknown as Layer.Layer<never, unknown, never>)))
  if (Context.getOrUndefined(built as Context.Context<ShemProvider.ShemProvider>, ShemProvider.ShemProvider) !== undefined)
    throw new Error("hostApp: this module's Layer includes its provider; leave it out, Cli.app(definitions, implementations), so the Worker supplies its own")
  // (the whole Layer as the functions, its actors' hosting left to `host`)
  const functions = made.layer.pipe(Layer.provide(Layer.effect(ShemProvider.ShemProvider,
    Effect.map(Effect.service(ShemProvider.ShemProvider), (p): ShemProvider.Provider => ({ ...p, host: () => Effect.void })))))
  return (host as unknown as (options: object) => ReturnType<typeof host>)({ actors, functions, ...(inspection === undefined ? {} : { inspection }) })
}
