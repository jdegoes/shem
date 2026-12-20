/**
 * A `Cli.app` module's application as a Golem component (ticket 76: the agent entry `shem deploy golem` generates, in
 * `.shem/deploy/golem/src/main.ts`; golem-local's, ticket 57): `hostApp(application)` hosts a module that leaves its
 * provider out, `Cli.app(definitions, implementations)`, with this package's `host`, serving Shem's router at `/shem`.
 * `host` takes the actor implementations as a list and the functions as a Layer; the module has one Layer of both, so
 * it is split, as shem-cloudflare's `hostApp` splits it: built once over a provider that only collects what it hosts
 * (the actor implementations), and given whole as `functions`, over the component's provider with hosting left out
 * (`host` hosts the actors itself). The Layer is built at module load, which Golem runs before any request: one that
 * needs a provider operation then fails the component's initialization.
 *
 *     // the generated entry
 *     import application from "../../../../dist/app.js"
 *     import { hostApp } from "<shem-golem>/src/app-host.ts"
 *     hostApp(application)
 *
 * The router's helper-agent cleanup reads Golem's REST API from the component's environment (`cleanupFromEnv`:
 * `SHEM_GOLEM_API_URL`, `SHEM_GOLEM_API_TOKEN`), and its inspection routes (decision 496) are open to a bearer token
 * when `SHEM_INSPECTION_TOKEN` is set, and off (403) otherwise.
 */
import { Context, Effect, Layer } from "effect"
import { Http, ShemProvider } from "shem"
import { cleanupFromEnv, host } from "./shem-golem.js"

/** What `Cli.app` keeps under its key (`shem/cli`'s `appKey`): the definitions and the Layer. */
interface Made { readonly definitions: ReadonlyArray<unknown>; readonly layer: Layer.Layer<never, unknown, ShemProvider.ShemProvider> }
const appKey = Symbol.for("shem/cli-app")

/** A provider operation the module's Layer used while its actor implementations were collected, which only a request
 *  may do. */
const notWhileCollecting = (what: string) => () => Effect.die(new Error(`the application's Layer ${what} while the component loaded (a component loads with no requests)`))

/** The module's Layer, and the actor implementations it hosts, collected by a provider that keeps them and does
 *  nothing else; throws for a module that is not `Cli.app(definitions, implementations)` or includes its provider.
 *  Shared with `shem deploy golem`'s permission cards (src/generate.mjs), which reads the same implementations. */
export const collectApp = (application: unknown): { readonly layer: Made["layer"]; readonly actors: ReadonlyArray<unknown> } => {
  const made = (application as Record<symbol, unknown> | null | undefined)?.[appKey] as Made | undefined
  if (made === undefined || !Layer.isLayer(made.layer))
    throw new Error("hostApp: the module's default export is not Cli.app(definitions, implementations)")
  const actors: Array<unknown> = []
  const collector: ShemProvider.Provider = {
    platform: "golem",
    host: (impl) => Effect.sync(() => { actors.push(impl) }),
    register: () => Effect.void,
    resolve: () => Effect.void,
    implemented: () => {},
    start: notWhileCollecting("created an actor") as never,
    client: () => { throw new Error("the application's Layer made a client while the component loaded") },
    call: notWhileCollecting("called a function") as never,
    registry: Effect.die(new Error("the application's Layer read the registry while the component loaded")),
    submit: notWhileCollecting("submitted a call") as never,
    attach: notWhileCollecting("attached to a call") as never,
    trigger: notWhileCollecting("triggered a call") as never
  }
  const built = Effect.runSync(Effect.scoped(Layer.build(made.layer.pipe(Layer.provide(Layer.succeed(ShemProvider.ShemProvider, collector))) as unknown as Layer.Layer<never, unknown, never>)))
  if (Context.getOrUndefined(built as Context.Context<ShemProvider.ShemProvider>, ShemProvider.ShemProvider) !== undefined)
    throw new Error("hostApp: this module's Layer includes its provider; leave it out, Cli.app(definitions, implementations), so the Golem component supplies its own")
  return { layer: made.layer, actors }
}

/** What the error of a component whose application fails to start says, for shem-golem's deploy (deploy.mjs's
 *  `DID_NOT_START`), which ends with exit 3 on it instead of waiting for a load that cannot come. */
export const DID_NOT_START = "the application did not start"

/** Hosts the module's application in this component (call it once, at module load). An application that fails to start
 *  (its Layer failing as the component initializes) throws an Error that says `DID_NOT_START` and why. */
export const hostApp = (application: unknown): void => {
  let collected: ReturnType<typeof collectApp>
  try { collected = collectApp(application) }
  catch (e) { throw new Error(`shem: ${DID_NOT_START}: ${e instanceof Error ? e.message : String(e)}`, { cause: e }) }
  const { layer, actors } = collected
  // (the whole Layer as the functions, its actors' hosting left to `host`)
  const functions = layer.pipe(Layer.provide(Layer.effect(ShemProvider.ShemProvider,
    Effect.map(Effect.service(ShemProvider.ShemProvider), (p): ShemProvider.Provider => ({ ...p, host: () => Effect.void })))))
  // (read per request, as `cleanup` is: the component's environment is not there while it is pre-initialized)
  let verifier: { readonly token: string; readonly verify: Http.Verifier } | undefined
  const inspection = (): Http.Verifier | undefined => {
    const token = process.env.SHEM_INSPECTION_TOKEN
    if (token === undefined || token === "") return undefined
    if (verifier?.token !== token) verifier = { token, verify: Http.bearer({ token }) }
    return verifier.verify
  }
  ;(host as unknown as (options: object) => void)({ actors, functions, http: "/shem", cleanup: cleanupFromEnv, inspection })
}
