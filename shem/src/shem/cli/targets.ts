/**
 * Named targets (ticket 78): `shem.json`'s `"targets"` (or `"shem": {"targets"}` in a package.json), found walking up
 * from the working folder; `--target <name>` (or `$SHEM_TARGET`) uses one, `${NAME}` in its values read from the
 * environment when it is used; `shem targets [--json]` lists them; `recordDeployment` writes a deployment's URL and
 * platform into one (for `deploy`, tickets 75 and 76).
 */
import { Config, Console, Effect, FileSystem, Option, Path } from "effect"
import { Command, Flag } from "effect/cli"
import { closest, firstLine, mistake } from "./errors.js"
import { printJson } from "./output.js"

/** One named target, as its file has it (`${NAME}` unexpanded), and the file it is in. */
export interface NamedTarget {
  readonly name: string
  readonly url?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly provider?: string
  readonly app?: string
  /** The file that defines it (absolute), and its folder, which `app` is resolved against. */
  readonly file: string
  readonly dir: string
}
/** The file the targets are in, and its targets in the file's order. */
export interface TargetFile { readonly file: string; readonly dir: string; readonly kind: "shem.json" | "package.json"; readonly targets: ReadonlyArray<NamedTarget> }

const TARGET_KEYS = ["url", "headers", "provider", "app"] as const
/** `provider` with a `url`: the platform a deployment runs on, read by deploy, rollback and doctor, not by calls. */
export const PLATFORMS = ["cloudflare", "golem", "cluster", "http"] as const
/** `provider` without one: ticket 57's in-process providers. */
export const IN_PROCESS = ["memory", "sqlite", "sqlite:<file>", "cloudflare-local", "golem-local"] as const
const inProcess = (p: string) => p === "memory" || p === "sqlite" || (p.startsWith("sqlite:") && p.length > 7) || p === "cloudflare-local" || p === "golem-local"
const VAR = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}/
const NO_FILE = "no shem.json (or \"shem\": {\"targets\"} in a package.json)"

// ---------------------------------------------------------------- ${NAME}

/** A value's pieces: text, and the environment variables `${NAME}` names (`$${` is a literal `${`); a message if a
 *  `${` names no variable (no `$NAME`, defaults or commands: only `${NAME}`). */
const piecesOf = (value: string): ReadonlyArray<{ readonly text: string } | { readonly variable: string }> | string => {
  const pieces: Array<{ readonly text: string } | { readonly variable: string }> = []
  let text = ""
  for (let i = 0; i < value.length;) {
    if (value.startsWith("$${", i)) { text += "${"; i += 3; continue }
    if (value.startsWith("${", i)) {
      const m = VAR.exec(value.slice(i))
      if (m === null) return `${JSON.stringify(value)}: \${ starts an environment variable, \${NAME} (a letter or _, then letters, digits or _), and nothing else; write $\${ for a literal \${`
      if (text !== "") pieces.push({ text })
      text = ""
      pieces.push({ variable: m[1]! })
      i += m[0].length
      continue
    }
    text += value[i]
    i++
  }
  if (text !== "") pieces.push({ text })
  return pieces
}
const namesVariable = (value: string) => { const p = piecesOf(value); return typeof p !== "string" && p.some((x) => "variable" in x) }
/** A target's value with each `${NAME}` replaced by the variable's value (read through the `ConfigProvider`, the
 *  environment): an unset (or empty) variable is a mistake naming the target and the variable, never an empty value
 *  sent. */
export const expand = (t: NamedTarget, what: string, value: string) => Effect.gen(function* () {
  const pieces = piecesOf(value) as Exclude<ReturnType<typeof piecesOf>, string>
  let out = ""
  for (const p of pieces) {
    if ("text" in p) { out += p.text; continue }
    const v = yield* Config.option(Config.String(p.variable)).pipe(Effect.orElseSucceed(() => Option.none<string>()))
    if (Option.isNone(v) || v.value === "")
      return yield* mistake(`target "${t.name}" (${t.file}): its ${what} names the environment variable ${p.variable}, which is not set`)
    out += v.value
  }
  return out
})

// ---------------------------------------------------------------- the file

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x)
const unknownKeys = (o: Record<string, unknown>, known: ReadonlyArray<string>): string | undefined => {
  const bad = Object.keys(o).filter((k) => !known.includes(k))
  if (bad.length === 0) return undefined
  return bad.map((k) => { const n = closest(k, known); return `"${k}"${n ? ` (did you mean "${n}"?)` : ""}` }).join(", ")
    + ` ${bad.length > 1 ? "are not keys" : "is not a key"}; the keys are ${known.map((k) => `"${k}"`).join(", ")}`
}
/** A target as its file writes it, checked: its keys, their types, a `${...}` that names no variable, and which
 *  providers go with and without a `url`. A message if it is not one. */
