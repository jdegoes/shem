// Ticket 208, unit (properties): a write's printed command over hostile keys. Each key class (test/unit/generators.ts
// style: every class, a short budget of seeds under npm test, the full one under npm run properties) is a key a
// shell or the CLI would misread: spaces, quotes, `$(…)`, backticks, newlines, a leading `-`, all whitespace. The
// printed command is split as /bin/sh splits it (`sh -c`), and the words must be exactly the intended argv: the
// command, its flags before `--` when a positional starts with `-` (the CLI reads one as a flag otherwise: checked
// against the real CLI, decision 1153), then the positionals.
import { assert, describe, it } from "@effect/vitest"
import { execFileSync } from "node:child_process"
import { Schema } from "effect"
import { commandOf, Write } from "../../src/core/dialogs.ts"
import { ConnectionInfo } from "../../src/core/domain.ts"
import { connections, coverage, enumerate, type Gen } from "./generators.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const breadth = FULL ? 40 : 6

export const HOSTILE_CLASSES = ["spaces", "single-quote", "double-quote", "dollar-paren", "backtick", "newline", "leading-dash", "all-whitespace", "glob", "semicolon"] as const
const hostileKeys: Gen<typeof HOSTILE_CLASSES[number], string> = {
  name: "hostile keys",
  classes: HOSTILE_CLASSES,
  schema: Schema.String,
  of: (cls, seed) => {
    switch (cls) {
      case "spaces": return `arg:"a b ${seed}"`
      case "single-quote": return `create:it's-${seed}`
      case "double-quote": return `arg:{"id":"o-${seed}"}`
      case "dollar-paren": return `create:$(touch /tmp/pwn-${seed})`
      case "backtick": return `create:\`id\`-${seed}`
      case "newline": return `create:a\nb-${seed}`
      case "leading-dash": return seed % 2 === 0 ? `-x${seed}` : `--yes${seed}`
      case "all-whitespace": return " ".repeat(1 + (seed % 3)) + (seed % 2 === 0 ? "\t" : "")
      case "glob": return `create:*?[${seed}]`
      case "semicolon": return `create:a;rm -rf ~;${seed}`
    }
  },
  classOf: (k) => k.trim() === "" ? "all-whitespace" : k.startsWith("-") ? "leading-dash" : k.includes("\n") ? "newline" : k.includes("$(") ? "dollar-paren"
    : k.includes("`") ? "backtick" : k.includes("'") ? "single-quote" : k.includes("\"") && !k.includes(" ") ? "double-quote" : k.includes(";") ? "semicolon"
    : k.includes("*") ? "glob" : "spaces"
}

/** `lines`' words, as /bin/sh splits them: what `sh -c` would hand the CLI. The script goes on the shell's stdin, so
 *  the full budget's thousands of commands are not one argument past the system's limit (E2BIG). */
const argvOf = (lines: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> => {
  const script = lines.map((l) => `set -- ${l}; for a in "$@"; do printf '%s\\0' "$a"; done; printf '\\1'`).join("\n")
  return execFileSync("/bin/sh", ["-s"], { input: script, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).split("\u0001").slice(0, -1).map((w) => w.split("\u0000").slice(0, -1))
}

/** The argv a write means: the command, then (flags first and `--` where a positional starts with `-`) its words. */
const intended = (write: Write, c: ConnectionInfo): ReadonlyArray<string> => {
  const url = ["--url", c.url]
  const [command, positionals]: [ReadonlyArray<string>, ReadonlyArray<string>] = write._tag === "Call" ? [["shem", "call"], [write.type, write.key, write.method, JSON.stringify(write.argument)]]
    : write._tag === "Submit" ? [["shem", "submit"], [write.type, write.key, write.method, JSON.stringify(write.argument)]]
    : [["shem", "create"], [(write as { type: string }).type, JSON.stringify((write as { argument: unknown }).argument)]]
  return positionals.some((p) => p.startsWith("-")) ? [...command, ...url, "--", ...positionals] : [...command, ...positionals, ...url]
}

describe("the printed command over hostile keys (ticket 208)", () => {
  const keys = enumerate(hostileKeys, breadth)
  const cs = enumerate(connections, 2)

  it("the generator reaches every class", () => {
    coverage(hostileKeys, keys)
    coverage(connections, cs)
  })

  it(`each printed command shell-quotes every value: sh -c gets exactly the intended argv (${keys.length * cs.length * 3} commands)`, () => {
    const writes: Array<{ write: Write; connection: ConnectionInfo }> = []
    for (const [i, key] of keys.entries()) for (const connection of cs) {
      writes.push({ write: Write.Call({ type: "order", key, method: "add", argument: { note: key } }), connection })
      writes.push({ write: Write.Submit({ type: "order", key, method: "pay", argument: { by: i } }), connection })
      // (a create's argument holds the hostile text: it is one JSON word)
      writes.push({ write: Write.Create({ type: "order", argument: { id: key } }), connection })
    }
    const lines = writes.map(({ write, connection }) => commandOf(write, connection))
    const got = argvOf(lines)
    for (const [i, { write, connection }] of writes.entries())
      assert.deepStrictEqual(got[i], intended(write, connection), `${write._tag} ${JSON.stringify("key" in write ? write.key : "")}: ${lines[i]}`)
  })

  it("a positional that starts with -: the flags come first and -- ends them; none else carries --", () => {
    const local = cs.find((c) => !c.production)!
    const dash = commandOf(Write.Call({ type: "order", key: "-x", method: "add", argument: {} }), local)
    assert.deepStrictEqual(argvOf([dash])[0], ["shem", "call", "--url", local.url, "--", "order", "-x", "add", "{}"])
    const plain = commandOf(Write.Call({ type: "order", key: "create:abc", method: "add", argument: {} }), local)
    assert.isFalse(argvOf([plain])[0]!.includes("--"), plain)
  })
})
