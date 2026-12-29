// `shem output-schema` and `--json`'s stderr lines (ticket 79): the document (JSON Schema 2020-12, every command in the
// tree, the shared $defs), --list, one command's entry, an unknown command; that every command in root.ts's `commands`
// has its entry, and the checker (test/properties/output-check.ts, which test/cli-capture.ts runs on every capture of
// every CLI suite) refuses a line no shape describes; with --json each of Shem's own lines one JSON line, its text the
// text line's, its kind the line's; --version --json; output-schema reading no module and no deployment; the website's
// copy of the document equal to it, and the guide naming every shape.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { createServer, type RequestListener } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { Ajv2020 } from "ajv/dist/2020.js"
import * as Cli from "../src/shem/Cli.js"
import { commandNames, tree } from "../src/shem/cli/root.js"
import { KINDS } from "../src/shem/cli/errors.js"
import application from "./cli-app.js"
import { capturedPromise as run, type Captured, type CaptureOptions } from "./cli-capture.js"
import { outputProblems } from "./properties/output-check.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("cli-output")

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const call = (args: ReadonlyArray<string>, options: CaptureOptions = {}) => run(args, { app: application, ...options })
const lines = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const shem = (args: ReadonlyArray<string>, cwd: string, env: Record<string, string>) => new Promise<Captured>((done) => {
  const child = spawn(process.execPath, [bin, ...args], { cwd, env: { PATH: process.env.PATH ?? "", ...env } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
const listen = async (handler: RequestListener) => {
  const server = createServer(handler)
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up))
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() }
}
type J = Record<string, unknown>

/** Every command of the tree, by its words (a subcommand's after its parent's). */
const treeNames = (): ReadonlyArray<string> => {
  const names: Array<string> = []
  const walk = (c: { readonly name: string; readonly subcommands: ReadonlyArray<{ readonly commands: ReadonlyArray<unknown> }> }, prefix: string) => {
    for (const group of c.subcommands) for (const s of group.commands as ReadonlyArray<typeof c>) {
      const name = `${prefix}${s.name}`
      names.push(name)
      walk(s, `${name} `)
    }
  }
  walk(tree as never, "")
  return names
}

const main = async () => {
  // ---------------------------------------------------------------- OUT1 the document; every command has its entry
  const whole = await run(["output-schema"])
  assert.deepEqual([whole.code, whole.err, whole.out.length], [0, [], 1], "one line off a terminal, exit 0")
  const doc = JSON.parse(whole.out[0]!) as J
  assert.equal(doc.$schema, "https://json-schema.org/draft/2020-12/schema")
  assert.deepEqual(doc, Cli.outputSchema(), "Cli.outputSchema() is what it prints")
  new Ajv2020({ strict: false }).compile(doc)
  const named = Object.keys(doc.commands as J)
  assert.deepEqual([...named].sort(), [...treeNames()].sort(), "an entry for every command in the tree (shem --help's, and deploy cloudflare), and only those")
  for (const n of commandNames) assert.ok(named.includes(n), `${n} (root.ts's commands) has its entry`)
  for (const [n, e] of Object.entries(doc.commands as Record<string, J>)) {
    assert.ok(["always", "--json", "never"].includes(e.stdoutJson as string), `${n}: stdoutJson`)
    assert.ok(typeof e.stdout === "object" && typeof e.stderr === "object" && typeof e.description === "string", `${n}: stdout, stderr and a description`)
  }
  for (const d of ["Receipt", "End", "Error", "Issue", "Unavailable", "Unsupported", "Message", "Element", "StreamResult", "Interrupted", "Defect"])
    assert.ok(d in (doc.$defs as J), `$defs.${d}`)
  const tty = await run(["output-schema"], { isTTY: true })
  assert.deepEqual(JSON.parse(tty.out.join("\n")), doc, "indented on a terminal")
  const listed = await run(["output-schema", "--list"])
  assert.deepEqual([listed.code, listed.out, listed.err], [0, named, []], "--list: the commands, one per line")
  const listedJson = await run(["output-schema", "--list", "--json"])
  assert.deepEqual(JSON.parse(listedJson.out[0]!), named, "--list --json: an array")
  const submit = await run(["output-schema", "submit"])
  const entry = JSON.parse(submit.out[0]!) as J
  assert.deepEqual([entry.stdout, entry.stderr], [{ $ref: "#/$defs/Receipt" }, { anyOf: [{ $ref: "#/$defs/End" }, { $ref: "#/$defs/Message" }] }], "submit: a Receipt; an End or a Message")
  assert.deepEqual(entry.$defs, doc.$defs, "with the $defs")
  for (const words of [["deploy", "cloudflare"], ["deploy cloudflare"]]) {
    const r = await run(["output-schema", ...words])
    assert.equal(r.code, 0, `${words.join(" ")}: exit 0`)
    assert.deepEqual((JSON.parse(r.out[0]!) as J).stdout, { $ref: "#/$defs/Deployed" }, `${JSON.stringify(words)}: deploy cloudflare's entry`)
  }
  ok("OUT1 shem output-schema prints one JSON Schema 2020-12 document with an entry for every command in the tree (root.ts's commands included); --list names exactly those, --list --json as an array; output-schema <command> one entry with the $defs")

  // ---------------------------------------------------------------- OUT2 the checker refuses what no shape describes
  const problems = (args: ReadonlyArray<string>, out: ReadonlyArray<string>, err: ReadonlyArray<string>, document: J = doc) =>
    outputProblems(document, args, { code: 0, out, err })
  assert.deepEqual(problems(["submit", "counter", "null", "next"], ['{"actor":{"actor":"counter","key":"arg:"},"method":"next","handle":"h"}'], []), [], "a receipt")
  assert.equal(problems(["submit", "counter", "null", "next"], ['{"actor":"counter","handle":"h"}'], []).length, 1, "submit: stdout that is no receipt")
  assert.equal(problems(["call", "fn/greet"], ['"hi"'], ['{"wrong":1}']).length, 1, "call: a stderr line that is no end")
  assert.equal(problems(["call", "fn/greet"], [], ["{\"error\":\"nope\"}", "shem: a hint"]).length, 0, "an error and a shem: line")
  assert.equal(problems(["call", "fn/greet", "--json"], [], ["shem: a hint"]).length, 1, "a shem: line under --json")
  assert.equal(problems(["call", "fn/greet", "--json"], [], ['{"shem":"x","kind":"nonsense"}']).length, 1, "a Message of no kind")
  assert.equal(problems(["list", "--json"], ["not json"], []).length, 1, "list --json: text on stdout")
  assert.equal(problems(["list"], ["counter null"], []).length, 0, "list: text without --json")
  assert.equal(problems(["targets", "--json"], ['{"name":"x"}'], []).length, 1, "targets --json: an object, not the array")
  // (a command without an entry: what it writes on stdout fails every check of it)
  const without = { ...doc, commands: Object.fromEntries(Object.entries(doc.commands as J).filter(([n]) => n !== "list")) }
  assert.equal(problems(["list", "--json"], ['{"actors":[],"functions":[]}'], [], without).length, 1, "a command without an entry, writing on stdout")
  ok("OUT2 the checker every CLI suite runs on every capture refuses a stdout or stderr line its command's entry does not describe, a shem: line under --json, and anything on stdout from a command without an entry")

  // ---------------------------------------------------------------- OUT3 --json: Shem's own lines as JSON, kinds
  const dropper = await listen((_req, res) => { res.writeHead(200, { "content-type": "application/x-ndjson" }); res.write('{"element":1}\n'); setTimeout(() => res.destroy(), 50) })
  const html = await listen((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<html></html>") })
  const cases: ReadonlyArray<{ readonly args: ReadonlyArray<string>; readonly kinds: ReadonlyArray<string>; readonly app?: boolean }> = [
    { args: ["call", "counter", "alice", "next"], kinds: ["mistake"] },
    { args: ["call", "nosuch", "null", "x"], kinds: ["hint"] },
    { args: ["call", "counter", '{"start":0}', "nxt"], kinds: ["hint"] },
    { args: ["create", "counter", "start:=1"], kinds: ["note"] },
    { args: ["call", "fn/greet", "name=x", "--url", "http://127.0.0.1:1", "--idempotency-key", "k-1"], kinds: ["unreachable", "cut-off"], app: false },
    { args: ["call", "fn/greet", "name=x", "--url", html.base], kinds: ["not-shem"], app: false },
    { args: ["call", "ticker", "null", "count", "to:=9", "--url", dropper.base, "--idempotency-key", "lost-1"], kinds: ["unreachable", "cut-off"], app: false },
    { args: ["list", "nosuch"], kinds: ["hint"] },
    { args: ["output-schema", "nosuch"], kinds: ["mistake"] },
    { args: ["go"], kinds: ["mistake"], app: false }
  ]
  const seen = new Set<string>()
  for (const c of cases) {
    const go = (args: ReadonlyArray<string>) => c.app === false ? run(args) : call(args)
    const text = await go(c.args)
    const json = await go([...c.args, "--json"])
    const what = c.args.join(" ")
    // (a created key is fresh each run)
    const fresh = (out: ReadonlyArray<string>) => out.map((l) => l.replace(/create:[0-9a-f-]{36}/g, "create:K"))
    assert.deepEqual([json.code, fresh(json.out)], [text.code, fresh(text.out)], `${what}: the same exit code and stdout with --json`)
    assert.equal(json.err.length, text.err.length, `${what}: as many stderr lines (${JSON.stringify(text.err)} / ${JSON.stringify(json.err)})`)
    const kinds: Array<string> = []
    text.err.forEach((l, i) => {
      if (!l.startsWith("shem: ")) { assert.equal(json.err[i], l, `${what}: a wire body unchanged`); return }
      const m = JSON.parse(json.err[i]!) as { shem: string; kind: string }
      assert.deepEqual(Object.keys(m), ["shem", "kind"], `${what}: {"shem","kind"}`)
      // (said again, the same words, but where the line names an address of its own: the unreachable port)
      assert.equal(m.shem.replace(/:\d+/g, ":N"), l.slice(6).replace(/:\d+/g, ":N"), `${what}: the same text`)
      assert.ok((KINDS as ReadonlyArray<string>).includes(m.kind))
      kinds.push(m.kind)
      seen.add(m.kind)
    })
    for (const k of c.kinds) assert.ok(kinds.includes(k), `${what}: a ${k} line (${JSON.stringify(kinds)})`)
    assert.ok(text.err.every((l) => !l.startsWith("{\"shem\"")), `${what}: without --json, stderr as before`)
  }
  dropper.close(); html.close()
  for (const k of ["mistake", "hint", "note", "unreachable", "not-shem", "cut-off"]) assert.ok(seen.has(k), `the kind ${k} seen`)
  ok("OUT3 with --json each of Shem's own stderr lines is one JSON line {\"shem\",\"kind\"}, its text the text line's (mistake, hint, note, unreachable, not-shem, cut-off); stdout, wire bodies and exit codes unchanged; without --json stderr is as before")

  // ---------------------------------------------------------------- OUT4 documents with --json, --version --json
  const v = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version
  const version = await run(["--version", "--json"])
  assert.deepEqual([version.code, version.out, version.err], [0, [JSON.stringify({ version: v })], []], "--version --json")
  assert.deepEqual((await run(["--version"])).out, [`shem v${v}`], "--version, text")
  const listJson = await call(["list", "--json"])
  assert.equal(listJson.out.length, 1, "list --json: one document")
  const doctorJson = await call(["doctor", "--json"])
  assert.deepEqual([doctorJson.out.length, typeof (JSON.parse(doctorJson.out[0]!) as J).ok], [1, "boolean"], "doctor --json: one document")
  ok("OUT4 --version --json prints {\"version\"}; list --json and doctor --json one document each, valid against their entries (serve's start line and deploy's in their suites)")

  // ---------------------------------------------------------------- OUT5 Unsupported, for the inspection commands
  const unsupported = (doc.$defs as Record<string, J>).Unsupported!
  assert.deepEqual([...(unsupported.required as ReadonlyArray<string>)].sort(), ["error", "instead", "unsupported"], "Unsupported: error, unsupported and instead")
  assert.match(unsupported.description as string, /exit 5/, "its exit code in its description")
  assert.match(((doc.$defs as Record<string, J>).Message!.description as string), /unsupported \(not supported here, exit 5\)/, "and the kind unsupported")
  ok("OUT5 Unsupported ({error, unsupported, instead}, exit 5) is defined for the inspection commands that write it, and Message's kind unsupported")

  // ---------------------------------------------------------------- OUT6 refusals
  const nosuch = await run(["output-schema", "nosuch"])
  assert.deepEqual([nosuch.code, nosuch.out], [2, []], "an unknown command: exit 2")
  assert.match(nosuch.err[0]!, /^shem: "nosuch" is no shem command: call, trigger, submit, .*output-schema(, [a-z -]+)*$/, "naming the known ones")
  const both = await run(["output-schema", "--list", "call"])
  assert.equal(both.code, 2, "--list with a command: exit 2")
  const help = (await run(["output-schema", "--help"])).out.join("\n")
  for (const l of ["print the JSON Schemas of shem's own output", "shem output-schema [flags] [<command...>]", "--list", "shem output-schema submit"])
    assert.ok(help.includes(l), `output-schema --help: ${l}`)
  assert.ok((await run(["--help"])).out.join("\n").includes("output-schema"), "shem --help lists it")
  ok("OUT6 output-schema nosuch exits 2 naming the known commands; --list with a command is a mistake; its --help matches the sketch")

  // ---------------------------------------------------------------- OUT7 no module, no deployment
  const away = tempDir(join(root, ".cli-output-test-"))
  const elsewhere = await shem(["output-schema"], away, { SHEM_APP: join(away, "missing.js"), SHEM_URL: "http://127.0.0.1:1", SHEM_TARGET: "nowhere" })
  assert.deepEqual([elsewhere.code, elsewhere.err], [0, []], `no module, no deployment: exit 0 (${elsewhere.err.join(" | ")})`)
  assert.deepEqual(JSON.parse(elsewhere.out[0]!), doc, "the same document")
  const withApp = await shem(["output-schema", "call", "--app", join(away, "missing.js")], away, {})
  assert.equal(withApp.code, 0, "--app naming no file: not read")
  ok("OUT7 output-schema reads no module and calls no deployment: it runs with $SHEM_APP, --app, $SHEM_URL and $SHEM_TARGET naming nothing")

  // ---------------------------------------------------------------- OUT8 the website's copy and the guide
  const site = join(root, "..", "shem-website")
  const served = JSON.parse(readFileSync(join(site, "public", "schema", "shem-output.json"), "utf8")) as J
  assert.deepEqual(served, doc, "shem-website/public/schema/shem-output.json is shem output-schema's document (rewrite it: npm run output-schema in shem-website)")
  const guide = readFileSync(join(site, "src", "content", "docs", "docs", "guides", "cli.md"), "utf8")
  const reference = guide.slice(guide.indexOf("## Output reference"))
  assert.ok(guide.includes("## Output reference"), "guides/cli.md has an Output reference section")
  for (const d of Object.keys(doc.$defs as J)) assert.ok(reference.includes(`\`${d}\``), `the Output reference names ${d}`)
  for (const k of KINDS) assert.ok(reference.includes(`\`${k}\``), `the Output reference names the kind ${k}`)
  assert.ok(reference.includes("/shem/schema/shem-output.json"), "and links the document")
  ok("OUT8 the website serves output-schema's document (public/schema/shem-output.json, equal to it), and guides/cli.md's Output reference names every shape and kind")
}

void main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
