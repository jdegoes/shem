// Shem's skill for coding agents (ticket 80): skills/shem/SKILL.md in the Agent Skills format (front matter name and
// description, https://agentskills.io/specification); every command in the tree mentioned in it, so a command cannot ship
// without its line; every command line of its sh blocks run, as a shell runs it, against test/cli-app.ts (check's against
// its provider-less twin, which check needs), each ending with the exit code the skill states; `shem skill` printing it
// byte for byte, `--path` its folder, with no module found; and the skill installed as the skill says, into a folder.
import assert from "node:assert/strict"
import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { commandNames, tree } from "../src/shem/cli/root.js"
import { skillFolder } from "../src/shem/cli/skill.js"
import { capturedPromise as run } from "./cli-capture.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("cli-skill")

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const folder = join(root, "skills", "shem")
const file = join(folder, "SKILL.md")
const text = readFileSync(file, "utf8")

interface Ran { readonly code: number; readonly out: Buffer; readonly err: string }
/** A process's exit code, stdout's bytes and stderr; stdin empty. */
const ended = (child: ChildProcess) => new Promise<Ran>((done) => {
  const out: Array<Buffer> = []
  let err = ""
  child.stdout!.on("data", (b: Buffer) => { out.push(b) })
  child.stderr!.on("data", (b) => { err += b })
  child.on("close", (code) => done({ code: code ?? -1, out: Buffer.concat(out), err }))
})
const env = (path: string, more: Record<string, string> = {}) => ({ PATH: `${path}:${process.env.PATH ?? ""}`, HOME: process.env.HOME ?? "", ...more })
const shemBin = (args: ReadonlyArray<string>, cwd: string, more: Record<string, string> = {}) =>
  ended(spawn(process.execPath, [bin, ...args], { cwd, env: { PATH: process.env.PATH ?? "", ...more }, stdio: ["ignore", "pipe", "pipe"] }))
/** A folder holding `shem`, a script that runs this package's bin, for a shell's PATH. */
const shimFolder = (): string => {
  const dir = tempDir(join(tmpdir(), "shem-skill-bin-"))
  writeFileSync(join(dir, "shem"), `#!/bin/sh\nexec "${process.execPath}" "${bin}" "$@"\n`, { mode: 0o755 })
  return dir
}

/** The front matter's fields (`key: value`, one line each, as SKILL.md writes them) and the body after it. */
const frontMatter = (t: string): { readonly fields: Record<string, string>; readonly body: string } => {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(t)
  assert.ok(m !== null, "SKILL.md starts with YAML front matter between --- lines")
  const fields: Record<string, string> = {}
  for (const line of m[1]!.split("\n")) {
    const f = /^([a-z-]+): (.+)$/.exec(line)
    assert.ok(f !== null, `a front matter line is key: value: ${line}`)
    assert.ok(!(f[1]! in fields), `${f[1]} once`)
    fields[f[1]!] = f[2]!
  }
  return { fields, body: m[2]! }
}

/** The lines of SKILL.md's sh blocks that are not comments, each with the exit code it states (`# exit N`, else 0). */
const commandLines = (t: string): ReadonlyArray<{ readonly line: string; readonly exit: number }> => {
  const lines: Array<{ line: string; exit: number }> = []
  for (const [, block] of t.matchAll(/^```sh\n([\s\S]*?)^```$/gm))
    // (a line ending in | or \ goes on on the next)
    for (const line of block!.replace(/\|\n\s*/g, "| ").replace(/ \\\n\s*/g, " ").split("\n")) {
      if (line.trim() === "" || line.trim().startsWith("#")) continue
      const stated = /#\s*exit (\d+)/.exec(line)
      lines.push({ line, exit: stated === null ? 0 : Number(stated[1]) })
    }
  return lines
}

/** Every command of the tree, by its words (a subcommand's after its parent's: `deploy cloudflare`). */
const treeNames = (): ReadonlyArray<string> => {
  const names: Array<string> = []
  const walk = (c: { readonly name: string; readonly subcommands: ReadonlyArray<{ readonly commands: ReadonlyArray<unknown> }> }, prefix: string) => {
    for (const group of c.subcommands) for (const s of group.commands as ReadonlyArray<typeof c>) {
      names.push(`${prefix}${s.name}`)
      walk(s, `${prefix}${s.name} `)
    }
  }
  walk(tree as never, "")
  return names
}
/** Whether the skill mentions `shem <words>` (not as the start of a longer command's name: `shem deploy` is not `shem deployments`). */
const mentions = (t: string, words: string) => new RegExp(`shem ${words.replace(/[-]/g, "\\-")}(?![\\w-])`).test(t)

