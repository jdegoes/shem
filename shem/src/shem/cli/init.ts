/**
 * `shem init [dir]` (ticket 59): a small working application (`templates.ts`) written into a folder, made if missing,
 * then the next commands printed. It never prompts, installs or builds: it writes files only. A folder that is not
 * empty is refused (exit 2) unless `--force`, which writes the template's files over any of the same name and leaves
 * the rest; `--dry-run` lists the files and writes none; `--json` prints `{"dir", "provider", "files", "next"}`.
 * `--provider` (the shared flag) names where the application is meant to run: memory, sqlite (the default),
 * cloudflare or golem. While Shem is not on npm, `shem` is a `file:` dependency on the package running `init`, and
 * cloudflare's and golem's on shem-cloudflare and shem-golem beside it.
 */
import { Console, Effect, FileSystem, Option, Path } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { closest, Done, firstLine, mistake } from "./errors.js"
import { printJson } from "./output.js"
import { shownPath } from "./provider.js"
import { root } from "./shared.js"
import { files, TEMPLATES, type Template, type Versions } from "./templates.js"

/** The shem package running this (its folder: `dist/src/shem/cli/` is four below it). */
const shemRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..")
/** Wrangler: 4.102.0 and later has `wrangler deploy --temporary` (ticket 75). */
const WRANGLER = "^4.102.0"

const readJson = (file: string): Record<string, any> | undefined => { try { return JSON.parse(readFileSync(file, "utf8")) } catch { return undefined } }
/** The effect the package running `init` uses: the one Node resolves from it (installed beside it, or above it). */
const effectVersion = (pkg: Record<string, any>): string => {
  for (let dir = shemRoot; ; dir = dirname(dir)) {
    const v = readJson(join(dir, "node_modules", "effect", "package.json"))?.version
    if (typeof v === "string") return v
    if (dirname(dir) === dir) return pkg.peerDependencies?.effect ?? "^4.0.0"
  }
}
/** The versions the template's package.json names, or why they cannot be had (a provider's package missing). */
const versionsOf = (template: Template): Versions | string => {
  const pkg = readJson(join(shemRoot, "package.json")) ?? {}
  const base = { shem: `file:${shemRoot}`, effect: effectVersion(pkg), typescript: pkg.devDependencies?.typescript ?? "^5.9.0" }
  const sibling = (name: string) => {
    const dir = resolve(shemRoot, "..", name)
    const p = readJson(join(dir, "package.json"))
    return p?.name === name ? { dir, p } : undefined
  }
  if (template === "cloudflare") {
    const s = sibling("shem-cloudflare")
    if (s === undefined) return `the cloudflare template depends on shem-cloudflare, which is not beside this shem (${resolve(shemRoot, "..", "shem-cloudflare")})`
    return { ...base, cloudflare: { package: `file:${s.dir}`, esbuild: s.p.devDependencies?.esbuild ?? "*", miniflare: s.p.devDependencies?.miniflare ?? "*", wrangler: WRANGLER } }
  }
  if (template === "golem") {
    const s = sibling("shem-golem")
    if (s === undefined) return `the golem template depends on shem-golem, which is not beside this shem (${resolve(shemRoot, "..", "shem-golem")})`
    return { ...base, golem: { package: `file:${s.dir}`, sdk: s.p.dependencies?.["@golemcloud/effect-golem"] ?? "*" } }
  }
  return base
}

/** npm's rule for a package name: lowercase, URL-safe, not starting with `.` or `_`, an optional `@scope/`, at most
 *  214 characters. */
