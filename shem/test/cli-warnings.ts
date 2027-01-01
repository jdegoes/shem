/**
 * Ticket 289: with `--json`, every stderr line of `shem` has a shape, and a warning of Node's own had none: Node printed
 * it as `(node:<pid>) <name>: <message>`, which `shem output-schema` does not describe (Cloudflare's CLI-CF10 control
 * once failed on a stderr line no shape covers, and this was the one class of line nothing handled). `main` now writes
 * each as a `Message` of kind `warning`, with its name and code, and Node's own printing is removed; without `--json`,
 * Node prints it as it does.
 *
 * - WARN1: `shem try fn/loose ... --json --provider memory`, its application (test/cli-app-warning.ts) emitting a
 *   warning as it is read: every stdout and stderr line matches its shape (test/properties/output-check.ts), the
 *   warning is one Message `{"shem":"ShemTestWarning: a warning on purpose","kind":"warning","name":"ShemTestWarning",
 *   "code":"SHEM_TEST_W1"}`, and no line is Node's own `(node:<pid>) ...`.
 * - WARN2: the same without `--json`: Node's own line, `(node:<pid>) [SHEM_TEST_W1] ShemTestWarning: a warning on
 *   purpose`, as before, and no JSON warning.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { join, resolve } from "node:path"
import { outputProblems } from "./properties/output-check.js"

type J = Record<string, unknown>
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const app = join(root, "dist", "test", "cli-app-warning.js")
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const shem = (args: ReadonlyArray<string>) => new Promise<{ code: number; out: Array<string>; err: Array<string> }>((done) => {
  const child = spawn(process.execPath, [bin, ...args], { cwd: root, env: { PATH: process.env.PATH ?? "" } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})

let failed = false
const check = async (name: string, f: () => Promise<void>) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String((e as Error)?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const doc = JSON.parse((await shem(["output-schema"])).out.join("\n")) as J
const tryArgs = ["try", "fn/loose", "--count", "2", "--seed", "1", "--app", app, "--provider", "memory"]
const nodes = (err: ReadonlyArray<string>) => err.filter((l) => l.startsWith("(node:"))

await check("WARN1 with --json, a warning of Node's own is a Message of kind warning, its name and code beside it, and every stderr line has a shape", async () => {
  const args = [...tryArgs, "--json"]
  const r = await shem(args)
  assert.deepEqual(outputProblems(doc, args, r), [], `every line has its shape: ${r.err.join(" | ")}`)
  const warnings = r.err.filter((l) => l.includes("\"kind\":\"warning\""))
  assert.deepEqual(warnings, [JSON.stringify({ shem: "ShemTestWarning: a warning on purpose", kind: "warning", name: "ShemTestWarning", code: "SHEM_TEST_W1" })], `the warning as a Message: ${r.err.join(" | ")}`)
  assert.deepEqual(nodes(r.err), [], "no line of Node's own printing")
})

await check("WARN2 without --json, Node prints its warning as it does, and shem writes no JSON warning", async () => {
  const r = await shem(tryArgs)
  assert.ok(nodes(r.err).some((l) => l.endsWith("[SHEM_TEST_W1] ShemTestWarning: a warning on purpose")), `Node's own line: ${r.err.join(" | ")}`)
  assert.ok(!r.err.some((l) => l.includes("\"kind\":\"warning\"")), "no JSON warning")
})

if (failed) process.exit(1)
