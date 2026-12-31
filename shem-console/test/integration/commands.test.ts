// Ticket 331, integration: every command the core prints (copy as command, C37) runs against the fixture, as a
// shell runs the printed line, and does what its screen said; untrusted keys are shell-quoted (the shop's keys hold
// quotes and braces). Other tickets extend this file with a named `describe` block (decision 916).
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { execFileSync, spawn } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { actorEventsCommand, commandsFor, shellQuote } from "../../src/core/commands.ts"
import { Screen } from "../../src/core/console.ts"
import { frameOf } from "../../src/core/dialog-frame.ts"
import { answerSchemaOf, dialogFor, Write } from "../../src/core/dialogs.ts"
import type { ConnectionInfo } from "../../src/core/domain.ts"
import { Schema } from "effect"
import { type Dev, NODE, orderKey, PACKAGE, SHEM_BIN, startDev, stopTree } from "../fixture/shem-dev.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"

let dev: Dev, bin: string
beforeAll(async () => {
  dev = await startDev({ seed: "shop" })
  // (`shem` on the PATH, as a person has it: the package's own CLI)
  bin = mkdtempSync(join(tmpdir(), "shem-console-bin-"))
  writeFileSync(join(bin, "shem"), `#!/bin/sh\nexec ${shellQuote(NODE)} ${shellQuote(SHEM_BIN)} "$@"\n`)
  chmodSync(join(bin, "shem"), 0o755)
}, 180_000)
afterAll(async () => { await dev?.stop(); rmSync(bin, { recursive: true, force: true }) }, 30_000)
printLogOnFailure(() => [dev])