const targetOf = (name: string, raw: unknown, file: string, dir: string): NamedTarget | string => {
  if (name === "") return "a target's name is empty"
  if (!isObject(raw)) return `target "${name}" is not an object ({"url": ..., "headers": {...}, "provider": ..., "app": ...})`
  const bad = unknownKeys(raw, TARGET_KEYS)
  if (bad !== undefined) return `target "${name}": ${bad}`
  const { url, headers, provider, app } = raw
  const template = (what: string, v: string) => { const p = piecesOf(v); return typeof p === "string" ? `target "${name}": its ${what} ${p}` : undefined }
  if (url !== undefined) {
    if (typeof url !== "string" || url === "") return `target "${name}": its url is not a string`
    if (!url.startsWith("${") && !/^https?:\/\/[^/]/i.test(url)) return `target "${name}": its url ${JSON.stringify(url)} is not an http:// or https:// URL`
    const m = template("url", url)
    if (m !== undefined) return m
  }
  if (headers !== undefined) {
    if (!isObject(headers)) return `target "${name}": its headers are not an object of names and values`
    const seen = new Set<string>()
    for (const [h, v] of Object.entries(headers)) {
      if (h === "" || /[\s:]/.test(h)) return `target "${name}": ${JSON.stringify(h)} is not a header name`
      if (seen.has(h.toLowerCase())) return `target "${name}": the header ${h} is given twice`
      seen.add(h.toLowerCase())
      if (typeof v !== "string") return `target "${name}": its header ${h} is not a string`
      const m = template(`header ${h}`, v)
      if (m !== undefined) return m
    }
  }
  if (app !== undefined) {
    if (typeof app !== "string" || app === "") return `target "${name}": its app is not a module path`
    const m = template("app", app)
    if (m !== undefined) return m
  }
  if (provider !== undefined && typeof provider !== "string") return `target "${name}": its provider is not a string`
  if (url === undefined && provider === undefined) return `target "${name}" has neither a url (a deployment) nor a provider (in process)`
  if (provider !== undefined && url !== undefined && !(PLATFORMS as ReadonlyArray<string>).includes(provider)) {
    const n = closest(provider, PLATFORMS)
    return `target "${name}": its provider ${JSON.stringify(provider)} is no platform a deployment runs on (${PLATFORMS.join(", ")})${n ? `; did you mean ${n}?` : ""}${inProcess(provider) ? `; ${provider} runs in process, so a target with it has no url` : ""}`
  }
  if (provider !== undefined && url === undefined && !inProcess(provider)) {
    const n = closest(provider, IN_PROCESS)
    return `target "${name}": its provider ${JSON.stringify(provider)} is no in-process provider (${IN_PROCESS.join(", ")})${n ? `; did you mean ${n}?` : ""}${(PLATFORMS as ReadonlyArray<string>).includes(provider) ? `; ${provider} is a deployment's platform, given with its url` : ""}`
  }
  return { name, file, dir, ...(url === undefined ? {} : { url }), ...(headers === undefined ? {} : { headers: headers as Record<string, string> }),
    ...(provider === undefined ? {} : { provider }), ...(app === undefined ? {} : { app }) }
}
/** A targets object checked, each target in the file's order. */
const targetsOf = (targets: unknown, file: string, dir: string, kind: TargetFile["kind"]) => Effect.gen(function* () {
  const where = kind === "shem.json" ? "\"targets\"" : "\"shem\": {\"targets\"}"
  if (!isObject(targets)) return yield* mistake(`${file}: ${where} is not an object of named targets`)
  const out: Array<NamedTarget> = []
  for (const [name, raw] of Object.entries(targets)) {
    const t = targetOf(name, raw, file, dir)
    if (typeof t === "string") return yield* mistake(`${file}: ${t}`)
    out.push(t)
  }
  return { file, dir, kind, targets: out } satisfies TargetFile
})
const readJson = (file: string) => Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const text = yield* Effect.catch(fs.readFileString(file), (e) => mistake(`cannot read ${file}: ${firstLine(e)}`))
  const parsed = yield* Effect.try({ try: () => JSON.parse(text) as unknown, catch: (e) => e }).pipe(
    Effect.catch((e) => mistake(`${file} is not JSON: ${firstLine(e)}`)))
  return { text, parsed }
})
/** The nearest folder's targets, walking up from the working folder: its `shem.json`, or `"shem": {"targets"}` in its
 *  package.json (both in one folder is a mistake, naming both); none if no folder has either. */
