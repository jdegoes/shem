/**
 * Copy as command (C37): the `shem` command line that shows what a screen shows, for the screens that exist. Every
 * untrusted value (a type, a key, a URL) is shell-quoted, so a key holding quotes, spaces or `$` prints as one word
 * that a shell passes on unchanged. The credentials never print: a command names the URL, and a token stays where
 * the person keeps it (`-H`, a target, `$SHEM_URL`).
 *
 * The writes' printed commands are chosen with their dialogs (dialogs.ts, ticket 190).
 */
import type { Connection } from "./client.ts"
import type { Screen } from "./console.ts"

/** `value` as one shell word: bare when it holds only safe characters, else single-quoted. */
export const shellQuote = (value: string): string =>
  value !== "" && /^[A-Za-z0-9_\-.,:/@%+=]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`

/** A command line from its words, each quoted. */
export const commandLine = (words: ReadonlyArray<string>): string => words.map(shellQuote).join(" ")

/** The commands that print what `screen` shows on `connection`: one per actor type on the list. */
export const commandsFor = (screen: Screen, connection: Connection): ReadonlyArray<string> => {
  const url = ["--url", connection.url]
  switch (screen._tag) {
    case "Actors": return connection.types.map((type) => commandLine(["shem", "actors", type, ...url]))
    case "ActorsOfType": return [commandLine(["shem", "actors", screen.type, ...url])]
    case "Actor": return [commandLine(["shem", "inspect", screen.type, screen.key, ...url])]
    case "Events": return [commandLine(["shem", "events", ...url])]
  }
}

/** The command that follows one actor's events (its Events tab). */
export const actorEventsCommand = (type: string, key: string, connection: Connection): string =>
  commandLine(["shem", "events", type, key, "--url", connection.url])
