// `shem deploy cloudflare` (ticket 75): the application module as a Cloudflare Worker, deployed with Wrangler. The
// deployer the `shem` command finds as `shem-cloudflare/deploy` (its `deployer`), so `shem` itself holds no Cloudflare
// code. Its steps, each called by the command in turn:
//
//   prepare   Wrangler found (the project's, else on the PATH), the project's Wrangler config read and checked (the
//             binding SHEM to the class ShemActor), the Worker's name, and what the deploy will write
//   account   who Wrangler is signed in as (`wrangler whoami --json`)
//   build     the Worker entry generated from the module (`hostApp`, src/app-host.ts, as cloudflare-local's entry) or
//             the user's `--entry`, bundled as cloudflare-local bundles it (src/local.mjs), into
//             `.shem/deploy/cloudflare/`; a new config written; the bundle started once on Miniflare, so a Worker whose
//             startup throws is refused before anything is uploaded
//   deploy    `wrangler deploy` (or `--dry-run --outdir`, or `--temporary`), its output passed through, and what it
//             reported read back: the URL and version from Wrangler's output file (WRANGLER_OUTPUT_FILE_PATH), the
//             claim URL of a temporary account from its text
//
// And, for `shem deployments cloudflare` and `shem rollback cloudflare` (ticket 77), on their own:
//
//   deployments  `wrangler deployments list --json`, read as Shem prints deployments (newest first, the current one)
//   rollback     `wrangler rollback <version> --message <m> --yes`, its output passed through
//
// A step that cannot go on throws an Error with `exitCode`: 2 a usage mistake (no Wrangler, no name, a config without
// the binding, a module a Worker cannot bundle), 3 the Worker did not start or Cloudflare could not be reached, 4 not
// signed in or refused, 1 any other refusal of Wrangler's.
import { spawn } from "node:child_process"
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, relative, resolve, sep } from "node:path"
import { APP_HOST, bundle, COMPATIBILITY_DATE, COMPATIBILITY_FLAGS } from "./local.mjs"

/** Where the generated entry and bundle go, in the project: rewritten on every deploy, not meant to be edited. */
export const GENERATED = join(".shem", "deploy", "cloudflare")
/** The binding and class every Shem Worker has: one Durable Object class for every actor type and function. */
export const BINDING = "SHEM", CLASS = "ShemActor"
/** The config files Wrangler reads, in the order it looks for them. */
const CONFIGS = ["wrangler.json", "wrangler.jsonc", "wrangler.toml"]
/** The first Wrangler with `deploy --temporary`. */
export const TEMPORARY_SINCE = "4.102.0"
const INSTALL = "install it in the project (npm install -D wrangler) or globally (npm install -g wrangler)"

const refused = (exitCode, message) => Object.assign(new Error(message), { exitCode })
const firstLine = (e) => String(e?.message ?? e).split("\n")[0]
/** A path as a message shows it: relative to the working folder when inside it. */
const shown = (file) => { const r = relative(process.cwd(), file); return r !== "" && !r.startsWith("..") && !r.startsWith(sep) ? r : file }

// ---------------------------------------------------------------- names and configs

/** A package name made a Worker's name: its scope dropped, lowercase letters, digits and dashes, at most 63. */
export const workerName = (name) => name.replace(/^@[^/]*\//, "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+/, "").slice(0, 63).replace(/-+$/, "")
export const isWorkerName = (name) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)

/** JSON with comments and trailing commas (Wrangler's `wrangler.jsonc`), read. */
export const parseJsonc = (text) => {
  let out = ""
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === "\"") {
      let j = i + 1
      while (j < text.length && text[j] !== "\"") j += text[j] === "\\" ? 2 : 1
      out += text.slice(i, j + 1)
      i = j
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++
      out += "\n"
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2)
      i = end < 0 ? text.length : end + 1
    } else out += c
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"))
}

