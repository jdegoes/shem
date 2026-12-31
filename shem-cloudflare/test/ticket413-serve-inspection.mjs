// Ticket 413: `shem serve --provider cloudflare-local` gives its inspection routes (decision 496) as `serve` on memory
// and SQLite does (the guide's `serve` bullet): open bound to loopback, 403 with --no-inspect, and beyond loopback
// (`--host 0.0.0.0`, reached here at 127.0.0.1) only through the module's verifier, `Cli.app`'s `inspection`: 403
// without one, 401 for what it refuses, 200 for what it accepts. Before the fix the Worker's `hostApp` was given no
// inspection, so every route answered 403. A command in process on cloudflare-local inspects as on memory (open). The
// routes asked: `GET /counter/<key>` (shem inspect, 200 past the gate) and `GET /?calls` (shem calls, past the gate its
// own 501: on Cloudflare listing calls needs the account REST API, which Miniflare has not). The `shem` command is
// the installed copy of the core's (node_modules/shem/bin/shem.mjs), in processes of its own.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { tempDir } from "./temp.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const bin = join(root, "node_modules", "shem", "bin", "shem.mjs")
const plain = join(root, "test", "cli-app.ts")
const guarded = join(root, "test", "cli-app-inspection.ts")
const TOKEN = "t-413"
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
/** A project whose package.json names `app`, its `.shem/` its own. */
const projectOf = (app) => { const p = tempDir(join(tmpdir(), "shem-cf-t413-")); writeFileSync(join(p, "package.json"), JSON.stringify({ name: "p", shem: { app } })); return p }
const shem = (args, cwd) => new Promise((done) => {
  const child = spawn(process.execPath, [bin, ...args], { cwd, env: { PATH: process.env.PATH ?? "" } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end("")
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
/** `shem serve --provider cloudflare-local` in `project` with `flags`, once its ports file is there: its URL (a
 *  wildcard address reached at loopback) and its stop, which must exit 0. */
const serving = async (project, flags) => {
  const ports = join(project, "ports.json")
  rmSync(ports, { force: true })
  const child = spawn(process.execPath, [bin, "serve", "--port", "0", "--ports-file", ports, "--provider", "cloudflare-local", ...flags], { cwd: project, env: { PATH: process.env.PATH ?? "" } })
  let err = ""
  child.stderr.on("data", (b) => { err += b })
  const ended = new Promise((done) => child.on("close", (code) => done(code)))
  for (const until = Date.now() + 60_000; !existsSync(ports); await new Promise((go) => setTimeout(go, 50)))
    if (Date.now() > until) { child.kill("SIGKILL"); throw new Error(`serve did not start: ${err}`) }
  const url = JSON.parse(readFileSync(ports, "utf8")).url.replace("0.0.0.0", "127.0.0.1")
  return { url, stop: async () => { child.kill("SIGTERM"); assert.equal(await ended, 0, `serve's exit: ${err}`) } }
}
/** A counter created through `url`, its key. */
const created = async (url, project) => {
  const made = await shem(["create", "counter", "start:=5", "--url", url], project)
  assert.equal(made.code, 0, made.err.join("\n"))
  return JSON.parse(made.out[0]).key
}
/** The statuses of the two inspection routes asked with `headers`: `GET /counter/<key>` and `GET /?calls`. */
const statuses = async (url, key, headers = {}) => {
  const one = await fetch(`${url}/counter/${encodeURIComponent(key)}`, { headers })
  const calls = await fetch(`${url}/?calls`, { headers })
  return { body: one.status === 200 ? await one.json() : await one.text(), statuses: [one.status, calls.status], callsBody: await calls.text() }
}

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}

await check("T413-1 serve --provider cloudflare-local bound to loopback: the inspection routes are open (200 without credentials), and a command in process inspects as on memory; with --no-inspect they answer 403, calls unaffected", async () => {
  const project = projectOf(plain)
  const loop = await serving(project, [])
  try {
    const key = await created(loop.url, project)
    const open = await statuses(loop.url, key)
    assert.deepEqual(open.statuses, [200, 501], `open on loopback: ${JSON.stringify(open)}`)
    assert.equal(JSON.parse(open.callsBody).unsupported, "calls", "past the gate, /?calls's own answer")
    assert.equal(open.body.state, 5, "the counter's state, as created")
  } finally { await loop.stop() }
  // (in process: the command and the Worker one command, as memory's openInspection)
  const made = await shem(["create", "counter", "start:=3", "--provider", "cloudflare-local"], project)
  assert.equal(made.code, 0, made.err.join("\n"))
  const inspected = await shem(["inspect", "counter", JSON.parse(made.out[0]).key, "--json", "--provider", "cloudflare-local"], project)
  assert.equal(inspected.code, 0, inspected.err.join("\n"))
  assert.equal(JSON.parse(inspected.out[0]).state, 3)
  const off = await serving(project, ["--no-inspect"])
  try {
    const key = await created(off.url, project)
    const closed = await statuses(off.url, key)
    assert.deepEqual(closed.statuses, [403, 403], `--no-inspect: ${JSON.stringify(closed)}`)
    assert.deepEqual(JSON.parse(closed.body), { error: "inspection is not enabled on this server" })
    assert.deepEqual(await shem(["call", "counter", key, "next", "--url", off.url], project), { code: 0, out: ["6"], err: [] }, "calls answer")
  } finally { await off.stop() }
})

await check("T413-2 serve --provider cloudflare-local beyond loopback (--host 0.0.0.0): without the module's verifier the routes answer 403; with it (Cli.app's inspection: Http.bearer) 401 for no token or a wrong one, 200 for its token", async () => {
  const bare = projectOf(plain)
  const wide = await serving(bare, ["--host", "0.0.0.0"])
  try {
    const key = await created(wide.url, bare)
    const none = await statuses(wide.url, key, { authorization: `Bearer ${TOKEN}` })
    assert.deepEqual(none.statuses, [403, 403], `no verifier: ${JSON.stringify(none)}`)
  } finally { await wide.stop() }
  const project = projectOf(guarded)
  const verified = await serving(project, ["--host", "0.0.0.0"])
  try {
    const key = await created(verified.url, project)
    assert.deepEqual((await statuses(verified.url, key)).statuses, [401, 401], "no token: refused")
    assert.deepEqual((await statuses(verified.url, key, { authorization: "Bearer wrong" })).statuses, [401, 401], "a wrong token: refused")
    const accepted = await statuses(verified.url, key, { authorization: `Bearer ${TOKEN}` })
    assert.deepEqual(accepted.statuses, [200, 501], `its token: ${JSON.stringify(accepted)}`)
    assert.equal(JSON.parse(accepted.callsBody).unsupported, "calls", "past the gate, /?calls's own answer")
    assert.equal(accepted.body.state, 5)
  } finally { await verified.stop() }
})

process.exit(failed ? 1 : 0)
