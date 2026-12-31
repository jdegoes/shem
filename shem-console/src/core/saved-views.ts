/**
 * Saved views (C7, ticket 200): a list's view (its query, its state columns and its sort, `ListView`) on a list
 * screen, named and kept, shown in the sidebar under "Saved views", and each one a link (`routes.ts`), so a view is
 * opened from the sidebar, from its link in the browser's address, or from `shem console <link>`.
 *
 * Where they are kept is the host's (`ViewStore`): the web backend keeps them in the user's own file
 * (`$SHEM_CONSOLE_VIEWS`, default `~/.config/shem/console-views.json`), one list per connection name; the default store
 * keeps them in memory (the terminal until #345, the unit world). Sharing a view to the project file is #197's.
 *
 * The console's copy of the list is an Atom (`savedViewsAtom`) that `LoadViews` and `SaveView` write; the frame reads
 * it for the sidebar. Copying a link goes through `Clipboard`, the host's (the browser's clipboard), as `CopyText`.
 */
import { Context, Effect, Schema } from "effect"
import { Atom, AtomRegistry } from "effect/reactivity"
import { Command, UiSchema } from "effect/ui"
import { copy } from "./copy.ts"
import { linkOf, readLink } from "./routes.ts"
import { isFloor, Screen } from "./screen.ts"

/** A saved view: its name, and the list it opens (a list screen with its view), on a connection by name. */
export const SavedView = Schema.Struct({ name: Schema.String, connection: Schema.String, screen: Screen })
export type SavedView = typeof SavedView.Type

export const SavedViews = Schema.Array(SavedView)
export type SavedViews = typeof SavedViews.Type

/** A view's link: the route of its list on its connection. */
export const viewLink = (view: SavedView): string => linkOf({ connection: view.connection, screen: view.screen })

/** A view read back from its name and link; `undefined` when the link names no list or no connection. */
export const viewFromLink = (name: string, link: string): SavedView | undefined => {
  const read = readLink(link)
  return read.connection === undefined || !isFloor(read.screen) || read.problems.length > 0 ? undefined : { name, connection: read.connection, screen: read.screen }
}

/** A name a view may have: not empty, at most 60 characters, one line. */
export const nameProblem = (name: string): string | null =>
  name.trim() === "" ? copy.views.noName : Array.from(name.trim()).length > 60 ? copy.views.tooLong : /[\n\r]/.test(name) ? copy.views.oneLine : null

/** `views` with `view` saved: one of the same name on the same connection is replaced, in its place. */
export const saved = (views: SavedViews, view: SavedView): SavedViews => {
  const v = { ...view, name: view.name.trim() }
  const at = views.findIndex((x) => x.connection === v.connection && x.name === v.name)
  return at < 0 ? [...views, v] : views.map((x, i) => (i === at ? v : x))
}

/** The views of `connection`, in the order they were saved. */
export const viewsOn = (views: SavedViews, connection: string): SavedViews => views.filter((v) => v.connection === connection)

/** The saved view a list shows, if its screen is one (the same list and view on the same connection). */
export const viewShown = (views: SavedViews, connection: string, screen: Screen): SavedView | undefined =>
  views.find((v) => v.connection === connection && JSON.stringify(v.screen) === JSON.stringify(screen))

// ---------------------------------------------------------------- where they are kept

export interface ViewStoreShape {
  readonly load: Effect.Effect<SavedViews, string>
  readonly save: (views: SavedViews) => Effect.Effect<void, string>
}

/** The host's store of saved views; by default, memory (lost when the console ends). */
export const ViewStore = Context.Reference<ViewStoreShape>("shem-console/ViewStore", {
  defaultValue: () => {
    let kept: SavedViews = []
    return { load: Effect.sync(() => kept), save: (views) => Effect.sync(() => { kept = views }) }
  }
})

/** The console's copy of the saved views. */
export const savedViewsAtom = Atom.make<SavedViews>([]).pipe(Atom.keepAlive)

export const ViewsMessage = UiSchema.TaggedEnum({
  LoadedViews: { views: SavedViews },
  SavedView: { view: SavedView },
  FailedViews: { message: Schema.String }
})
export type ViewsMessage = typeof ViewsMessage.Type

/** The views read from the store, into the Atom. */
export class LoadViews extends Command.Service<LoadViews>()("shem-console/LoadViews", { success: ViewsMessage }) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const store = yield* ViewStore
    const registry = yield* AtomRegistry.AtomRegistry
    return () => store.load.pipe(
      Effect.tap((views) => Effect.sync(() => registry.set(savedViewsAtom, views))),
      Effect.map((views) => ViewsMessage.LoadedViews({ views })),
      Effect.catch((message: string) => Effect.succeed(ViewsMessage.FailedViews({ message }))))
  }))
}

/** `view` saved: the store written, then the Atom. */
export class SaveView extends Command.Service<SaveView>()("shem-console/SaveView", { args: { view: SavedView }, success: ViewsMessage }) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const store = yield* ViewStore
    const registry = yield* AtomRegistry.AtomRegistry
    return ({ view }) => Effect.gen(function*() {
      const current = yield* store.load
      const next = saved(current, view)
      yield* store.save(next)
      registry.set(savedViewsAtom, next)
      return ViewsMessage.SavedView({ view })
    }).pipe(Effect.catch((message: string) => Effect.succeed(ViewsMessage.FailedViews({ message }))))
  }))
}

// ---------------------------------------------------------------- copying a link

export interface ClipboardShape {
  readonly write: (text: string) => Effect.Effect<void, string>
}

/** The host's clipboard; by default, the last text kept in memory (`copied`), for a host with none. */
export const copied: { text: string | null } = { text: null }
export const Clipboard = Context.Reference<ClipboardShape>("shem-console/Clipboard", {
  defaultValue: () => ({ write: (text) => Effect.sync(() => { copied.text = text }) })
})

export const CopyMessage = UiSchema.TaggedEnum({ Copied: { text: Schema.String }, FailedCopy: { message: Schema.String } })
export type CopyMessage = typeof CopyMessage.Type

export class CopyText extends Command.Service<CopyText>()("shem-console/CopyText", { args: { text: Schema.String }, success: CopyMessage }) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const clipboard = yield* Clipboard
    return ({ text }) => clipboard.write(text).pipe(
      Effect.as(CopyMessage.Copied({ text })),
      Effect.catch((message: string) => Effect.succeed(CopyMessage.FailedCopy({ message }))))
  }))
}