const validName = (name: string) => name.length <= 214 && /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(name)
/** A folder's name made a valid npm name (lowercase; any other character a `-`; no leading `.`, `_` or `-`). */
const nameOf = (folder: string) => folder.toLowerCase().replace(/[^a-z0-9-._~]+/g, "-").replace(/^[-._]+/, "").replace(/-+$/, "").slice(0, 214)
/** A path as a shell word: quoted when it holds anything but plain characters. */
const shellWord = (word: string) => /^[A-Za-z0-9_./~+-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`

const nextOf = (dir: string, template: Template): ReadonlyArray<string> => {
  const shown = shownPath(dir)
  const here = dir === resolve(".")
  return [
    `${here ? "" : `cd ${shellWord(shown)} && `}npm install && npm run build && npm test`,
    "shem call counter '{\"start\":0}' next",
    "shem serve",
    ...(template === "cloudflare" ? ["shem deploy cloudflare"] : template === "golem" ? ["shem deploy golem"] : [])
  ]
}

const nameFlag = Flag.String("name").pipe(Flag.withMetavar("package"), Flag.withDescription("the package's name (default: the folder's)"), Flag.optional)
const forceFlag = Flag.Boolean("force").pipe(Flag.withDescription("write into a folder that is not empty, over files of the same name"), Flag.withoutNegation, Flag.withDefault(false))
const dryRunFlag = Flag.Boolean("dry-run").pipe(Flag.withDescription("list the files; write none"), Flag.withoutNegation, Flag.withDefault(false))
const jsonFlag = Flag.Boolean("json").pipe(Flag.withDescription("print {\"dir\", \"provider\", \"files\", \"next\"}"), Flag.withoutNegation, Flag.withDefault(false))

export const init = Command.make("init", {
  dir: Argument.String("dir").pipe(Argument.withDescription("the folder (default: the working folder); made if missing"), Argument.optional),
  name: nameFlag, force: forceFlag, dryRun: dryRunFlag, json: jsonFlag
}, ({ dir, name, force, dryRun, json }) => Effect.gen(function* () {
  const shared = yield* root
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const unused = [Option.isSome(shared.app) && "--app", Option.isSome(shared.url) && "--url", shared.header.length > 0 && "-H",
    Option.isSome(shared.golemServer) && "--golem-server"].filter((f): f is string => typeof f === "string")
  if (unused.length > 0) return yield* mistake(`init writes a new application and reaches none: ${unused.join(", ")} ${unused.length > 1 ? "are" : "is"} not for init`)
  // (--provider, the shared flag, read here as the platform the application is meant for)
  const asked = Option.getOrElse(shared.provider, () => "sqlite")
  if (!Object.hasOwn(TEMPLATES, asked)) {
    const platform = asked === "cloudflare-local" ? "cloudflare" : asked === "golem-local" ? "golem" : asked.startsWith("sqlite:") ? "sqlite" : undefined
    const meant = platform ?? closest(asked, Object.keys(TEMPLATES))
    return yield* mistake(`--provider ${JSON.stringify(asked)}: init writes an application for memory, sqlite, cloudflare or golem${meant ? `; did you mean ${meant}?` : ""}`)
  }
  const template = asked as Template
  const target = path.resolve(Option.getOrElse(dir, () => "."))
  const shown = target === path.resolve(".") ? "." : shownPath(target)
  // (the folder: a file is refused; one that is not empty, unless --force)
  const info = yield* fs.stat(target).pipe(Effect.option)
  let existing: ReadonlyArray<string> = []
  if (Option.isSome(info)) {
    if (info.value.type !== "Directory") return yield* mistake(`${shown} is not a folder: give a folder to write the application into`)
    const entries = yield* fs.readDirectory(target).pipe(Effect.catch((e) => Effect.andThen(Console.error(`shem: cannot read ${shown}: ${firstLine(e)}`), Effect.fail(new Done({ code: 1 })))))
    const shownEntries = yield* Effect.forEach([...entries].sort(), (e) => fs.stat(path.join(target, e)).pipe(
      Effect.map((s) => s.type === "Directory" ? `${e}/` : e), Effect.orElseSucceed(() => e)))
    if (shownEntries.length > 0 && !force) return yield* mistake(`${shown} is not empty (${shownEntries.join(", ")}); --force writes over the template's files and leaves the others`)
    existing = entries
  }
  const packageName = Option.getOrElse(name, () => nameOf(path.basename(target)))
  if (Option.isSome(name) && !validName(name.value))
    return yield* mistake(`--name ${JSON.stringify(name.value)} is not a name npm takes: lowercase letters, digits, - . _ ~ (not first: . or _), an optional @scope/, at most 214 characters`)
  if (!validName(packageName)) return yield* mistake(`${shown}'s name makes no package name npm takes: give --name <package>`)
  const versions = versionsOf(template)
  if (typeof versions === "string") return yield* mistake(versions)
  const made = files(packageName, template, versions)
  const next = nextOf(target, template)
  // (the files a --force writes over: those already there)
  const replaced: Array<string> = []
  for (const f of made) if (existing.length > 0 && existsSync(path.join(target, f.path))) replaced.push(f.path)
  const report = (written: ReadonlyArray<string>) => json
    ? printJson({ dir: target, provider: template, files: written, next, ...(dryRun ? { written: false } : {}), ...(replaced.length > 0 ? { replaced } : {}) })
    : Effect.gen(function* () {
      for (const f of written) yield* Console.log(`${shownPath(path.join(target, f))}${replaced.includes(f) ? "   (replaces the file there)" : ""}`)
      yield* Console.log("next:")
      for (const n of next) yield* Console.log(`  ${n}`)
    })
  if (dryRun) return yield* report(made.map((f) => f.path))
  const written: Array<string> = []
  for (const f of made) {
    const file = path.join(target, f.path)
    const wrote = yield* fs.makeDirectory(path.dirname(file), { recursive: true }).pipe(
      Effect.andThen(fs.writeFileString(file, f.text)), Effect.as(true),
      Effect.catch((e) => Effect.andThen(Console.error(`shem: cannot write ${shownPath(file)}: ${firstLine(e)}`), Effect.succeed(false))))
    if (!wrote) {
      yield* Console.error(written.length === 0 ? "shem: no file was written" : `shem: written before it, to remove: ${written.map((w) => shownPath(path.join(target, w))).join(", ")}`)
      return yield* new Done({ code: 1 })
    }
    written.push(f.path)
  }
  return yield* report(written)
})).pipe(
  Command.withShortDescription("write a small working application (a counter actor, a greeting function, its tests) into a folder; print the next commands"),
  Command.withDescription([
    "write a small working application (a counter actor, a greeting function, its tests) into a folder; print the next commands",
    "",
    "--provider names where it is meant to run: memory, sqlite (the default), cloudflare or golem. Every template writes",
    "the same module, Cli.app(definitions, implementations), so it runs on any provider; the choice sets package.json's",
    "\"shem\": {\"provider\"} (memory, sqlite, cloudflare-local, golem-local) and adds what shem deploy uses. init never",
    "prompts, installs or builds: it writes files only."
  ].join("\n")),
  Command.withExamples([
    { command: "shem init hello", description: "hello/package.json, hello/src/definitions.ts, ..., then the next commands" },
    { command: "shem init api --provider cloudflare", description: "a Worker: runs on cloudflare-local, deploys with shem deploy cloudflare" },
    { command: "shem init --force --dry-run", description: "the files it would write into this folder, and which it would replace" }
  ]))
