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
import { keepingOf } from "./keeping.ts"
import { escapeUntrusted } from "./untrusted.ts"

/** `value` as one shell word: bare when it holds only safe characters, else single-quoted. */
export const shellQuote = (value: string): string =>
  value !== "" && /^[A-Za-z0-9_\-.,:/@%+=]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`

/** A command line from its words, each quoted. */
export const commandLine = (words: ReadonlyArray<string>): string => words.map(shellQuote).join(" ")

/**
 * A `shem` command line from its command words, its positional arguments and its flags (ticket 208). The shell gets
 * each word whole (`shellQuote`); the CLI, a positional that starts with `-` as a flag (`Unrecognized flag: -x`),
 * so where one does, the flags go first and `--` ends them, which `shem` reads as "the rest are arguments" (checked
 * against the CLI: `shem call --url … -- order -x add {}` takes `-x` as the key).
 */
export const cliLine = (command: ReadonlyArray<string>, positionals: ReadonlyArray<string>, flags: ReadonlyArray<string>): string =>
  commandLine(positionals.some((p) => p.startsWith("-")) ? [...command, ...flags, "--", ...positionals] : [...command, ...positionals, ...flags])

/** The commands that print what `screen` shows on `connection`: one per actor type on the list. */
export const commandsFor = (screen: Screen, connection: Connection): ReadonlyArray<string> => {
  const url = ["--url", connection.url]
  switch (screen._tag) {
    case "Actors": return connection.types.map((type) => commandLine(["shem", "actors", type, ...url]))
    case "ActorsOfType": return [commandLine(["shem", "actors", screen.type, ...url])]
    case "Actor": return [commandLine(["shem", "inspect", screen.type, screen.key, ...url])]
    case "Events": return [commandLine(["shem", "events", ...url])]
    case "Connect": return [commandLine(["shem", "console", "--web", ...url])]
    // (Overview's counts are `shem actors`' for each type)
    case "Overview": return connection.types.map((type) => commandLine(["shem", "actors", type, ...url]))
    // (Deploys: the command that lists the deployments where the connection keeps them, decision 1141; none elsewhere)
    case "Deploys": {
      const listed = keepingOf(connection.provider, connection.url).command
      return listed === null ? [] : [listed]
    }
  }
}

/** What `y` copies (ticket 337): the commands that print what `screen` shows, one to a line, each escaped
 *  (src/core/untrusted.ts) as the terminal draws it, so the clipboard gets the printed command and never a raw byte
 *  of the data; `undefined` where the screen prints none. */
export const copiedCommand = (screen: Screen, connection: Connection): string | undefined => {
  const lines = commandsFor(screen, connection)
  return lines.length === 0 ? undefined : lines.map((c) => escapeUntrusted(c)).join("\n")
}

/** The command that follows one actor's events (its Events tab). */
export const actorEventsCommand = (type: string, key: string, connection: Connection): string =>
  commandLine(["shem", "events", type, key, "--url", connection.url])
