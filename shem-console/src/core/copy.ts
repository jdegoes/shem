/**
 * The copy catalogue: every word a host shows, in one place (decisions 746 and 750), so both hosts say the same thing
 * and a host writes no user-visible copy of its own. Its statuses come from the token table (`tokens.ts`), with the
 * web's glyphs; the terminal's renderer swaps the few it draws otherwise.
 */
import { mark, statuses } from "./tokens.ts"

export const copy = {
  product: "shem console",
  screens: { actors: "Actors", actor: "Actor", events: "Events" },
  tabs: { state: "State", events: "Events" },
  live: { live: mark("live"), paused: mark("tailPaused") },
  connection: { connecting: mark("connecting"), connected: mark("connected"), lost: mark("lost") },
  list: {
    columns: ["TYPE", "KEY", "TURN", "LAST ACTIVITY"] as const,
    empty: "No live actors yet. Each one appears here once it is created or called.",
    loading: "Loading actors…",
    newRows: (n: number) => `${n} new · show`,
    count: (shown: number, total: number) => (shown === total ? `${total} actors` : `showing ${shown} of ${total} actors`)
  },
  detail: {
    loading: "Loading the actor…",
    turn: (n: number) => `turn ${n}`,
    mode: (name: string) => `mode ${name}`,
    noMode: "no mode",
    unreadable: (reason: string) => `${mark("unreadable")}: ${reason}`,
    stateAfter: (turn: number) => `State after turn ${turn} · raw`,
    noState: "none"
  },
  tail: {
    columns: ["TIME", "ACTOR", "WIRE", "METHOD", "HANDLE", "END"] as const,
    waiting: "Waiting for the first event. Each call appears here as it is delivered.",
    newWhilePaused: (n: number) => `${n} new while paused`,
    showing: (shown: number, total: number) => `showing ${shown} of ${total}`
  },
  keys: {
    list: [["j k", "move"], ["enter", "open"], ["g G", "first, last"], ["n", "show new"], [":", "view"]] as const,
    detail: [["1", "State"], ["2", "Events"], ["R", "refresh"], ["esc", "back"]] as const,
    tail: [["p", "pause"], ["j k", "move"], ["enter", "open actor"], ["g G", "first, last"], ["esc", "back"]] as const,
    tailPaused: [["p", "resume"], ["j k", "move"], ["enter", "open actor"], ["g G", "first, last"], ["esc", "back"]] as const,
    quit: ["q", "quit"] as const
  },
  palette: {
    prompt: ":",
    hint: "actors · events · enter go · esc cancel",
    unknown: (word: string) => `no view "${word}": actors or events`
  },
  none: "—",
  end: (tag: string | undefined) => (tag === undefined ? "—" : tag === "result" ? mark("ok") : tag === "error" || tag === "defect" || tag === "interrupted" ? mark(tag) : tag),
  time: {
    justNow: "just now",
    minutesAgo: (n: number) => `${n} min ago`,
    hoursAgo: (n: number) => `${n} h ago`,
    daysAgo: (n: number) => `${n} d ago`,
    never: "—"
  },
  tooSmall: "The terminal is smaller than 80×24: make it bigger.",
  failed: (message: string) => `${statuses.error.web} ${message}`
} as const