export const targetFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const exists = (f: string) => Effect.orElseSucceed(fs.exists(f), () => false)
  let dir = path.resolve(".")
  for (;;) {
    const shemJson = path.join(dir, "shem.json"), packageJson = path.join(dir, "package.json")
    let fromPackage: unknown = undefined
    if (yield* exists(packageJson)) {
      const { parsed } = yield* readJson(packageJson)
      const shem = isObject(parsed) ? parsed.shem : undefined
      if (isObject(shem) && shem.targets !== undefined) fromPackage = shem.targets
    }
    if (yield* exists(shemJson)) {
      if (fromPackage !== undefined) return yield* mistake(`targets are defined twice, in ${shemJson} and in ${packageJson}'s "shem": {"targets"}: keep them in one`)
      const { parsed } = yield* readJson(shemJson)
      if (!isObject(parsed)) return yield* mistake(`${shemJson} is not an object ({"targets": {...}})`)
      const bad = unknownKeys(parsed, ["targets"])
      if (bad !== undefined) return yield* mistake(`${shemJson}: ${bad}`)
      return Option.some(yield* targetsOf(parsed.targets ?? {}, shemJson, dir, "shem.json"))
    }
    if (fromPackage !== undefined) return Option.some(yield* targetsOf(fromPackage, packageJson, dir, "package.json"))
    const up = path.dirname(dir)
    if (up === dir) return Option.none<TargetFile>()
    dir = up
  }
})
/** The target a command uses: `--target` (or `$SHEM_TARGET`, its fallback), looked up; none without one (the file is
 *  not read). An unknown name is a mistake naming the targets there are and the closest. */
export const selectedTarget = (name: Option.Option<string>) => Effect.gen(function* () {
  if (Option.isNone(name)) return Option.none<NamedTarget>()
  const found = yield* targetFile
  const path = yield* Path.Path
  if (Option.isNone(found)) return yield* mistake(`no target "${name.value}": ${NO_FILE} in ${path.resolve(".")} or a folder above it`)
  const t = found.value.targets.find((x) => x.name === name.value)
  if (t !== undefined) return Option.some(t)
  const names = found.value.targets.map((x) => x.name)
  const meant = closest(name.value, names)
  return yield* mistake(`no target "${name.value}" in ${found.value.file}; its targets are: ${names.join(", ") || "none"}${meant ? `; did you mean ${meant}?` : ""}`)
})

// ---------------------------------------------------------------- secrets

const CREDENTIAL = /^(authorization|proxy-authorization|cookie)$|token|secret|key|auth/i
const variableFor = (t: NamedTarget, what: string) =>
  `\${${`${t.name}_${what}`.toUpperCase().replace(/[^A-Z0-9_]+/g, "_").replace(/^([0-9])/, "_$1")}}`
/** Warnings for a target's literal credentials, said on stderr each time it is used: a credential header (its name
 *  `Authorization`, `Proxy-Authorization`, `Cookie`, or holding token, secret, key or auth) whose value names no
 *  variable, among `sent`; a url holding a password, when `url` is used. The command still runs. */
