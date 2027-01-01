// Ticket 190, unit: dialogs as data (src/core/dialogs.ts, decision 749). Each write's dialog model is chosen by the
// core's `dialogFor`, never by a host: its guard, its confirmation, its buttons and its printed command, for every
// class of write on every class of connection, with the actor readable, unreadable or not yet read (ticket 330's
// generators). The printed command is split as a shell splits it and read back: the same write, on the same URL.
import { assert, describe, it } from "@effect/vitest"
import { execFileSync } from "node:child_process"
import { Schema } from "effect"
import { copy } from "../../src/core/copy.ts"
import { frameOf } from "../../src/core/dialog-frame.ts"
import { answerSchemaOf, confirmWordOf, Dialog, dialogFor, interruptDialogFor, targetOf, Write } from "../../src/core/dialogs.ts"
import type { ActorDetail, ConnectionInfo } from "../../src/core/domain.ts"
import { connections, coverage, details, enumerate, writes } from "./generators.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"

/** `line`'s words, as /bin/sh splits them. */
const words = (lines: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> => {
  const script = lines.map((l) => `set -- ${l}; for a in "$@"; do printf '%s\\0' "$a"; done; printf '\\1'`).join("\n")
  return execFileSync("/bin/sh", ["-c", script], { encoding: "utf8" }).split("\u0001").slice(0, -1).map((w) => w.split("\u0000").slice(0, -1))
}

type ActorCase = "unread" | "readable" | "unreadable" | "another-unreadable"
const ACTOR_CASES: ReadonlyArray<ActorCase> = ["unread", "readable", "unreadable", "another-unreadable"]
const actorFor = (write: Write, c: ActorCase, seed: number): ActorDetail | undefined => {
  const { type, key } = targetOf(write)
  if (c === "unread" || key === undefined) return undefined
  const base = details.of(c === "readable" ? "plain" : "unreadable", seed)
  return c === "another-unreadable" ? { ...base, actor: type, key: `${key}-other` } : { ...base, actor: type, key }
}

const cases = () => {
  const out: Array<{ write: Write; connection: ConnectionInfo; actorCase: ActorCase; actor: ActorDetail | undefined }> = []
  const breadth = FULL ? 12 : 3
  const ws = enumerate(writes, breadth), cs = enumerate(connections, 2)
  coverage(writes, ws)
  coverage(connections, cs)
  for (const [i, write] of ws.entries()) for (const connection of cs) for (const actorCase of ACTOR_CASES)
    out.push({ write, connection, actorCase, actor: actorFor(write, actorCase, i) })
  return out
}

describe("dialogs as data: each write's dialog, chosen by the core", () => {
  const all = cases()

  it("every dialog is a Dialog, and says which connection it writes to", () => {
    for (const { write, connection, actor } of all) {
      const d = dialogFor(write, { connection, actor })
      Schema.decodeUnknownSync(Dialog)(JSON.parse(JSON.stringify(Schema.encodeSync(Dialog)(d))))
      assert.deepStrictEqual(d.write, write)
      assert.deepStrictEqual(d.rows[0], { label: copy.dialogs.rows.connection, value: connection.name })
    }
  })

  it("the guard: a type the connection lacks, or an actor whose state does not decode; nothing else", () => {
    for (const { write, connection, actorCase, actor } of all) {
      const { type, key } = targetOf(write)
      const d = dialogFor(write, { connection, actor })
      const expected = !connection.types.includes(type) ? copy.dialogs.guard.noType(type, connection.name)
        : key !== undefined && actorCase === "unreadable" ? copy.dialogs.guard.unreadable(actor!.reason ?? "")
        : null
      assert.strictEqual(d.guard, expected, `${write._tag} on ${connection.name}, ${actorCase}`)
    }
  })

  it("a guarded dialog has no run button; Close is focused", () => {
    for (const { write, connection, actor } of all) {
      const d = dialogFor(write, { connection, actor })
      if (d.guard === null) continue
      assert.deepStrictEqual(d.buttons, [{ label: copy.dialogs.buttons.close, action: "close", focused: true }])
      assert.isNull(d.confirm)
    }
  })

  it("the confirmation: on production, a typed word; elsewhere none, and the run button is focused", () => {
    for (const { write, connection, actor } of all) {
      const d = dialogFor(write, { connection, actor })
      if (d.guard !== null) continue
      assert.strictEqual(d.buttons.filter((b) => b.focused).length, 1, "one button is focused")
      const run = d.buttons.find((b) => b.action === "run")!
      if (connection.production) {
        assert.deepStrictEqual(d.confirm, { word: confirmWordOf(write), prompt: copy.dialogs.confirm(confirmWordOf(write)) })
        assert.isFalse(run.focused, "nothing sends before the word is typed")
        assert.include(d.notes, copy.dialogs.notes.production(connection.name))
      } else {
        assert.isNull(d.confirm)
        assert.isTrue(run.focused)
      }
    }
  })

  it("the confirmation's word: the type for a create, else the last five characters of what is written to", () => {
    for (const write of enumerate(writes, 4)) {
      const word = confirmWordOf(write)
      if (write._tag === "Create") assert.strictEqual(word, write.type)
      else {
        // (all of it when shorter: the singleton's key, null)
        const named = write._tag === "Cancel" ? write.receipt.handle : write._tag === "CancelTimer" ? write.timer.timer : write.key
        assert.strictEqual(word, named.slice(-5))
        assert.strictEqual(word.length, Math.min(5, named.length))
      }
    }
  })

  it("the printed command is the same write, on the connection's URL, with no credentials", () => {
    const sample = all.filter((c) => c.actorCase === "unread")
    const split = words(sample.map(({ write, connection }) => dialogFor(write, { connection }).command))
    for (const [i, { write, connection }] of sample.entries()) {
      const w = split[i]!
      const d = dialogFor(write, { connection })
      assert.deepStrictEqual(w.slice(-2), ["--url", connection.url], d.command)
      assert.strictEqual(w[0], "shem")
      assert.notMatch(d.command, /authorization|bearer|-H\b|--header|token/i)
      const read = Write.match(write, {
        Create: () => Write.Create({ type: w[2]!, argument: JSON.parse(w[3]!) }),
        Call: () => Write.Call({ type: w[2]!, key: w[3]!, method: w[4]!, argument: JSON.parse(w[5]!) }),
        Submit: () => Write.Submit({ type: w[2]!, key: w[3]!, method: w[4]!, argument: JSON.parse(w[5]!) }),
        Cancel: () => Write.Cancel({ receipt: JSON.parse(w[2]!) }),
        CancelTimer: () => Write.CancelTimer({ timer: JSON.parse(w[3]!) })
      })
      assert.deepStrictEqual(read, write, d.command)
      const verb = Write.match(write, {
        Create: () => ["create"], Call: () => ["call"], Submit: () => ["submit"], Cancel: () => ["cancel"], CancelTimer: () => ["timers", "cancel"]
      })
      assert.deepStrictEqual(w.slice(1, 1 + verb.length), verb)
      // (the CLI asks before a cancel off a terminal: the dialog was that question)
      assert.strictEqual(w.includes("--yes"), write._tag === "Cancel" || write._tag === "CancelTimer", d.command)
    }
  })

  it("each write's title, notes, rows and answer come from the copy catalogue, and its answer has a Schema", () => {
    for (const { write, connection } of all.filter((c) => c.actorCase === "unread")) {
      const d = dialogFor(write, { connection })
      const { type, key, method } = targetOf(write)
      const kind = write._tag === "CancelTimer" ? "cancelTimer" : (write._tag.toLowerCase() as "create" | "call" | "submit" | "cancel")
      const title = kind === "create" ? copy.dialogs.title.create(type) : copy.dialogs.title[kind](method!, type, key!)
      assert.strictEqual(d.title, title)
      assert.strictEqual(d.notes[0], copy.dialogs.notes[kind])
      assert.strictEqual(d.answer, copy.dialogs.answer[kind])
      for (const r of d.rows) assert.include(Object.values(copy.dialogs.rows), r.label)
      assert.isDefined(answerSchemaOf(write))
    }
  })

  it("a dialog says it cannot be undone exactly where its undoable field is false, and the frame draws both (#517)", () => {
    // (decision 1262: the copy and the first-focus rule read one field, so what a dialog says and where it puts the
    //  focus cannot drift apart)
    const says = (d: Dialog) => [d.title, ...d.rows.map((r) => `${r.label} ${r.value}`), ...d.notes].some((t) => /cannot be undone/i.test(t))
    const interrupts = [...new Set(all.map((c) => c.connection))].map((connection) =>
      interruptDialogFor({ type: "support", key: "s-1", prompts: ["p-1"], tools: [], spend: "not served" }, { connection }))
    const dialogs = [...all.map(({ write, connection, actor }) => dialogFor(write, { connection, actor })), ...interrupts]
    const wrong = dialogs.filter((d) => says(d) === d.undoable).map((d) => `${d.title}: says ${says(d) ? "" : "not "}that it cannot be undone, undoable ${d.undoable}`)
    assert.deepStrictEqual(wrong, [])
    assert.isTrue(dialogs.some((d) => !d.undoable) && dialogs.some((d) => d.undoable), "both kinds are drawn")
    for (const d of interrupts) {
      assert.isFalse(d.undoable, "Interrupt stops what is in flight")
      const frame = frameOf({ write: d.write, connection: all[0]!.connection, readAt: null, now: 0, names: d.names })
      assert.isFalse(frame.dialog.undoable, "the frame keeps the named dialog's field")
      assert.isTrue(says(frame.dialog), "and its sentence")
    }
  })
})