/** The config `deploy` writes once: name, the bundle, the compatibility date and flags of this package's tests, the
 *  binding, and the class declared in `exports` (Cloudflare's declarative form for new Workers, in place of the
 *  `migrations` array), SQLite-backed: a namespace's storage type cannot change once it exists, and the Workers Free
 *  plan has only SQLite-backed Durable Objects. */
export const configOf = (name, main) => [
  "// Written once by `shem deploy cloudflare`; yours from now on: shem never rewrites it, only checks that it binds",
  `// ${BINDING} to the Durable Object class ${CLASS}, which holds every actor and function of the application.`,
  JSON.stringify({
    name, main, compatibility_date: COMPATIBILITY_DATE, compatibility_flags: COMPATIBILITY_FLAGS,
    durable_objects: { bindings: [{ name: BINDING, class_name: CLASS }] },
    exports: { [CLASS]: { type: "durable-object", storage: "sqlite" } }
  }, null, 2), ""].join("\n")

/** An existing config read: its name, its main (resolved), whether it binds SHEM to ShemActor, and whether it
 *  declares the class, in either form: `exports` (a created Durable Object export) or a `migrations` entry creating
 *  it (`new_sqlite_classes`, `new_classes`). A TOML file is read only as far as those keys. */
const readConfig = (file) => {
  const text = readFileSync(file, "utf8")
  if (file.endsWith(".toml")) {
    const name = /^\s*name\s*=\s*"([^"]*)"/m.exec(text)?.[1]
    const main = /^\s*main\s*=\s*"([^"]*)"/m.exec(text)?.[1]
    const bound = /\[\[\s*durable_objects\.bindings\s*\]\][^[]*\bname\s*=\s*"SHEM"[^[]*\bclass_name\s*=\s*"ShemActor"|\[\[\s*durable_objects\.bindings\s*\]\][^[]*\bclass_name\s*=\s*"ShemActor"[^[]*\bname\s*=\s*"SHEM"/.test(text)
    const declared = /\[\s*exports\.ShemActor\s*\][^[]*\btype\s*=\s*"durable-object"/.test(text) || /\bnew_(sqlite_)?classes\s*=\s*\[[^\]]*"ShemActor"/.test(text)
    return { text, name, main: main === undefined ? undefined : resolve(dirname(file), main), bound, declared }
  }
  let parsed
  try { parsed = parseJsonc(text) } catch (e) { throw refused(2, `${shown(file)} is not JSON: ${firstLine(e)}`) }
  const bindings = parsed?.durable_objects?.bindings
  const bound = Array.isArray(bindings) && bindings.some((b) => b?.name === BINDING && b?.class_name === CLASS && b?.script_name === undefined)
  const exported = parsed?.exports?.[CLASS]
  const migrations = Array.isArray(parsed?.migrations) ? parsed.migrations : []
  const declared = (exported?.type === "durable-object" && (exported.state === undefined || exported.state === "created"))
    || migrations.some((m) => [m?.new_sqlite_classes, m?.new_classes].some((c) => Array.isArray(c) && c.includes(CLASS)))
  return { text, name: typeof parsed?.name === "string" ? parsed.name : undefined,
    main: typeof parsed?.main === "string" ? resolve(dirname(file), parsed.main) : undefined, bound, declared }
}

// ---------------------------------------------------------------- Wrangler

/** Wrangler: the project's (node_modules), else `wrangler` on the PATH; undefined if neither. */
export const findWrangler = (project) => {
  try {
    const pkgFile = createRequire(join(project, "shem-deploy.js")).resolve("wrangler/package.json")
    const bin = JSON.parse(readFileSync(pkgFile, "utf8")).bin
    const file = typeof bin === "string" ? bin : bin?.wrangler
    if (typeof file === "string") return { command: process.execPath, prefix: [join(dirname(pkgFile), file)], shown: join(dirname(pkgFile), file) }
  } catch { /* not in the project */ }
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir === "") continue
    const file = join(dir, process.platform === "win32" ? "wrangler.cmd" : "wrangler")
    try { accessSync(file, constants.X_OK); return { command: file, prefix: [], shown: file } } catch { /* not here */ }
  }
  return undefined
}
/** Wrangler run: its output collected, and passed to `output` as it comes (stdout and stderr both: the command's
 *  stdout is only ever its result). */
const run = (wrangler, args, { cwd, env = {}, output = () => {}, interactive = false }) => new Promise((done) => {
  const child = spawn(wrangler.command, [...wrangler.prefix, ...args], {
    cwd, env: { ...process.env, WRANGLER_HIDE_BANNER: "true", ...env }, stdio: [interactive ? "inherit" : "ignore", "pipe", "pipe"]
  })
  let text = "", out = ""
  child.stdout.on("data", (b) => { text += b; out += b; output(String(b)) })
  child.stderr.on("data", (b) => { text += b; output(String(b)) })
  child.on("error", (e) => done({ code: -1, text: `${text}${firstLine(e)}`, out }))
  child.on("close", (code) => done({ code: code ?? -1, text, out }))
})
const older = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number))
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0)
  return false
}

