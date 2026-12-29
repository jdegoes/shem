// stdout carries only results (ticket 49): what a provider logs under `shem` (a handler's defect) and the application's
// own `Effect.log` go to stderr, as Shem's own lines (`shem: <level>: ...`, or with --json a Message of kind note), never
// to stdout, where Effect's default logger writes. Run through the bin, a process of its own, since the provider logs
// what it runs on its own outside the command's fiber, where an in-process capture cannot see it.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { join, resolve } from "node:path"
import { checked } from "./cli-capture.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("cli-defect-log")

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const app = join(root, "dist", "test", "cli-app-defect.js")

interface Ran { readonly code: number; readonly out: ReadonlyArray<string>; readonly err: ReadonlyArray<string> }
const lines = (t: string) => t === "" ? [] : t.replace(/\n$/, "").split("\n")
/** `shem <args>` against the defecting application: its exit code, stdout's lines and stderr's, checked against its
 *  entry in shem output-schema. */
const shem = (args: ReadonlyArray<string>) => new Promise<Ran>((done) => {
  const child = spawn(process.execPath, [bin, ...args, "--app", app], { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" }, stdio: ["ignore", "pipe", "pipe"] })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.on("close", (code) => done(checked(args, { code: code ?? -1, out: lines(out), err: lines(err) })))
})

const main = async () => {
  // ---------------------------------------------------------------- DL1 a handler's defect: stdout empty
  const crashed = await shem(["call", "bomb", "null", "explode"])
  assert.equal(crashed.code, 1, "the call failed")
  assert.deepEqual(crashed.out, [], `stdout holds nothing: the provider's defect log is not on it (${crashed.out.join("\n")})`)
  assert.ok(crashed.err.some((l) => /^shem: error: bomb\/arg: explode: a defect; its call ends interrupted: Error: explode on purpose$/.test(l)), `the defect is said on stderr, one line: ${crashed.err.join("\n")}`)
  assert.ok(crashed.err.includes("{\"interrupted\":true}"), "and the call's end")
  ok("DL1 a defecting handler called by shem call: stdout empty, the provider's defect log one shem: line on stderr")

  // ---------------------------------------------------------------- DL2 with --json: a Message
  const json = await shem(["call", "bomb", "null", "explode", "--json"])
  assert.equal(json.code, 1)
  assert.deepEqual(json.out, [], "stdout holds nothing")
  const messages = json.err.map((l) => JSON.parse(l) as Record<string, unknown>).filter((o) => "shem" in o)
  assert.ok(messages.some((m) => m.kind === "note" && /^error: bomb\/arg: explode: a defect; its call ends interrupted/.test(String(m.shem))), `the defect is a Message of kind note: ${json.err.join("\n")}`)
  ok("DL2 with --json the defect log is a Message (kind note) on stderr, every stderr line JSON its entry describes; stdout empty")

  // ---------------------------------------------------------------- DL3 the application's own log
  const logged = await shem(["call", "fn/chatty"])
  assert.equal(logged.code, 0)
  assert.deepEqual(logged.out, ["\"ok\""], "stdout holds only the result")
  assert.ok(logged.err.includes("shem: info: chatty logs"), `the handler's Effect.log is on stderr: ${logged.err.join("\n")}`)
  const answered = await shem(["call", "bomb", "null", "ok"])
  assert.deepEqual([answered.code, answered.out, answered.err], [0, ["1"], []], "a call that answers: its result alone")
  ok("DL3 a handler's own Effect.log goes to stderr, stdout holding only the result")
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
