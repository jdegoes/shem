/**
 * Deep links (C7): a route is a connection, by its name, and a screen with all of its view state (an actor's tab);
 * its link is the path the browser's address shows and the terminal takes as its argument:
 *
 *     /?connection=<name>                              the actor list
 *     /actors/<type>?connection=<name>                 the actors of one type
 *     /events?connection=<name>                        the events tail
 *     /connect?connection=<name>                       Connect (C1 to C3)
 *     /actors/<type>/<key>?tab=events&connection=<name>  an actor, on a tab (none: State; ticket 202: any of the
 *                                                       guide's, history, modes, invocations, timers, outbox, graph,
 *                                                       agent, which the screen holds as `at`)
 *     /?q=<query>&cols=<path>,<path>&sort=<column>&connection=<name>   a list's view (ticket 200)
 *     /actors/<type>/<key>?compare=<other>&connection=<name>         two actors of a type, compared
 *
 * A list's view (`ListView`) is its query, its state columns and its sort (`-` before the column: newest or largest
 * first; last activity, newest first, is the default and is left out), so a link, and a saved view, carry it whole.
 *
 * Each part is URI-encoded, so any type, key or name (slashes, `?`, `#`, `%`, quotes, spaces) round-trips. A link
 * opens on the connection it names, never on another: one that names no connection the console has opens its own
 * list, with a note saying so (`land`).
 *
 * Every link the frame draws is `linkOf` of a route (ticket 195): the sidebar's, the breadcrumb's, the connection
 * switcher's (the same screen on another connection). A browser records a change of screen as the frame's `history`
 * says, and a link to the view already shown (a dialog's parameters added or taken off) always replaces its entry
 * (`historyOp`).
 */
import { Schema } from "effect"
import { actorScreen, isFloor, type ListView, Screen, SortColumn, tabOfScreen, viewOf, withView } from "./screen.ts"
import { AnyTab } from "./trouble.ts"
import { copy } from "./copy.ts"
import { ConnectionInfo } from "./domain.ts"

export const Route = Schema.Struct({ connection: Schema.String, screen: Screen })
export type Route = typeof Route.Type

/** A screen's path, without its query. */
export const pathOf = (screen: Screen): string =>
  Screen.match(screen, {
    Actors: () => "/",
    ActorsOfType: ({ type }) => `/actors/${encodeURIComponent(type)}`,
    Actor: ({ type, key }) => `/actors/${encodeURIComponent(type)}/${encodeURIComponent(key)}`,
    Events: () => "/events",
    Connect: () => "/connect",
    Overview: () => "/overview",
    Deploys: ({ version }) => version === undefined ? "/deploys" : `/deploys/${encodeURIComponent(version)}`
  })

/** A route's link: its path and its query (its tab, when not State, and its connection). */
export const linkOf = (route: Route): string => {
  const query = new URLSearchParams()
  if (route.screen._tag === "Actor") {
    // (one `tab` in the link, whichever field holds it: `at` for the guide's other tabs, ticket 202)
    const tab = tabOfScreen(route.screen)
    if (tab !== "state") query.set("tab", tab)
  }
  if (route.screen._tag === "Actor" && route.screen.compare !== undefined) query.set("compare", route.screen.compare)
  const view = route.screen._tag === "Actors" || route.screen._tag === "ActorsOfType" ? viewOf(route.screen.view) : undefined
  if (view?.q !== undefined) query.set("q", view.q)
  if (view?.cols !== undefined) query.set("cols", view.cols.map(encodeURIComponent).join(","))
  if (view?.sort !== undefined) query.set("sort", `${view.sort.desc ? "-" : ""}${view.sort.by}`)
  query.set("connection", route.connection)
  return `${pathOf(route.screen)}?${query}`
}

/** A link as read: the connection it names (if any), the screen it opens, and what it could not open. */
export interface Link {
  readonly connection: string | undefined
  readonly screen: Screen
  readonly problems: ReadonlyArray<string>
}