/** What Wrangler's failure says, as an exit code: not signed in or refused (4); the Worker's startup threw, or
 *  Cloudflare could not be reached (3); anything else (1). Read from its text (Wrangler has no codes of its own). */
export const exitOf = (text) =>
  /not authenticated|not logged in|could not authenticate|CLOUDFLARE_API_TOKEN environment variable|Authentication error|\[code: 10000\]|Invalid (access|API) token|token has expired/i.test(text) ? 4
  : /\[code: 10021\]|script startup|Uncaught \w*Error/i.test(text) ? 3
  : /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|could not be reached|network (error|request failed)/i.test(text) ? 3
  : 1
/** Wrangler's own reason, one line: its first error line, else its last line. */
const reasonOf = (text) => {
  // eslint-disable-next-line no-control-regex
  const lines = text.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim()).filter((l) => l !== "")
  const at = lines.findIndex((l) => /^(✘|\[ERROR\]|ERROR|Error)/.test(l))
  const line = (lines[at] ?? lines[lines.length - 1] ?? "no output").replace(/^✘\s*/, "").replace(/^\[ERROR\]\s*/, "")
  // (an API failure's reason is the line after it)
  return at >= 0 && /^A request to the Cloudflare API.* failed\.$/.test(line) && lines[at + 1] !== undefined ? `${line} ${lines[at + 1]}` : line
}

// ---------------------------------------------------------------- the deployer

/** Miniflare, with its temporary folder in one of ours (as test/miniflare-temp.mjs). */
const startsOnMiniflare = async (Miniflare, script, { date, flags }) => {
  const work = mkdtempSync(join(tmpdir(), "shem-cloudflare-deploy-"))
  const before = process.env.TMPDIR
  let said = ""
  let mf
  process.env.TMPDIR = work
  try {
    mf = new Miniflare({ modules: true, scriptPath: script, modulesRoot: dirname(script), compatibilityDate: date, compatibilityFlags: flags, cf: false,
      durableObjects: { [BINDING]: { className: CLASS, useSQLite: true } },
      handleRuntimeStdio: (stdout, stderr) => { for (const s of [stdout, stderr]) s.on("data", (b) => { said += b }) } })
  } finally { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before }
  try { await mf.ready } catch (e) {
    await mf.dispose().catch(() => undefined)
    rmSync(work, { recursive: true, force: true })
    const thrown = said.split("\n").map((l) => l.trim()).find((l) => /Uncaught|Error/.test(l))
    throw refused(3, `the Worker did not start: ${(thrown ?? firstLine(e)).replace(/^.*?Uncaught\s*(\(in promise\)\s*)?/, "")}`)
  }
  await mf.dispose().catch(() => undefined)
  rmSync(work, { recursive: true, force: true })
}

