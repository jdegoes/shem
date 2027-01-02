// `shem --provider golem-local` on a Golem server (ticket 57, criteria 3, 10 and 11 on golem-local): an application of
// `shem init agents --provider golem` (without its provider), its component generated into .shem/local/golem/ and
// deployed by the launcher (local.mjs). Every line checked against `shem output-schema` (ticket 79).
//
// Two modes, one Golem server at a time either way:
//   under scripts/golem-server.mjs (SHEM_GOLEM_HTTP set): `--golem-server` reuses that server.
//     CLI-GLS1  call, create, submit and trigger print and exit as on memory, keys and handles aside (criterion 3).
//     CLI-GLS2  a key `create` printed is called by a later command, and a receipt one command printed attaches in
//               another: the server keeps them (criterion 3's submit | attach).
//     CLI-GLS3  `shem serve --provider golem-local --golem-server` answers --url commands as serve on sqlite does
//               (criterion 11), and `shem restart <actor> <key> --url` restarts that actor's agent on the server,
//               interrupted and resumed or a simulated crash: `"cut": false` for an idle one, its oplog recording no
//               interruption, and `null` for a simulated crash, which Golem records nowhere (decision 708).
//     CLI-GLS5  an unchanged app, deployed once, is not deployed again by a later command: the server's current
//               deployment (its revision and label) and its count of deployments, as Golem reports them, unchanged
//               across it; a changed app is deployed again, moving them, and serves its change (ticket 558).
//   alone (no server running): each command starts its own throwaway server.
//     CLI-GLS4  `shem call --provider golem-local` without --golem-server says nothing is kept, and answers
//               (criterion 10's note, on a server it started and stopped).
//   node scripts/golem-server.mjs -- node scripts/cli-local-golem.mjs
//   node scripts/cli-local-golem.mjs
// Needs the core built (`npm run build` in ../shem). Prints `ok - <name>` or `not ok - <name>`; exits non-zero on any.
// Each command it runs says so as it starts and as it ends, with its time (`# cli-local-golem: ...`, ticket 545): a
// run stopped by the runner's silence deadline (scripts/progress.mjs) names the command it was in, so a stuck one is
// told from a slow one. (Before, it printed nothing until a whole check ended: CLI-GLS1's six commands, about 40 s
// each under the deploy part's load, were stopped as hung after 4 minutes of silence while every one was answered.)
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
// (from the core's build, whose command line has its dependencies: this package's copy of shem does not)
import { outputSchema } from "../../shem/dist/src/shem/cli/outputs.js"
import { assertOutput } from "../../shem/dist/test/properties/output-check.js"
import { deployments } from "../deploy.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const core = join(root, "..", "shem", "bin", "shem.mjs")
const harness = process.env.SHEM_GOLEM_HTTP !== undefined
const server = process.env.GOLEM_BUILTIN_LOCAL_URL
const tmp = mkdtempSync(join(tmpdir(), "shem-golem-local-golem-"))
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }))
const app = join(tmp, "agents")
const its = join(app, "node_modules", "shem", "bin", "shem.mjs")
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const outputs = outputSchema()
const t0 = Date.now()
const secs = (ms) => (ms / 1000).toFixed(1)
/** A stage of the check, said (a `#` line, which the runner's silence deadline counts as progress). */
const stage = (text) => console.log(`# cli-local-golem: ${text} (${secs(Date.now() - t0)} s in)`)
const named = (command, args) => `${command === process.execPath ? "node" : command} ${args.map((a) => a === its || a === core ? "shem" : a).join(" ")}`.slice(0, 160)
const run = (command, args, options = {}) => new Promise((done, fail) => {
  const began = Date.now(), what = named(command, args)
  stage(`${what}: started`)
  const child = spawn(command, args, { cwd: options.cwd ?? app, env: { ...process.env, ...options.env } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end(options.input ?? "")
  child.on("close", (code) => { stage(`${what}: exited ${code} after ${secs(Date.now() - began)} s`); const r = { code: code ?? -1, out: lines(out), err: lines(err) }; if (!options.shem) return done(r); try { assertOutput(outputs, options.shem, r); done(r) } catch (e) { fail(e) } })
})
const shem = (args, options = {}) => run(process.execPath, [its, ...args], { ...options, shem: args })
const npm = async (...args) => {
  const r = await run("npm", [...args, "--no-audit", "--no-fund"])
  assert.equal(r.code, 0, `npm ${args.join(" ")}: ${r.err.join("\n")}`)
}
const same = (ls) => ls.map((l) => l.replace(/create:[0-9a-f-]{36}/g, "create:K").replace(/"handle":"[^"]*"/g, "\"handle\":\"H\""))
const MEMORY_NOTE = /^shem: note: this application is on ShemProvider\.memory/
// (the launcher's own notes: the deploy said, or that the server already runs this build, ticket 558, and, without
// --golem-server, that nothing is kept)
const LAUNCHER_NOTE = /^shem: note: golem-local(: \S+ already runs | deployed | without --golem-server )/
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 14).join("\n  ")}`) }
}

assert.equal((await run(process.execPath, [core, "init", "agents", "--provider", "golem"], { cwd: tmp })).code, 0, "init")
await npm("install", "--prefer-offline")
await npm("run", "build")

if (harness) {
  const on = ["--provider", "golem-local", "--golem-server", server]
  await check("CLI-GLS1 on golem-local (--golem-server), call, create, submit and trigger print and exit as on memory, keys and handles aside (criterion 3)", async () => {
    // (keys unique to this run: a fixed {"start":1} answered 5, not 3, on a server where another check had added 2 first)
    const n = Date.now() % 1_000_000_000
    for (const args of [["call", "counter", `{"start":${n}}`, "add", "by:=2"], ["call", "fn/greet", "name=Ada"], ["create", "counter", "start:=5"],
      ["submit", "counter", `{"start":${n + 1}}`, "add", "by:=5"], ["trigger", "fn/greet", "name=Later"], ["call", "nosuch", "null", "x"]]) {
      const onMemory = await shem([...args, "--provider", "memory"])
      const onGolem = await shem([...args, ...on])
      assert.deepEqual([onGolem.code, same(onGolem.out)], [onMemory.code, same(onMemory.out)], `${args.join(" ")}: stdout and exit code (stderr ${JSON.stringify(onGolem.err)})`)
      assert.deepEqual(onGolem.err.filter((l) => !LAUNCHER_NOTE.test(l)), onMemory.err.filter((l) => !MEMORY_NOTE.test(l)), `${args.join(" ")}: stderr, but the providers' notes`)
    }
  })
  await check("CLI-GLS2 golem-local (--golem-server) keeps keys and receipts across commands on that server", async () => {
    const made = await shem(["create", "counter", "start:=5", ...on])
    assert.equal(made.code, 0, made.err.join("\n"))
    assert.deepEqual((await shem(["call", "counter", JSON.parse(made.out[0]).key, "next", ...on])).out, ["6"], "a key create printed, called by a later command")
    const submitted = await shem(["submit", "counter", '{"start":3}', "next", ...on])
    assert.equal(submitted.code, 0, submitted.err.join("\n"))
    const attached = await shem(["attach", "@-", ...on], { input: submitted.out[0] })
    assert.deepEqual([attached.code, attached.out], [0, ["4"]], "a receipt one command printed attaches in another")
  })
  await check("CLI-GLS3 shem serve --provider golem-local --golem-server answers --url commands as serve on sqlite does (criterion 11)", async () => {
    const ports = join(tmp, "ports.json")
    const child = spawn(process.execPath, [its, "serve", "--port", "0", "--ports-file", ports, ...on], { cwd: app, env: process.env })
    let said = ""
    child.stderr.on("data", (b) => { said += b })
    const ended = new Promise((done) => child.on("close", (code) => done(code)))
    stage("shem serve: started")
    try {
      for (const t0 = Date.now(); !existsSync(ports); await new Promise((r) => setTimeout(r, 200)))
        if (Date.now() - t0 > 600_000 || child.exitCode !== null) throw new Error(`serve did not start: ${said}`)
      stage("shem serve: its ports file written")
      const info = JSON.parse(readFileSync(ports, "utf8"))
      assert.deepEqual([info.provider, info.store], ["golem-local", server], "the ports file names the provider and its server")
      const made = await shem(["create", "counter", "start:=5", "--url", info.url])
      assert.equal(made.code, 0, made.err.join("\n"))
      assert.deepEqual(await shem(["call", "counter", JSON.parse(made.out[0]).key, "next", "--url", info.url]), { code: 0, out: ["6"], err: [] })
      assert.deepEqual(await shem(["call", "fn/greet", "name=Ada", "--url", info.url]), { code: 0, out: ['"Hello, Ada!"'], err: [] })
      const submitted = await shem(["submit", "counter", '{"start":0}', "next", "--url", info.url])
      assert.deepEqual(await shem(["attach", "@-", "--url", info.url], { input: submitted.out[0] }), { code: 0, out: ["1"], err: [] })
      // (ticket 72, criterion 10: one actor's agent restarted behind serve; idle, so Golem cut nothing, and it still answers)
      const key = JSON.parse(made.out[0]).key
      for (const crash of [false, true]) {
        const r = await shem(["restart", "counter", key, ...(crash ? ["--crash"] : []), "--url", info.url])
        assert.equal(r.code, 0, `restart counter${crash ? " --crash" : ""}: ${r.err.join("\n")}`)
        const answer = JSON.parse(r.out[0])
        assert.deepEqual({ ...answer, ms: 0 }, { restarted: true, crash, actor: "counter", key, cut: crash ? null : false, ms: 0 }, r.out[0])
        assert.match(said, new RegExp(`restarted ShemCounter\\(.*\\)${crash ? " \\(a simulated crash\\) in [0-9.]+ s: Golem keeps no record of a simulated crash" : " in [0-9.]+ s: Golem's oplog records no interruption, so it cut nothing"}`), said)
      }
      assert.deepEqual(await shem(["call", "counter", key, "next", "--url", info.url]), { code: 0, out: ["7"], err: [] }, "its state kept over both")
    } finally { child.kill("SIGTERM") }
    assert.equal(await ended, 0, `serve stops: exit 0 (${said})`)
  })
  await check("CLI-GLS5 golem-local (--golem-server) deploys an unchanged app once: a later command leaves the server's current deployment and its count of deployments as they were; a changed app is deployed again, moving them, and serves its change (ticket 558)", async () => {
    const DEPLOYED = /^shem: note: golem-local deployed agents-local:main at (shem-local-[0-9a-f]{16}) to \S+ in ([0-9.]+) s \((.*)\)$/
    // (what the server reports of the app's environment, read from Golem's REST API: the current deployment's revision
    // and label, and how many deployments it keeps; judged, not the command's time, which load moves)
    const manifest = join(app, ".shem", "local", "golem", "golem.yaml")
    const onServer = async () => {
      const r = await deployments({ args: ["-A", manifest, "-L"], cwd: dirname(manifest), env: { ...process.env, GOLEM_BUILTIN_LOCAL_URL: server, SHEM_GOLEM_API_URL: process.env.SHEM_GOLEM_API_URL ?? server } })
      return { current: r.current, label: r.deployments.find((d) => d.revision === r.current)?.version ?? null, count: r.deployments.length }
    }
    const before = await onServer()
    const t0 = Date.now()
    const again = await shem(["call", "fn/greet", "name=Ada", ...on])
    const took = (Date.now() - t0) / 1000
    assert.deepEqual([again.code, again.out], [0, ['"Hello, Ada!"']], again.err.join("\n"))
    const after = await onServer()
    assert.deepEqual(after, before, "an unchanged app the server already runs was deployed again (the server's deployments moved)")
    assert.deepEqual(again.err.filter((l) => DEPLOYED.test(l)), [], "an unchanged app the server already runs was deployed again")
    const kept = again.err.map((l) => /^shem: note: golem-local: \S+ already runs agents-local:main at this revision \((shem-local-[0-9a-f]{16})\)/.exec(l)?.[1]).find((v) => v !== undefined)
    assert.ok(kept !== undefined, `no note that the server runs this build: ${again.err.join(" | ")}`)
    assert.equal(before.label, kept, "the label Golem reports for the current deployment is the build's revision")
    // (the app changed: its greeting, built again)
    const source = join(app, "src", "implementations.ts")
    const text = readFileSync(source, "utf8")
    assert.ok(text.includes("Hello, "), "the app's greeting")
    writeFileSync(source, text.replace("Hello, ", "Hi, "))
    await npm("run", "build")
    const changed = await shem(["call", "fn/greet", "name=Ada", ...on])
    assert.deepEqual([changed.code, changed.out], [0, ['"Hi, Ada!"']], `a changed app was not deployed, or serves the old one: ${changed.err.join(" | ")}`)
    const m = changed.err.map((l) => DEPLOYED.exec(l)).find((x) => x !== null)
    assert.ok(m !== undefined, `a changed app was not deployed: ${changed.err.join(" | ")}`)
    assert.notEqual(m[1], kept, "the changed app's revision")
    assert.equal(m[3], `the server ran ${kept}`, "deployed because the server ran the earlier revision")
    const moved = await onServer()
    assert.ok(moved.current !== before.current && moved.count === before.count + 1 && moved.label === m[1],
      `a changed app's deploy did not move the server's deployments: before ${JSON.stringify(before)}, after ${JSON.stringify(moved)}, its label ${m[1]}`)
    // (the times, said, not judged)
    console.log(`# CLI-GLS5: unchanged command ${took.toFixed(1)} s; the changed app's deploy ${m[2]} s; deployments ${JSON.stringify(before)} then ${JSON.stringify(moved)}`)
  })
} else {
  await check("CLI-GLS4 shem call --provider golem-local without --golem-server starts a throwaway server, says nothing is kept, answers, and leaves no server behind (criterion 10)", async () => {
    const r = await shem(["call", "counter", '{"start":0}', "next", "--provider", "golem-local"])
    assert.deepEqual([r.code, r.out], [0, ["1"]], r.err.join("\n"))
    assert.match(r.err.join("\n"), /^shem: note: golem-local without --golem-server starts a throwaway Golem server for this command/m)
    const left = await run("pgrep", ["-f", "shem-golem-local-.*server run|server run .*shem-golem-local-"])
    assert.deepEqual(left.out, [], "no throwaway server left")
  })
}
process.exit(failed ? 1 : 0)