const main = async () => {
  // ---------------------------------------------------------------- SKILL1 the Agent Skills format
  const { fields, body } = frontMatter(text)
  assert.deepEqual(Object.keys(fields).filter((k) => !["name", "description", "license", "compatibility", "metadata", "allowed-tools"].includes(k)), [],
    "only the specification's fields (anything else is refused outside Claude Code)")
  assert.match(fields.name!, /^[a-z0-9]+(-[a-z0-9]+)*$/, "name: lowercase letters, digits and single hyphens, none at either end")
  assert.ok(fields.name!.length <= 64, "name: at most 64 characters")
  assert.equal(fields.name, basename(folder), "name: the folder's name")
  assert.ok(fields.description!.length >= 1 && fields.description!.length <= 1024, "description: 1 to 1024 characters")
  assert.doesNotMatch(fields.description!, /[<>]/, "description: no angle brackets")
  assert.match(fields.description!, /Use when/, "description: says when to use it")
  const headings = [...body.replace(/^```[\s\S]*?^```$/gm, "").matchAll(/^(#+) /gm)].map((m) => m[1]!.length)
  assert.deepEqual([headings[0], headings.filter((h) => h === 1).length], [1, 1], "the body starts with its one # heading")
  const length = text.split("\n").length
  assert.ok(length < 300, `short enough to read whole: ${length} lines (under 300; the specification's limit is 500)`)
  for (const [, link] of body.matchAll(/\]\(([^)]+)\)/g)) assert.ok(/^https:\/\//.test(link!) || existsSync(join(folder, link!)), `a link resolves: ${link}`)
  ok("SKILL1 skills/shem/SKILL.md is in the Agent Skills format: front matter name (the folder's, lowercase, at most 64) and description (when to use it, at most 1024), only the specification's fields, under 300 lines")

  // ---------------------------------------------------------------- SKILL2 every command mentioned
  const names = treeNames()
  for (const n of commandNames) assert.ok(names.includes(n), `${n} is in the tree`)
  const missing = names.filter((n) => !mentions(text, n))
  assert.deepEqual(missing, [], "every command in the tree (shem --help's, and deploy's subcommands) is mentioned in the skill as shem <command>: add its line to skills/shem/SKILL.md")
  const help = (await run(["--help"])).out.join("\n")
  for (const n of commandNames) assert.ok(new RegExp(`^  ${n} `, "m").test(help), `shem --help lists ${n}`)
  assert.ok(!mentions("shem deployments", "deploy"), "a mention is the whole word")
  ok("SKILL2 every command in the tree (root.ts's commands, and their subcommands) is mentioned in the skill: a command without its skill line fails here")

  // ---------------------------------------------------------------- SKILL3 every command line runs as the skill says
  const shims = shimFolder()
  const work = tempDir(join(tmpdir(), "shem-skill-run-"))
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "skill-run", private: true, shem: { app: join(root, "dist", "test", "cli-app.js") } }))
  const bare = join(work, "without-provider")
  mkdirSync(bare)
  writeFileSync(join(bare, "package.json"), JSON.stringify({ name: "skill-run-bare", private: true, shem: { app: join(root, "dist", "test", "cli-app-without-provider.js") } }))
  const lines = commandLines(text)
  assert.ok(lines.length >= 20, `the skill's sh blocks hold its examples (${lines.length})`)
  let served: { readonly child: ChildProcess; readonly ended: Promise<Ran>; readonly url: string } | undefined
  for (const { line, exit } of lines) {
    // (a line the skill runs in the background, until stopped: shem serve, on a free port; the later lines reach it there)
    if (/&\s*(#.*)?$/.test(line)) {
      assert.equal(served, undefined, "one server at a time")
      const words = line.replace(/&\s*(#.*)?$/, "").trim().split(/\s+/)
      assert.equal(words[0], "shem", `a background line is a shem command: ${line}`)
      const args = words.slice(1).map((w, i, all) => all[i - 1] === "--port" ? "0" : w)
      const child = spawn(process.execPath, [bin, ...args], { cwd: work, env: env(shims), stdio: ["ignore", "pipe", "pipe"] })
      const end = ended(child)
      let err = ""
      const url = await new Promise<string>((up, down) => {
        child.stderr!.on("data", (b) => {
          err += b
          const m = / at (http:\/\/127\.0\.0\.1:\d+) /.exec(err)
          if (m !== null) up(m[1]!)
        })
        void end.then((r) => down(new Error(`${line} ended (exit ${r.code}) before serving: ${err}`)))
      })
      served = { child, ended: end, url }
      continue
    }
    const command = served === undefined ? line : line.replaceAll("http://127.0.0.1:8787", served.url)
    const cwd = /^shem check\b/.test(line) ? bare : work
    const r = await ended(spawn("sh", ["-c", command], { cwd, env: env(shims), stdio: ["ignore", "pipe", "pipe"] }))
    assert.equal(r.code, exit, `${line}\n  exits ${exit} as the skill says, not ${r.code}\n  stdout: ${r.out.toString()}\n  stderr: ${r.err}`)
  }
  assert.ok(served !== undefined, "the skill serves the application")
  served.child.kill("SIGINT")
  assert.equal((await served.ended).code, 0, "shem serve ends with 0 on Ctrl-C, as the skill says")
  for (const code of [1, 2, 3]) assert.ok(lines.some((l) => l.exit === code), `an example of exit ${code}`)
  ok(`SKILL3 every command line of the skill's sh blocks runs in a shell against test/cli-app.ts (check's against its provider-less twin; shem serve in the background, on a free port), each with the exit code the skill states`)

  // ---------------------------------------------------------------- SKILL4 shem skill
  const away = tempDir(join(tmpdir(), "shem-skill-away-"))
  const nowhere = { SHEM_APP: join(away, "missing.js"), SHEM_URL: "http://127.0.0.1:1", SHEM_TARGET: "nowhere" }
  const printed = await shemBin(["skill"], away, nowhere)
  assert.deepEqual([printed.code, printed.err], [0, ""], "shem skill exits 0 with no module found and nothing reachable")
  assert.ok(printed.out.equals(readFileSync(file)), "shem skill prints the packaged SKILL.md byte for byte")
  const path = await shemBin(["skill", "--path"], away, nowhere)
  assert.deepEqual([path.code, path.err], [0, ""], "shem skill --path exits 0")
  const printedPath = path.out.toString().replace(/\n$/, "")
  assert.equal(printedPath, skillFolder)
  assert.ok(statSync(printedPath).isDirectory() && readFileSync(join(printedPath, "SKILL.md")).equals(readFileSync(file)), "--path prints an existing folder holding SKILL.md")
  assert.equal(resolve(printedPath), folder, "the package's own skills/shem")
  const unknown = await shemBin(["skill", "--nosuch"], away, nowhere)
  assert.equal(unknown.code, 2, "an unknown flag is a usage mistake")
  const inProcess = await run(["skill"])
  assert.deepEqual([inProcess.code, inProcess.out.join("\n") + "\n"], [0, text], "in process, the same text")
  const skillHelp = (await run(["skill", "--help"])).out.join("\n")
  for (const s of ["--path", "shem skill | head -4", "cp -r \"$(shem skill --path)\" .claude/skills/"]) assert.ok(skillHelp.includes(s), `shem skill --help shows ${s}`)
  ok("SKILL4 shem skill prints the packaged SKILL.md byte for byte, --path an existing folder holding it, both exit 0 with no module found; an unknown flag exits 2")

  // ---------------------------------------------------------------- SKILL5 installed as the skill's help says
  const project = tempDir(join(tmpdir(), "shem-skill-install-"))
  const install = await ended(spawn("sh", ["-c", "mkdir -p .claude/skills && cp -r \"$(shem skill --path)\" .claude/skills/"], { cwd: project, env: env(shims), stdio: ["ignore", "pipe", "pipe"] }))
  assert.deepEqual([install.code, install.err], [0, ""], "the install line runs")
  const installed = join(project, ".claude", "skills", "shem")
  assert.deepEqual(readdirSync(join(project, ".claude", "skills")), ["shem"], "one folder, the skill's name")
  assert.deepEqual(readdirSync(installed).sort(), readdirSync(folder).sort(), "the folder's files")
  assert.ok(readFileSync(join(installed, "SKILL.md")).equals(readFileSync(file)), ".claude/skills/shem/SKILL.md is the packaged one")
  assert.equal(frontMatter(readFileSync(join(installed, "SKILL.md"), "utf8")).fields.name, "shem", "its name is its folder's")
  ok("SKILL5 cp -r \"$(shem skill --path)\" .claude/skills/ installs it where Claude Code reads a project's skills: .claude/skills/shem/SKILL.md, named as its folder")
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