/**
 * The deployer, with how it imports esbuild and Miniflare (a test gives one that cannot, for a project without them:
 * no Miniflare skips the startup check, with a note).
 */
export const make = (imports = { esbuild: () => import("esbuild"), miniflare: () => import("miniflare") }) => ({
  /**
   * The deploy planned, nothing written: Wrangler found (`--temporary`: one that has it), the config read and
   * checked, the name, and the files. `project` is the folder of the nearest package.json; `outdir`, for `dryRun`.
   */
  prepare: async ({ project, name, dryRun = false, outdir, temporary = false, entry }) => {
    const wrangler = findWrangler(project)
    if (wrangler === undefined) throw refused(2, `Wrangler is not installed: deploy cloudflare runs wrangler deploy; ${INSTALL}`)
    if (temporary) {
      const v = /(\d+\.\d+\.\d+)/.exec((await run(wrangler, ["--version"], { cwd: project })).text)?.[1]
      if (v !== undefined && older(v, TEMPORARY_SINCE)) throw refused(2, `--temporary needs Wrangler ${TEMPORARY_SINCE} or later, and this one is ${v} (npm install -D wrangler@latest)`)
    }
    const existing = CONFIGS.map((c) => join(project, c)).find((f) => existsSync(f))
    const generated = join(project, GENERATED)
    const bundleFile = join(generated, "worker.mjs")
    const config = existing === undefined ? undefined : readConfig(existing)
    if (config !== undefined && !config.bound)
      throw refused(2, `${shown(existing)} does not bind ${BINDING} to the Durable Object class ${CLASS}: add {"name": "${BINDING}", "class_name": "${CLASS}"} to its durable_objects.bindings`)
    if (config !== undefined && !config.declared)
      throw refused(2, `${shown(existing)} does not declare the Durable Object class ${CLASS}: add "exports": {"${CLASS}": {"type": "durable-object", "storage": "sqlite"}} (or a migration creating it, if it uses migrations)`)
    const ownEntry = config !== undefined && config.main !== undefined && config.main !== bundleFile
    if (ownEntry && entry !== undefined)
      throw refused(2, `${shown(existing)} names its own entry (main: ${shown(config.main)}), which is deployed as it is: give --entry, or that main, not both`)
    let pkgName
    try { pkgName = JSON.parse(readFileSync(join(project, "package.json"), "utf8")).name } catch { /* none */ }
    const chosen = name ?? config?.name ?? (typeof pkgName === "string" ? workerName(pkgName) : undefined)
    if (chosen === undefined || chosen === "")
      throw refused(2, `the Worker needs a name: give --name <name>${typeof pkgName === "string" ? ` (package.json's name ${JSON.stringify(pkgName)} makes none)` : ", or a \"name\" in package.json"}`)
    if (!isWorkerName(chosen))
      throw refused(2, `${JSON.stringify(chosen)} is not a Worker's name: lowercase letters, digits and dashes, at most 63, not starting or ending with a dash`)
    const out = dryRun ? resolve(project, outdir ?? join(GENERATED, "dry-run")) : undefined
    const configFile = existing ?? (dryRun ? join(out, "wrangler.jsonc") : join(project, "wrangler.jsonc"))
    return {
      project, name: chosen, nameGiven: name !== undefined, wrangler: wrangler.shown, dryRun, temporary, outdir: out,
      // (the files: the generated entry and bundle; the config, existing or to write; whether its entry is the user's)
      generated, entryFile: join(generated, "entry.mjs"), bundleFile, configFile, configNew: existing === undefined, ownEntry,
      userEntry: entry === undefined ? undefined : resolve(entry),
      writes: existing === undefined ? [join(project, "wrangler.jsonc")] : []
    }
  },
  /** Who Wrangler is signed in as: `{ loggedIn, account }` (account as `whoami` names it). Not reached is exit 3. */
  account: async (plan) => {
    const wrangler = findWrangler(plan.project)
    const r = await run(wrangler, ["whoami", "--json"], { cwd: plan.project })
    const json = r.out.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{")).map((l) => { try { return JSON.parse(l) } catch { return undefined } }).find((x) => x !== undefined)
    if (json?.loggedIn === false) return { loggedIn: false }
    if (json?.loggedIn === true) {
      const names = Array.isArray(json.accounts) ? json.accounts.map((a) => a?.name).filter((n) => typeof n === "string") : []
      return { loggedIn: true, account: names.length > 0 ? names.join(", ") : json.email ?? "unknown" }
    }
    const code = exitOf(r.text)
    if (code === 4) return { loggedIn: false }
    if (code === 3) throw refused(3, `Cloudflare could not be reached: ${reasonOf(r.text)}`)
    return { loggedIn: true, account: "unknown (wrangler whoami said no more)" }
  },
  /**
   * The Worker built: its entry (generated from `module`, or the user's `--entry`) bundled into
   * `.shem/deploy/cloudflare/`, a new config written (a dry run's in the outdir, beside a copy of the entry and
   * bundle), and the bundle started once on Miniflare. `note` takes a line for stderr. A config whose `main` is the
   * user's own entry builds nothing.
   */
  build: async (plan, { module, note = () => {} }) => {
    if (plan.ownEntry) return
    let esbuild
    try { esbuild = await imports.esbuild() } catch { throw refused(2, "esbuild is not installed beside shem-cloudflare (npm install -D esbuild): deploy cloudflare bundles the Worker with it") }
    mkdirSync(plan.generated, { recursive: true })
    let entry = plan.userEntry
    if (entry === undefined) {
      entry = plan.entryFile
      writeFileSync(entry, [
        "// Generated by `shem deploy cloudflare` from the application module, on every deploy: do not edit.",
        `import application from ${JSON.stringify(module)}`,
        `import { hostApp } from ${JSON.stringify(APP_HOST)}`,
        "const { ShemActor, worker } = hostApp(application)",
        "export { ShemActor }",
        "export default worker", ""].join("\n"))
    } else if (!existsSync(entry)) throw refused(2, `--entry ${shown(entry)}: no such file`)
    else rmSync(plan.entryFile, { force: true })
    try { await bundle(esbuild, entry, plan.bundleFile, module ?? entry) } catch (e) { throw refused(2, firstLine(e)) }
    let date = COMPATIBILITY_DATE, flags = COMPATIBILITY_FLAGS
    if (plan.configNew) {
      if (plan.dryRun) {
        mkdirSync(plan.outdir, { recursive: true })
        if (plan.userEntry === undefined) copyFileSync(plan.entryFile, join(plan.outdir, "entry.mjs"))
        copyFileSync(plan.bundleFile, join(plan.outdir, "worker.mjs"))
        writeFileSync(plan.configFile, configOf(plan.name, "worker.mjs"))
      } else writeFileSync(plan.configFile, configOf(plan.name, relative(plan.project, plan.bundleFile).split(sep).join("/")))
    } else if (!plan.configFile.endsWith(".toml")) {
      const c = parseJsonc(readFileSync(plan.configFile, "utf8"))
      if (typeof c.compatibility_date === "string") date = c.compatibility_date
      if (Array.isArray(c.compatibility_flags)) flags = c.compatibility_flags
      if (plan.dryRun) {
        mkdirSync(plan.outdir, { recursive: true })
        if (plan.userEntry === undefined) copyFileSync(plan.entryFile, join(plan.outdir, "entry.mjs"))
        copyFileSync(plan.bundleFile, join(plan.outdir, "worker.mjs"))
      }
    }
    let Miniflare
    try { ({ Miniflare } = await imports.miniflare()) } catch {
      note("Miniflare is not installed beside shem-cloudflare, so the Worker's startup is not checked before the upload (npm install -D miniflare)")
      return
    }
    await startsOnMiniflare(Miniflare, plan.bundleFile, { date, flags })
  },
  /**
   * `wrangler deploy`: a dry run (`--dry-run --outdir <outdir>/wrangler`), a temporary account (`--temporary`), or
   * the account Wrangler is signed in to. `output` takes Wrangler's output as it comes; `interactive`, Wrangler given
   * the terminal's stdin. What it reported: `{ url, version, claimUrl, expires }` (each when reported).
   */
  deploy: async (plan, { output = () => {}, interactive = false } = {}) => {
    const wrangler = findWrangler(plan.project)
    const args = ["deploy", "--config", plan.configFile]
    if (plan.nameGiven) args.push("--name", plan.name)
    if (plan.dryRun) args.push("--dry-run", "--outdir", join(plan.outdir, "wrangler"))
    if (plan.temporary) args.push("--temporary")
    mkdirSync(plan.generated, { recursive: true })
    const record = join(plan.generated, "wrangler-output.ndjson")
    rmSync(record, { force: true })
    // (a new config in a dry run's outdir: Wrangler runs there, so its own .wrangler/ is made there too)
    const cwd = plan.dryRun && plan.configNew ? plan.outdir : plan.project
    const r = await run(wrangler, args, { cwd, env: { WRANGLER_OUTPUT_FILE_PATH: record }, output, interactive })
    if (r.code !== 0) {
      const code = exitOf(r.text)
      const why = code === 4 ? "Wrangler is not signed in, or its credentials were refused (wrangler login, or set CLOUDFLARE_API_TOKEN; --temporary deploys without an account)"
        : code === 3 && /\[code: 10021\]|script startup|Uncaught/i.test(r.text) ? "the Worker did not start on Cloudflare"
        : code === 3 ? "Cloudflare could not be reached" : "wrangler deploy failed"
      throw refused(code, `${why}: ${reasonOf(r.text)}`)
    }
    if (plan.dryRun) return {}
    let entries = []
    try { entries = readFileSync(record, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l)) } catch { /* none */ }
    const deployed = entries.reverse().find((e) => e?.type === "deploy") ?? {}
    // eslint-disable-next-line no-control-regex
    const text = r.text.replace(/\x1b\[[0-9;]*m/g, "")
    const targets = Array.isArray(deployed.targets) ? deployed.targets.filter((t) => typeof t === "string") : []
    const url = (targets.find((t) => /^https:\/\//.test(t)) ?? /https:\/\/[^\s]+\.workers\.dev\b/.exec(text)?.[0])?.replace(/\/$/, "")
    const version = typeof deployed.version_id === "string" ? deployed.version_id : /Current Version ID:\s*(\S+)/.exec(text)?.[1]
    const claimUrl = /Claim URL:\s*(\S+)/.exec(text)?.[1]
    const within = /Claim within:\s*(\d+)\s*(minute|hour|second)s?/.exec(text)
    const expires = within === undefined || within === null ? undefined
      : new Date(Date.now() + Number(within[1]) * ({ second: 1_000, minute: 60_000, hour: 3_600_000 })[within[2]]).toISOString()
    return { ...(url === undefined ? {} : { url }), ...(version === undefined ? {} : { version }),
      ...(claimUrl === undefined ? {} : { claimUrl }), ...(expires === undefined ? {} : { expires }) }
  },
  /**
   * The Worker's deployments (ticket 77, `shem deployments cloudflare`), from `wrangler deployments list --json`:
   * `{ name, deployments }`, newest first (`deploymentsOf`). The Worker is `name`, else the config's, else
   * package.json's, as `prepare` names it.
   */
  deployments: async ({ project, name, what = "shem deployments cloudflare" }) => {
    const worker = workerOf(project, name, what)
    const r = await run(worker.wrangler, ["deployments", "list", "--json", ...worker.args], { cwd: project })
    if (r.code !== 0) throw failure(r.text, "wrangler deployments list failed")
    const at = r.out.indexOf("[")
    let raw
    try { raw = JSON.parse(at < 0 ? r.out : r.out.slice(at)) } catch { throw refused(1, `wrangler deployments list printed no JSON: ${reasonOf(r.out)}`) }
    if (!Array.isArray(raw)) throw refused(1, "wrangler deployments list printed no list of deployments")
    return { name: worker.name, deployments: deploymentsOf(raw) }
  },
  /**
   * `wrangler rollback <to> --message <message> --yes` (ticket 77, `shem rollback cloudflare`): the version `to`
   * made the Worker's current deployment. `output` takes Wrangler's output as it comes.
   */
  rollback: async ({ project, name, to, message, output = () => {} }) => {
    const worker = workerOf(project, name, "shem rollback cloudflare")
    const r = await run(worker.wrangler, ["rollback", to, "--message", message, "--yes", ...worker.args], { cwd: project, output })
    if (r.code !== 0) throw failure(r.text, "wrangler rollback failed")
  }
})

// ---------------------------------------------------------------- deployments and rollback (ticket 77)

/** Wrangler, the Worker's name (`name`, else the config's, else package.json's) and the arguments naming both. */
const workerOf = (project, name, what) => {
  const wrangler = findWrangler(project)
  if (wrangler === undefined) throw refused(2, `Wrangler is not installed: ${what} runs wrangler; ${INSTALL}`)
  const existing = CONFIGS.map((c) => join(project, c)).find((f) => existsSync(f))
  const config = existing === undefined ? undefined : readConfig(existing)
  let pkgName
  try { pkgName = JSON.parse(readFileSync(join(project, "package.json"), "utf8")).name } catch { /* none */ }
  const chosen = name ?? config?.name ?? (typeof pkgName === "string" ? workerName(pkgName) : undefined)
  if (chosen === undefined || chosen === "") throw refused(2, "the Worker needs a name: give --name <name>, or a \"name\" in wrangler.jsonc")
  return { wrangler, name: chosen, args: [...(existing === undefined ? [] : ["--config", existing]), "--name", chosen] }
}
/** Wrangler's failure, as `deploy`'s: its exit code (`exitOf`) and why, with its own reason. */
const failure = (text, otherwise) => {
  const code = exitOf(text)
  const why = code === 4 ? "Wrangler is not signed in, or its credentials were refused (wrangler login, or set CLOUDFLARE_API_TOKEN)"
    : code === 3 ? "Cloudflare could not be reached" : otherwise
  return refused(code, `${why}: ${reasonOf(text)}`)
}
/** A time as RFC 3339, to the second (`2026-12-16T10:02:11Z`). */
const rfc3339 = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? String(t) : d.toISOString().replace(/\.\d{3}Z$/, "Z") }
/**
 * Wrangler's deployments (`deployments list --json`, oldest first: `{ id, created_on, annotations, versions:
 * [{ version_id, percentage }] }`) as Shem prints them, newest first: `{ id, created, current, message }`, `id` the
 * version the deployment serves (the one with most traffic; a split deployment also has `versions`), `current` the
 * newest, `message` the deployment's (`workers/message`) or null.
 */
export const deploymentsOf = (raw) => [...raw].sort((a, b) => String(b?.created_on ?? "").localeCompare(String(a?.created_on ?? ""))).map((d, i) => {
  const versions = (Array.isArray(d?.versions) ? d.versions : []).filter((v) => typeof v?.version_id === "string")
    .map((v) => ({ id: v.version_id, percentage: typeof v.percentage === "number" ? v.percentage : 0 }))
  const served = versions.reduce((a, b) => (a === undefined || b.percentage > a.percentage ? b : a), undefined)
  const message = d?.annotations?.["workers/message"]
  return { id: served?.id ?? String(d?.id), created: rfc3339(d?.created_on), current: i === 0, message: typeof message === "string" && message !== "" ? message : null,
    ...(versions.length > 1 ? { versions } : {}) }
})
/** The deployer `shem deploy cloudflare` uses. */
export const deployer = make()