/** The printed line, run by a shell. */
const sh = (line: string) => execFileSync("/bin/sh", ["-c", line], { cwd: PACKAGE, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
const connection = () => ({ url: dev.url, types: dev.types })

describe("copy as command: the screens' commands", () => {
  it("shellQuote keeps a safe word bare and makes any other one word", () => {
    assert.strictEqual(shellQuote("create:abc-1"), "create:abc-1")
    for (const v of [`arg:{"id":"o-1"}`, "it's", "a b", "$HOME", "", "`x`", "a\nb"])
      assert.strictEqual(execFileSync("/bin/sh", ["-c", `printf %s ${shellQuote(v)}`], { encoding: "utf8" }), v, v)
  })

  it("the list's commands list each type's actors, as the list shows them", () => {
    const lines = commandsFor(Screen.Actors({}), connection())
    assert.strictEqual(lines.length, dev.types.length)
    for (const [i, type] of dev.types.entries()) {
      const out = JSON.parse(sh(`${lines[i]} --json`)) as { actors: ReadonlyArray<{ key: string }> }
      const page = (JSON.parse(dev.shem(["actors", type, "--json"])) as { actors: ReadonlyArray<{ key: string }> })
      assert.deepStrictEqual(out.actors.map((a) => a.key), page.actors.map((a) => a.key), type)
    }
  })

  it("the detail's command, with a key holding quotes and braces, inspects that actor", () => {
    const key = orderKey("o-48213")
    const [line] = commandsFor(Screen.Actor({ type: "order", key }), connection())
    assert.include(line, `'arg:{"id":"o-48213"}'`, "the key is quoted")
    const d = JSON.parse(sh(`${line} --json`)) as { key: string; state: { id: string } }
    assert.strictEqual(d.key, key)
    assert.strictEqual(d.state.id, "o-48213")
  })

  it("the tail's commands follow the events: a call made meanwhile is printed", async () => {
    const key = orderKey("o-51000")
    for (const line of [commandsFor(Screen.Events(), connection())[0]!, actorEventsCommand("order", key, connection())]) {
      const child = spawn("/bin/sh", ["-c", `${line} --limit 2`], { cwd: PACKAGE, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
      let out = ""
      child.stdout.on("data", (b) => { out += b })
      const exited = new Promise<number | null>((go) => child.on("exit", go))
      try {
        // (a call each half second until the tail has printed its two lines and exited: the CLI's start and its
        // subscription give no signal, and a call made before it listens is not one it prints, ticket 396. A
        // fixed 1.5 s was shorter than the CLI's start on CI's Intel runner, which then waited for a call forever)
        let code: number | null | undefined
        for (let i = 0; code === undefined; i++) {
          if (i === 90) assert.fail(`${line}: printed nothing for 90 calls: ${out}`)
          await dev.post(`/order/${encodeURIComponent(key)}/add`, { sku: "tea", qty: 1, price: "1.50" })
          code = await Promise.race([exited, new Promise<undefined>((go) => setTimeout(go, 500))])
        }
        assert.strictEqual(code, 0, `${line}: ${out}`)
        const events = out.trim().split("\n").map((l) => JSON.parse(l) as { actor: string; key: string; method?: string })
        assert.isTrue(events.some((e) => e.actor === "order" && e.key === key && e.method === "add"), `${line}: ${out}`)
      } finally { await stopTree(child) }
    }
  }, 60_000)
})

describe("core commands", () => {
  // (ticket 190: each write's dialog prints a command; run as a shell runs it, it answers what the dialog said it
  // answers, decoded with that write's Schema, and does the write)
  const local = (production = false): ConnectionInfo => ({ name: "local", url: dev.url, types: dev.types, production })
  const run = (write: Write) => {
    const d = dialogFor(write, { connection: local() })
    assert.isNull(d.guard, d.title)
    const out = sh(d.command)
    return { d, answer: Schema.decodeUnknownSync(answerSchemaOf(write))(JSON.parse(out)) as any }
  }
  const inspect = (type: string, key: string) => JSON.parse(dev.shem(["inspect", type, key, "--json"])) as { turn: number; state: any }
  const line = { sku: "tea's", qty: 2, price: "1.50" }

  it("create, call and submit: the printed command makes the actor, and each call stores a turn", async () => {
    const create = run(Write.Create({ type: "order", argument: { id: "o-90190" } }))
    const key = create.answer.key as string
    assert.match(key, /^create:/)
    assert.include((JSON.parse(dev.shem(["actors", "order", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key), key)
    const before = inspect("order", key).turn
    const call = run(Write.Call({ type: "order", key, method: "add", argument: line }))
    assert.include(call.d.rows.map((r) => r.value), "add")
    assert.strictEqual(inspect("order", key).turn, before + 1, "the call stored a turn")
    assert.deepStrictEqual(inspect("order", key).state.lines, [line])
    const submit = run(Write.Submit({ type: "order", key, method: "add", argument: { ...line, sku: "milk" } }))
    assert.deepStrictEqual(submit.answer.actor, { actor: "order", key })
    assert.strictEqual(submit.answer.method, "add")
    for (let i = 0; i < 100 && inspect("order", key).turn < before + 2; i++) await new Promise((go) => setTimeout(go, 50))
    assert.strictEqual(inspect("order", key).turn, before + 2, "the submitted call stored a turn")
  }, 60_000)

  it("cancel: the printed command, on a receipt, answers whether it was interrupted and how the call ended", async () => {
    const { key } = JSON.parse(dev.shem(["create", "order", `{"id":"o-90191"}`])) as { key: string }
    const receipt = JSON.parse(dev.shem(["submit", "order", key, "add", JSON.stringify(line)]))
    for (let i = 0; i < 100 && inspect("order", key).turn < 2; i++) await new Promise((go) => setTimeout(go, 50))
    const { d, answer } = run(Write.Cancel({ receipt }))
    assert.include(d.command, "--yes")
    assert.strictEqual(answer.cancelled, false, "it had ended")
    assert.deepStrictEqual(Object.keys(answer.end), ["result"])
  }, 60_000)

  it("cancel a timer: the printed command drops it before it fires; run again, it says it was not pending", () => {
    const [key] = (JSON.parse(dev.shem(["actors", "order", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)
    const timer = JSON.parse(dev.shem(["trigger", "order", key!, "add", JSON.stringify(line), "--at", "2099-01-01T00:00:00Z"]))
    const first = run(Write.CancelTimer({ timer }))
    assert.deepStrictEqual(first.answer, { cancelled: true })
    assert.include(first.d.rows.map((r) => r.value), timer.timer)
    assert.deepStrictEqual(run(Write.CancelTimer({ timer })).answer, { cancelled: false })
  }, 60_000)

  it("a guarded write's command is one Shem refuses too: the guard says why before it is sent", () => {
    const d = dialogFor(Write.Create({ type: "invoice", argument: {} }), { connection: local() })
    assert.isNotNull(d.guard)
    assert.throws(() => sh(`${d.command} 2>&1`), /invoice/)
  })

  it("on production the dialog asks for a word, and prints the same command", () => {
    const write = Write.Create({ type: "order", argument: { id: "o-90192" } })
    const plain = dialogFor(write, { connection: local() }), prod = dialogFor(write, { connection: local(true) })
    assert.isNull(plain.confirm)
    assert.deepStrictEqual(prod.confirm?.word, "order")
    assert.strictEqual(prod.command, plain.command)
  })
})

describe("dialog frame", () => {
  // (ticket 208: the frame's printed command, run as is by a shell, on a key full of shell metacharacters, does the
  // same write the frame would send, and nothing the shell would make of the key runs)
  it("the printed command on a key with $(…), backticks, quotes and ; does the same write, and runs nothing else", () => {
    const sentinel = join(bin, "pwned")
    const id = `o-208 $(touch ${sentinel}) \`touch ${sentinel}\` it's "q"; touch ${sentinel}`
    const key = orderKey(id)
    const inspect = () => JSON.parse(dev.shem(["inspect", "order", key, "--json"])) as { turn: number; state: { lines: ReadonlyArray<unknown> } }
    const line = { sku: "$(id) `id` 'x'", qty: 1, price: "2.00" }
    const write = Write.Call({ type: "order", key, method: "add", argument: line })
    const frame = frameOf({ write, connection: { name: "local", url: dev.url, types: dev.types, production: false }, readAt: null, now: Date.now() })
    assert.strictEqual(frame.dialog.command, dialogFor(write, { connection: { name: "local", url: dev.url, types: dev.types, production: false } }).command)
    const out = sh(frame.dialog.command)
    // (add answers the order's total: a decimal string or cents, by the seed's version)
    assert.oneOf(typeof JSON.parse(out), ["string", "number"], out)
    const after = inspect()
    assert.deepStrictEqual(after.state.lines, [line], "the write the frame names: the line, as given")
    assert.isFalse(existsSync(sentinel), "nothing in the key or the argument ran")
    // (run again, it is the same write: a second line, a second turn)
    sh(frame.dialog.command)
    assert.strictEqual(inspect().turn, after.turn + 1)
  }, 60_000)
})

