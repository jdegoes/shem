// `shem --provider golem-local`'s checks (ticket 57; local.mjs), which start no Golem server: without the `golem` CLI,
// exit 3 saying so; with `--golem-server` not answering, exit 3 saying so; without `--golem-server`, the note that
// nothing is kept. The module is the core's test application without its provider (shem/test/cli-app-without-provider.ts,
// built), through scripts/cli-local-app.mjs, so `shem-golem/local` resolves from this package. Run by test.sh; needs
// the core built (`npm run build` in ../shem). CLI-GL4 is `shem check` with golem-local (ticket 74), refused as it cannot start.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const bin = join(here, "..", "..", "shem", "bin", "shem.mjs")
const app = join(here, "cli-local-app.mjs")
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const shem = (args, path = process.env.PATH ?? "") => new Promise((done) => {
  // (--app before a `--`, after which `shem check`'s command goes)
  const end = args.includes("--") ? args.indexOf("--") : args.length
  const child = spawn(process.execPath, [bin, ...args.slice(0, end), "--app", app, ...args.slice(end)], { cwd: here, env: { PATH: path } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}

await check("CLI-GL1 golem-local without the golem CLI exits 3 saying so", async () => {
  const r = await shem(["call", "fn/greet", "name=G", "--provider", "golem-local", "--golem-server", "http://127.0.0.1:1"], "/usr/bin:/bin")
  assert.deepEqual([r.code, r.out], [3, []])
  assert.match(r.err.join("\n"), /^shem: golem-local did not start: the golem CLI is not installed/)
})
await check("CLI-GL2 golem-local with --golem-server not answering exits 3 saying so", async () => {
  const r = await shem(["call", "fn/greet", "name=G", "--provider", "golem-local", "--golem-server", "http://127.0.0.1:1"])
  assert.deepEqual([r.code, r.out], [3, []])
  assert.match(r.err.join("\n"), /^shem: golem-local did not start: --golem-server http:\/\/127\.0\.0\.1:1 does not answer/)
})
await check("CLI-GL3 golem-local without --golem-server says nothing is kept past the command", async () => {
  const r = await shem(["call", "fn/greet", "name=G", "--provider", "golem-local"])
  assert.match(r.err[0] ?? "", /^shem: note: golem-local without --golem-server starts a throwaway Golem server for this command \(tens of seconds\), which keeps nothing past it/)
  // (the component is not generated yet: ticket 76)
  assert.deepEqual([r.code, r.out], [3, []])
})
await check("CLI-GL4 shem check with golem-local: it cannot start (ticket 76), so exit 3 naming it, the other providers still reported; all leaves it out with a note (ticket 74)", async () => {
  const r = await shem(["check", "--providers", "memory,golem-local", "--", "call", "fn/greet", "name=G"])
  assert.deepEqual([r.code, r.out], [3, ["agree: memory (exit 0)", '"Hello, G!"']])
  assert.match(r.err.join("\n"), /^shem: golem-local could not start: (the golem CLI is not installed|the application's Golem component cannot be generated yet)/m)
  const all = await shem(["check", "--providers", "all", "--", "call", "fn/greet", "name=G"])
  assert.deepEqual([all.code, all.out], [0, ["agree: memory, sqlite (exit 0)", '"Hello, G!"']])
  assert.match(all.err.join("\n"), /^shem: note: --providers all leaves out golem-local: /m)
})
process.exit(failed ? 1 : 0)