export const warnLiterals = (t: NamedTarget, sent: ReadonlyArray<string>, url: boolean) => Effect.gen(function* () {
  for (const h of sent) {
    const v = t.headers?.[h]
    if (v === undefined || !CREDENTIAL.test(h) || namesVariable(v)) continue
    const what = /^authorization$/i.test(h) ? "token" : /^proxy-authorization$/i.test(h) ? "proxy_token" : h
    yield* Console.error(`shem: warning: target "${t.name}" holds a literal ${h} header; name an environment variable, ${variableFor(t, what)}`)
  }
  if (url && t.url !== undefined) {
    const m = /^[a-z][a-z0-9+.-]*:\/\/[^/@?#]*:([^/@?#]*)@/i.exec(t.url)
    if (m !== null && m[1] !== "" && !namesVariable(m[1]!))
      yield* Console.error(`shem: warning: target "${t.name}" holds a password in its url; name an environment variable, ${variableFor(t, "password")}`)
  }
})

// ---------------------------------------------------------------- deploy's record

/** The indentation a JSON file uses (its first indented line's), so a rewrite keeps it. */
const indentOf = (text: string): string | number => /\n([ \t]+)"/.exec(text)?.[1] ?? 2
/**
 * A deployment recorded in the target `name`: its `url` and `provider` (the platform) written into the file that
 * defines it, every other key and the keys' order kept; never `headers`. With no target of that name, it is added to
 * the targets file there is, else to a new `shem.json` beside the nearest package.json (else in the working folder).
 * For `deploy` (tickets 75, 76), whose `--dry-run` does not call it. Its file, written.
 */
export const recordDeployment = (name: string, deployed: { readonly url: string; readonly provider: string }) => Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const found = yield* targetFile
  const write = (file: string, text: string, value: unknown) => {
    const ending = text === "" || text.endsWith("\n") ? "\n" : ""
    return Effect.as(Effect.catch(fs.writeFileString(file, JSON.stringify(value, null, text === "" ? 2 : indentOf(text)) + ending),
      (e) => mistake(`cannot write ${file}: ${firstLine(e)}`)), file)
  }
  const update = (targets: Record<string, unknown>) => {
    const t = isObject(targets[name]) ? targets[name] : {}
    // (an existing key keeps its place; a new one goes last)
    targets[name] = { ...t, url: deployed.url, provider: deployed.provider }
  }
  if (Option.isSome(found)) {
    const { text, parsed } = yield* readJson(found.value.file)
    const o = parsed as Record<string, unknown>
    const holder = found.value.kind === "shem.json" ? o : o.shem as Record<string, unknown>
    if (!isObject(holder.targets)) holder.targets = {}
    update(holder.targets as Record<string, unknown>)
    return yield* write(found.value.file, text, parsed)
  }
  let dir = path.resolve("."), at = dir
  for (;;) {
    if (yield* Effect.orElseSucceed(fs.exists(path.join(dir, "package.json")), () => false)) { at = dir; break }
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  const targets: Record<string, unknown> = {}
  update(targets)
  return yield* write(path.join(at, "shem.json"), "", { targets })
})

// ---------------------------------------------------------------- shem targets

/** A url as listed: a literal password in it shown as `***`, as a header's value is never shown. */
const shownUrl = (url: string) => url.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/@?#:]*:)([^/@?#]*)@/i, (all, user: string, pass: string) => namesVariable(pass) ? all : `${user}***@`)
const jsonFlag = Flag.Boolean("json").pipe(Flag.withDescription("the targets as JSON (header names only, never values)"), Flag.withoutNegation, Flag.withDefault(false))

export const targets = Command.make("targets", { json: jsonFlag }, ({ json }) => Effect.gen(function* () {
  const found = yield* targetFile
  if (Option.isNone(found)) {
    yield* Console.error(`shem: note: no targets: ${NO_FILE} in ${(yield* Path.Path).resolve(".")} or a folder above it`)
    return json ? yield* printJson([]) : undefined
  }
  const ts = found.value.targets
  if (json) return yield* printJson(ts.map((t) => ({ name: t.name, ...(t.url === undefined ? {} : { url: shownUrl(t.url) }),
    ...(t.provider === undefined ? {} : { provider: t.provider }), headers: Object.keys(t.headers ?? {}), file: t.file })))
  const rows = ts.map((t) => [t.name, t.url === undefined ? t.provider! : shownUrl(t.url), t.url === undefined ? "(in process)" : t.provider ?? "", Object.keys(t.headers ?? {}).join(", ")])
  const widths = [0, 1, 2].map((i) => Math.max(...rows.map((r) => r[i]!.length)))
  for (const r of rows) yield* Console.log(r.map((c, i) => i < 3 ? c.padEnd(widths[i]!) : c).join("  ").trimEnd())
  yield* Console.error(`shem: note: from ${found.value.file}`)
})).pipe(
  Command.withDescription([
    "list the named targets (shem.json, or \"shem\": {\"targets\"} in the nearest package.json); --target <name> on any command uses one",
    "",
    "TARGETS (shem.json)",
    "  { \"targets\": { \"<name>\": { \"url\": ..., \"headers\": {...},",
    "                             \"provider\": ..., \"app\": ... } } }",
    "  ${NAME} in a value reads the environment variable NAME"
  ].join("\n")),
  Command.withExamples([
    { command: "shem targets", description: "each target: name, url (or in-process provider), provider, header names" },
    { command: "shem call counter '{\"start\":0}' next --target staging", description: "a call to the target staging" }
  ]))
