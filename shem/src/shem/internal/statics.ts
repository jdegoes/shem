/**
 * What an actor type's implementation states, served read-only by the inspection routes without waking an actor:
 * its modes and the transitions it declares (ticket 511, `GET /<actor>?modes`), and the functions and actor types it
 * may call and create (ticket 512, `GET /<actor>?permissions`). Read from the implementation the
 * router's provider hosts (`Provider.implementationOf`), which the definition alone does not carry: a definition has
 * methods, and its implementation the modes.
 *
 * Nothing here is Node's: Golem and Cloudflare bundle it.
 */
import type { ActorDefinitionBase } from "./actor.js"
import { nextOf } from "./implement.js"
import { permissions, type Permissions } from "./launch.js"
import { isInlineMode, MODES, type AnyDef, type Slots } from "./node.js"

/** What a mode that is a call calls: a function (a creation is `create:<actor>`, a core capability `shem.<name>`), or
 *  an actor type's method. */
export type ModeTarget =
  | { readonly kind: "function"; readonly name: string }
  | { readonly kind: "method"; readonly actor: string; readonly method: string }
/**
 * One mode of a machine, in its `modes` record's order:
 *
 * - `name`: its key, the name `enter` takes and `inspect`'s `mode.name` gives;
 * - `kind`: `data` (written as its Schema: it holds data and never ends), `call` (a function's or a method's
 *   definition, or `Call.handled`'s: entering starts it, leaving interrupts it) or `machine` (`Mode.make`);
 * - `target`: for a call, what it calls;
 * - `next`: where its end moves, as its machine's `next` declares it: a mode's name, or a record from the result's
 *   `_tag` to a mode's name (left out: no declared move; a handler may still `enter` any mode, which is code, not
 *   stated, and not served);
 * - `modes`: its own modes, for a machine or a handled call that has them (else none).
 */
export interface ModeShape {
  readonly name: string
  readonly kind: "data" | "call" | "machine"
  readonly target?: ModeTarget
  readonly next?: string | Readonly<Record<string, string>>
  readonly modes: ReadonlyArray<ModeShape>
}
/** The mode route's 200 body: the actor type's name and its own modes (none, for a type without modes). */
export interface ModesBody { readonly actor: string; readonly modes: ReadonlyArray<ModeShape> }

const targetOf = (t: { readonly name: unknown; readonly owner: unknown }): ModeTarget =>
  t.owner === "" ? { kind: "function", name: String(t.name) } : { kind: "method", actor: String(t.owner), method: String(t.name) }
/** The modes of a machine node: its modes slot's cases, each with its own, recursively. */
const modesOf = (d: AnyDef): ReadonlyArray<ModeShape> => {
  const slot = ((d.children ?? {}) as Slots)[MODES]
  if (slot === undefined || slot.kind !== "modes") return []
  const next = nextOf(d)
  return Object.entries(slot.cases as Record<string, AnyDef>).map(([name, c]) => {
    const kind = isInlineMode(c) ? "data" : c.role === "request" ? "call" : "machine"
    const rule = next !== undefined && Object.hasOwn(next, name) ? next[name] : undefined
    return {
      name, kind,
      ...(kind === "call" && c.target !== undefined ? { target: targetOf(c.target as never) } : {}),
      ...(rule === undefined ? {} : { next: typeof rule === "string" ? rule : { ...(rule as Record<string, string>) } }),
      modes: kind === "data" ? [] : modesOf(c)
    }
  })
}
/** An implementation's modes, as `GET /<actor>?modes` answers them (ticket 511): the same on every provider, from the
 *  implementation alone (no actor is asked or woken). */
export const modesBody = (impl: AnyDef & { readonly definition: ActorDefinitionBase<any, any, any> }): ModesBody =>
  ({ actor: impl.definition.name as string, modes: modesOf(impl) })

/** The refusal of a route that reads an implementation (`what`, as the route names it: `modes`), where the router's
 *  provider does not host the actor type (`Http.handler` over `Http.provider`, a type another Golem component hosts):
 *  501, as every router answers it. */
export const notHosted = (platform: string, actor: string, what: string) => ({
  error: `this server's provider (${platform}) does not host ${actor}: its ${what} are its implementation's, which only the server hosting it has`,
  unsupported: what,
  instead: `the router of the server that hosts ${actor}`
})

/** An implementation's static graph, as `GET /<actor>?permissions` answers it (ticket 512): the actor type's name and
 *  `Actor.permissions` of the implementation, as it is: the functions it may call, the actor types whose methods it
 *  may call, the actor types it may create and the core capabilities it uses, each sorted and once, from every place
 *  a request is declared (its methods, its method machines, its modes at every depth). Only what is declared: which
 *  actor of a type a call reaches is chosen at run time, so no key is served. */
export interface PermissionsBody extends Permissions { readonly actor: string }
export const permissionsBody = (impl: AnyDef & { readonly definition: ActorDefinitionBase<any, any, any> }): PermissionsBody =>
  ({ actor: impl.definition.name as string, ...permissions(impl as never) })
