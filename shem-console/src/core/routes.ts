/**
 * Deep links (C7): a route is a connection, by its name, and a screen with all of its view state (an actor's tab);
 * its link is the path the browser's address shows and the terminal takes as its argument:
 *
 *     /?connection=<name>                              the actor list
 *     /events?connection=<name>                        the events tail
 *     /actors/<type>/<key>?tab=events&connection=<name>  an actor, on a tab (none: State)
 *
 * Each part is URI-encoded, so any type, key or name (slashes, `?`, `#`, `%`, quotes, spaces) round-trips. A link
 * opens on the connection it names, never on another: one that names no connection the console has opens its own
 * list, with a note saying so (`land`). Ticket 195 adds the frame's other routes.
 */
import { Schema } from "effect"
import { type Tab, TABS } from "./actor-detail.ts"
import { Screen } from "./console.ts"
import { copy } from "./copy.ts"
import { ConnectionInfo } from "./domain.ts"

export const Route = Schema.Struct({ connection: Schema.String, screen: Screen })
export type Route = typeof Route.Type

/** A screen's path, without its query. */
export const pathOf = (screen: Screen): string =>
  Screen.match(screen, {
    Actors: () => "/",
    Actor: ({ type, key }) => `/actors/${encodeURIComponent(type)}/${encodeURIComponent(key)}`,
    Events: () => "/events"
  })

/** A route's link: its path and its query (its tab, when not State, and its connection). */
export const linkOf = (route: Route): string => {
  const query = new URLSearchParams()
  if (route.screen._tag === "Actor" && route.screen.tab !== undefined && route.screen.tab !== "state") query.set("tab", route.screen.tab)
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
  if (link === undefined || link === "") return { connection: undefined, screen: Screen.Actors(), problems: [] }
  const bare = link.replace(/^#/, "").split("#")[0]!
  const at = bare.indexOf("?")
  const path = at < 0 ? bare : bare.slice(0, at)
  const query = new URLSearchParams(at < 0 ? "" : bare.slice(at + 1))
  const problems: Array<string> = []
  const connection = query.get("connection") ?? undefined
  const parts = path.split("/").filter((p) => p !== "")
  let screen: Screen = Screen.Actors()
  try {
    if (parts.length === 0) screen = Screen.Actors()
    else if (parts.length === 1 && parts[0] === "events") screen = Screen.Events()
    else if (parts.length === 3 && parts[0] === "actors") {
      const tab = query.get("tab")
      const known = tab !== null && (TABS as ReadonlyArray<string>).includes(tab)
      if (tab !== null && !known) problems.push(copy.routes.noTab(tab))
      const type = decodeURIComponent(parts[1]!), key = decodeURIComponent(parts[2]!)
      screen = known && tab !== "state" ? Screen.Actor({ type, key, tab: tab as Tab }) : Screen.Actor({ type, key })
    } else problems.push(copy.routes.noView(path))
  } catch {
    // (a part that does not decode: the list)
    screen = Screen.Actors()
    problems.push(copy.routes.noView(path))
  }
  return { connection, screen, problems }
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
      return { connection: connections[0], start: [Screen.Actors()], note: copy.routes.noConnection(read.connection, connections.map((c) => c.name)) }
    return landed(named, read)
  }
  return landed(connections[0], read)
}

const landed = (connection: ConnectionInfo, read: Link): Landing => ({
  connection,
  start: read.screen._tag === "Actors" ? [read.screen] : [Screen.Actors(), read.screen],
  note: read.problems[0] ?? null
})