/** A link read back: `linkOf`'s inverse. A path it does not know opens the list; a tab it does not know, State. */
export const readLink = (link: string | undefined): Link => {
  if (link === undefined || link === "") return { connection: undefined, screen: Screen.Actors({}), problems: [] }
  const bare = link.replace(/^#/, "").split("#")[0]!
  const at = bare.indexOf("?")
  const path = at < 0 ? bare : bare.slice(0, at)
  const query = new URLSearchParams(at < 0 ? "" : bare.slice(at + 1))
  const problems: Array<string> = []
  const connection = query.get("connection") ?? undefined
  const parts = path.split("/").filter((p) => p !== "")
  let screen: Screen = Screen.Actors({})
  try {
    if (parts.length === 0) screen = withView(Screen.Actors({}), viewIn(query, problems))
    else if (parts.length === 1 && parts[0] === "events") screen = Screen.Events()
    else if (parts.length === 1 && parts[0] === "connect") screen = Screen.Connect()
    else if (parts.length === 1 && parts[0] === "overview") screen = Screen.Overview()
    else if (parts.length === 1 && parts[0] === "deploys") screen = Screen.Deploys({})
    else if (parts.length === 2 && parts[0] === "deploys") screen = Screen.Deploys({ version: decodeURIComponent(parts[1]!) })
    else if (parts.length === 2 && parts[0] === "actors") screen = withView(Screen.ActorsOfType({ type: decodeURIComponent(parts[1]!) }), viewIn(query, problems))
    else if (parts.length === 3 && parts[0] === "actors") {
      const tab = query.get("tab")
      const known = tab !== null && (AnyTab.literals as ReadonlyArray<string>).includes(tab)
      if (tab !== null && !known) problems.push(copy.routes.noTab(tab))
      const type = decodeURIComponent(parts[1]!), key = decodeURIComponent(parts[2]!)
      const compare = query.get("compare") ?? undefined
      // (actorScreen: a tab of the guide's past State and Events is an `at` alone, so the pair never disagrees)
      screen = actorScreen(type, key, known ? tab as AnyTab : "state", compare === undefined || compare === "" ? undefined : compare)
    } else problems.push(copy.routes.noView(path))
  } catch {
    // (a part that does not decode: the list)
    screen = Screen.Actors({})
    problems.push(copy.routes.noView(path))
  }
  return { connection, screen, problems }
}

/** A list's view from a link's query: `q`, `cols` (comma-separated, each part URI-encoded) and `sort`; a sort it does
 *  not know is said, and the default kept. */
const viewIn = (query: URLSearchParams, problems: Array<string>): ListView | undefined => {
  const q = query.get("q") ?? undefined
  const cols = query.get("cols")?.split(",").filter((c) => c !== "").map(decodeURIComponent)
  const sortText = query.get("sort") ?? undefined
  let sort: ListView["sort"]
  if (sortText !== undefined) {
    const desc = sortText.startsWith("-"), by = desc ? sortText.slice(1) : sortText
    if ((SortColumn.literals as ReadonlyArray<string>).includes(by)) sort = { by: by as typeof SortColumn.Type, desc }
    else problems.push(copy.routes.noSort(sortText))
  }
  return viewOf({ ...(q === undefined ? {} : { q }), ...(cols === undefined ? {} : { cols }), ...(sort === undefined ? {} : { sort }) })
}

/** Where a link lands: on its connection, its stack (the list beneath what it names, so Esc goes back to the list),
 *  and the note the frame shows for what it could not open. */
export interface Landing {
  readonly connection: ConnectionInfo
  readonly start: readonly [Screen, ...Array<Screen>]
  readonly note: string | null
}

/** `link` resolved against the console's connections, by name; a link naming none opens on the first. */
export const land = (link: string | undefined, connections: readonly [ConnectionInfo, ...Array<ConnectionInfo>]): Landing => {
  const read = readLink(link)
  if (read.connection !== undefined) {
    const named = connections.find((c) => c.name === read.connection)
    if (named === undefined)
      return { connection: connections[0], start: [Screen.Actors({})], note: copy.routes.noConnection(read.connection, connections.map((c) => c.name)) }
    return landed(named, read)
  }
  return landed(connections[0], read)
}

const landed = (connection: ConnectionInfo, read: Link): Landing => ({
  connection,
  start: isFloor(read.screen) ? [read.screen] : [Screen.Actors({}), read.screen],
  note: read.problems[0] ?? null
})

/** Whether two links name the same view: the same screen (its tab included) on the same connection. The parameters
 *  a link does not own (a dialog's, the backend's) are not the view. */
export const sameView = (a: string, b: string): boolean => {
  const x = readLink(a), y = readLink(b)
  return JSON.stringify(x.screen) === JSON.stringify(y.screen) && (x.connection ?? null) === (y.connection ?? null)
}

/** How a browser records going from the address `from` to the link `to`: nothing when it is already there; replaced
 *  when it is the same view (a dialog opened or closed over it) or the frame says so (Esc, the browser's own back
 *  and forward); pushed otherwise (a view opened). */
export const historyOp = (from: string, to: string, frame: "push" | "replace"): "none" | "push" | "replace" =>
  from === to ? "none" : frame === "replace" || sameView(from, to) ? "replace" : "push"
