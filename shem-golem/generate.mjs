// `shem deploy golem`'s component, generated from the application module (ticket 76; golem-local's too, ticket 57): the
// generator the `shem` command finds as `shem-golem/generate`. Two parts:
//
//   golemYaml   the project's golem.yaml, written once (when the project has none) and the user's from then on: the
//               application, its environments, one component whose folder is the generated one (`dir:
//               .shem/deploy/golem`, Golem's `effect` template), the helper-agent cleanup's REST API in its
//               environment, and the HTTP API deployment that serves Shem's router (`ShemHttp`, at /shem).
//   generate    `.shem/deploy/golem/`, rewritten on every deploy: the Golem application Shem deploys. Its own
//               golem.yaml includes the project's and the permission cards (`cards.yaml`, from src/cards.ts, derived
//               from the module's actor implementations), so Golem's application root is this folder: Golem manages
//               the root's package.json (it pins effect to the Golem Effect SDK's and adds its build tools) and writes
//               its agent guides there, which leaves the project's own package.json, on the effect `shem` needs,
//               untouched. Beside it: package.json (effect pinned to the SDK's), tsconfig.json, and the agent entry
//               (src/main.ts), which imports the module (or the user's `--entry`) and hosts it with `hostApp`
//               (src/app-host.ts).
//
// Golem builds the folder (`golem build` / `golem deploy`, run with `-A .shem/deploy/golem/golem.yaml`): its rollup
// bundles the entry, the module and their imports; effect is Golem's own (embedded at the SDK's version), so the
// module's code runs on that effect.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { spawnSync } from "node:child_process"
import { createRequire, stripTypeScriptTypes } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = realpathSync(dirname(fileURLToPath(import.meta.url)))
const own = JSON.parse(readFileSync(join(here, "package.json"), "utf8"))
/** Where the generated application goes, in the project: `shem deploy golem`'s, and golem-local's (its own, apart
 *  from the deploy's, its golem.yaml standalone). */
export const GENERATED = join(".shem", "deploy", "golem")
export const LOCAL = join(".shem", "local", "golem")
/** The Golem Effect SDK's version, and the effect it embeds (this package's). */
export const SDK = own.dependencies["@golemcloud/effect-golem"]
export const EFFECT = own.dependencies.effect
/** The local server's well-known admin token (public, as shem-golem's golem.yaml says). */
export const LOCAL_TOKEN = "5c832d93-ff85-4a8f-9803-513950fdfdb1"
/** The manifest version this generator writes (Golem 1.6). */
export const MANIFEST_VERSION = "1.6.0"
/** The component's name in a generated golem.yaml: `<app>:main`. */
export const componentOf = (app) => `${app}:main`

/** A Golem application name from a package name: lowercase letters, digits and dashes, starting with a letter. */
export const appNameOf = (name) => {
  const base = String(name ?? "").replace(/^@[^/]*\//, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
  return /^[a-z]/.test(base) ? base : `app-${base || "shem"}`
}

/** The project's golem.yaml, as `shem deploy golem` writes it once (`app`: the application's name). */
export const golemYaml = (app, { dir = ".shem/deploy/golem", localServer } = {}) => `# Written once by shem deploy golem; yours from now on (it is never rewritten, only read).
# shem deploy golem deploys .shem/deploy/golem/golem.yaml, which includes this file and the
# permission cards it generates: run golem commands for this application with
# -A .shem/deploy/golem/golem.yaml.
# Field reference: https://learn.golem.cloud/app-manifest#field-reference

manifestVersion: ${MANIFEST_VERSION}

app: ${app}

environments:
  local:
    server: local
  cloud:
    server: cloud

# Shem's deploy gate (decision 670), an environment secret every Shem agent reads: "{}"
# when it has no value, so the application serves ungated; shem deploy golem sets it
# while it deploys a change of Shem's protocol. Golem applies a default only to a secret
# with no value, never over one shem deploy golem wrote. Add an entry for each
# environment you add.
secretDefaults:
  local:
    shemDeploy: "{}"
  cloud:
    shemDeploy: "{}"

# The application, generated from its module into .shem/deploy/golem/ on every deploy.
# Its helper agents are deleted through Golem's REST API: here the local server's (its
# URL from SHEM_GOLEM_AGENT_API_URL, set by the deploy) and its well-known local admin
# token, which is public. On another server, a token of your own, from a secret.
# Add SHEM_INSPECTION_TOKEN to env (from a secret) to open the router's inspection routes
# (shem actors, inspect, calls, history) to that bearer token; without it they answer 403.
components:
  ${componentOf(app)}:
    dir: ${dir}
    templates: effect
    env:
      SHEM_GOLEM_API_URL: "{{ SHEM_GOLEM_AGENT_API_URL }}"
      SHEM_GOLEM_API_TOKEN: ${LOCAL_TOKEN}

# Shem's router (POST /shem/<actor>/<key>/<method>), served at ${app}.localhost:9006/shem
# on the local server.
httpApi:
  deployments:
    local:
      - subdomain: ${app}
        agents:
          ShemHttp: {}
${localServer === undefined ? "" : `
# The local server's ports (the HTTP API's domain is <app>.localhost:<customRequestPort>).
localServer:
${Object.entries(localServer).map(([k, v]) => `  ${k}: ${v}`).join("\n")}
`}`

/** A path as an import in the generated entry takes it: relative to the entry's folder, with `/`. */
const importPath = (from, file) => {
  const r = relative(from, file).split(sep).join("/")
  return r.startsWith(".") ? r : `./${r}`
}
const json = (v) => `${JSON.stringify(v, null, 2)}\n`

/** The permission cards' `cards.yaml`: `agents:` entries for the component's actor types (src/cards.ts). */
// (src/cards.ts, its types stripped, written into the generated folder and imported from there: Node strips no types
// from a file under node_modules, where this package is installed, and its import of shem then resolves as the
// module's does, to the project's)
// (and each module of this package's it imports, `./<name>.js`, stripped beside it: src/scope-suffix.ts, ticket 32)
const cardsYaml = async (dir, component, actors) => {
  const warn = process.emitWarning
  const strip = (name) => stripTypeScriptTypes(readFileSync(join(here, "src", `${name}.ts`), "utf8"))
  let text, locals
  try {
    process.emitWarning = () => {}
    text = strip("cards")
    locals = [...text.matchAll(/from "\.\/([a-z0-9-]+)\.js"/g)].map((m) => [m[1], strip(m[1])])
  } finally { process.emitWarning = warn }
  const file = join(dir, "cards.mjs"), written = [file, ...locals.map(([n]) => join(dir, `${n}.js`))]
  writeFileSync(file, text)
  for (const [n, t] of locals) writeFileSync(join(dir, `${n}.js`), t)
  let cards
  try { ({ cards } = await import(`${pathToFileURL(file).href}?${Date.now()}`)) } finally { for (const f of written) rmSync(f, { force: true }) }
  const all = cards([{ component, actors }])
  const lines = [`manifestVersion: ${MANIFEST_VERSION}`, "", "# Generated by shem deploy golem from the module's actor implementations (rewritten on every deploy).", "agents:"]
  for (const [type, { initialCard }] of Object.entries(all)) {
    lines.push(`  ${type}:`, "    initialCard:", "      lowerBound:", "        positive:")
    for (const g of initialCard.lowerBound.positive) lines.push(`          - ${JSON.stringify(g)}`)
  }
  return `${lines.join("\n")}\n`
}

/** The module bundled into the generated folder (`src/app.bundle.js`). */
export const BUNDLE = "app.bundle.js"
/** npm install in the generated folder (its package.json's tools; quick once they are there). */
const install = (dir) => {
  const r = spawnSync("npm", ["install", "--prefer-offline", "--no-audit", "--no-fund", "--silent"], { cwd: dir, encoding: "utf8" })
  if (r.error !== undefined || r.status !== 0)
    throw Object.assign(new Error(`npm install in ${dir} failed: ${String(r.error?.message ?? r.stderr ?? "").trim().split("\n")[0]}`), { exitCode: 1 })
}
/** `shem/cli` (or Shem's own `Cli.js`) bundled as its `cli/app.js`, `Cli.app` alone: the rest of the command line is
 *  Node's (as shem-cloudflare's bundle does). */
const cliAppOnly = {
  name: "shem-cli-app-only",
  async resolveId(source, importer, options) {
    if (source !== "shem/cli" && !/[\\/]Cli\.js$/.test(source)) return null
    const found = await this.resolve(source, importer, { ...options, skipSelf: true })
    if (found === null || !/[\\/]Cli\.js$/.test(found.id)) return null
    return found.id.replace(/Cli\.js$/, join("cli", "app.js"))
  }
}
/**
 * The application module bundled into `out` with the generated folder's rollup, so that Golem's build bundles one
 * file: `shem/cli` as `Cli.app` alone (the command line, Node's, is left out), effect left as an import (Golem's own,
 * embedded), as are Node's modules. A module that cannot be bundled is a usage mistake (exit 2), naming why.
 */
const bundleModule = async (dir, module, out) => {
  const from = createRequire(join(dir, "package.json"))
  const load = async (name) => { const m = await import(pathToFileURL(from.resolve(name)).href); return m.default ?? m }
  const { rollup } = await import(pathToFileURL(from.resolve("rollup")).href)
  const [nodeResolve, commonjs, jsonPlugin] = await Promise.all([load("@rollup/plugin-node-resolve"), load("@rollup/plugin-commonjs"), load("@rollup/plugin-json")])
  const plugins = [cliAppOnly, nodeResolve({ extensions: [".mjs", ".js", ".json"] }), commonjs(), jsonPlugin()]
  if (/\.[cm]?tsx?$/.test(module)) {
    const typescript = await load("@rollup/plugin-typescript")
    plugins.push(typescript({ tsconfig: false, include: [join(dirname(module), "**", "*.ts")], compilerOptions: { target: "ES2022", module: "ES2022", moduleResolution: "bundler", noCheck: true, skipLibCheck: true } }))
  }
  try {
    const built = await rollup({ input: module, external: (id) => id === "effect" || id.startsWith("effect/") || id.startsWith("node:"), plugins, onLog: () => {} })
    await built.write({ file: out, format: "esm", inlineDynamicImports: true, sourcemap: false })
    await built.close()
  } catch (e) {
    throw Object.assign(new Error(`the module cannot be bundled for Golem: ${String(e?.message ?? e).split("\n")[0]}`), { exitCode: 2 })
  }
}

/**
 * `.shem/deploy/golem/` written for the project (`project`, its folder): from the module (`module`, its file, whose
 * actor implementations `actors` are) or the user's own entry (`entry`, deployed as it is: it hosts what it hosts, so
 * no cards are derived for it unless `actors` are given), for the component `component` of the project's golem.yaml.
 * Rewritten whole each time (its node_modules kept, so Golem's install is quick). Returns the folder and its
 * golem.yaml (the manifest `golem` is given, `-A`).
 */
export const generate = async ({ project, module, entry, actors = [], component, into = GENERATED, standalone }) => {
  if (module === undefined && entry === undefined) throw Object.assign(new Error("nothing to deploy: give the module or --entry"), { exitCode: 2 })
  const dir = join(project, into)
  mkdirSync(join(dir, "src"), { recursive: true })
  for (const f of ["golem.yaml", "cards.yaml", "cards.mjs", "tsconfig.json", join("src", "main.ts")]) rmSync(join(dir, f), { force: true })
  // (standalone, golem-local's: the manifest given, whole, its component in this folder; else the project's included)
  const projectManifest = join(project, "golem.yaml")
  if (standalone === undefined && !existsSync(projectManifest)) throw Object.assign(new Error(`no golem.yaml in ${project}`), { exitCode: 2 })
  const includes = [...(standalone === undefined ? [importPath(dir, projectManifest).replace(/^\.\//, "")] : []), ...(actors.length > 0 ? ["cards.yaml"] : [])]
  const listed = includes.length === 0 ? [] : ["includes:", ...includes.map((i) => `  - ${JSON.stringify(i)}`), ""]
  writeFileSync(join(dir, "golem.yaml"), standalone !== undefined ? [
    "# Generated by shem --provider golem-local (rewritten on every start): the application Golem builds and deploys",
    "# to the local server, standalone (the project's golem.yaml, if any, is shem deploy golem's).",
    standalone.trimEnd(), "", ...listed].join("\n") : [
    "# Generated by shem deploy golem (rewritten on every deploy): the application Golem builds and deploys,",
    "# rooted here so that Golem manages this folder's package.json, not the project's.",
    `manifestVersion: ${MANIFEST_VERSION}`, "", ...listed].join("\n"))
  if (actors.length > 0) writeFileSync(join(dir, "cards.yaml"), await cardsYaml(dir, component, actors))
  const devDependencies = Object.fromEntries(["@rollup/plugin-commonjs", "@rollup/plugin-json", "@rollup/plugin-node-resolve", "@rollup/plugin-typescript", "@types/node", "rollup", "tslib", "typescript"]
    .map((n) => [n, own.devDependencies[n]]))
  writeFileSync(join(dir, "package.json"), json({ name: "shem-golem-component", private: true, type: "module",
    dependencies: { "@golemcloud/effect-golem": SDK, effect: EFFECT }, devDependencies, overrides: { effect: EFFECT } }))
  const source = (f) => isAbsolute(f) ? f : resolve(project, f)
  const target = source(entry ?? module)
  if (!existsSync(target)) throw Object.assign(new Error(`${entry !== undefined ? "--entry " : "the module "}${target}: no such file`), { exitCode: 2 })
  const src = join(dir, "src")
  // (Golem's build tools, which the bundle below needs before Golem's build runs)
  install(dir)
  if (entry === undefined) await bundleModule(dir, target, join(src, BUNDLE))
  else rmSync(join(src, BUNDLE), { force: true })
  // (this package's sources the entry imports, all of src/ since shem-golem.ts imports modules of its own, and an
  // --entry's own TypeScript; CLI-INIT-GL3 builds it)
  const ownTs = [join(here, "src", "*.ts")]
  const theirs = entry !== undefined && /\.[cm]?tsx?$/.test(target) ? [join(dirname(target), "**", "*.ts")] : []
  writeFileSync(join(dir, "tsconfig.json"), json({
    compilerOptions: { skipLibCheck: true, noCheck: true, target: "ES2022", module: "ES2022", noEmit: true, lib: ["ES2022"], types: ["node"], moduleResolution: "bundler",
      checkJs: false, strict: true, noUncheckedIndexedAccess: true, noImplicitOverride: true, resolveJsonModule: true, esModuleInterop: true, useDefineForClassFields: false },
    include: ["src/**/*.ts", ...ownTs, ...theirs]
  }))
  writeFileSync(join(src, "main.ts"), entry !== undefined ? [
    "// Generated by shem deploy golem (rewritten on every deploy): the agent entry you gave with --entry, deployed as it is.",
    "// @ts-ignore (an entry without type declarations)",
    `import ${JSON.stringify(importPath(src, target))}`, ""].join("\n") : [
    "// Generated by shem deploy golem (rewritten on every deploy): the application module (bundled beside this file)",
    "// hosted in this component.",
    "// @ts-ignore (a bundle without type declarations)",
    `import application from "./${BUNDLE}"`,
    `import { hostApp } from ${JSON.stringify(join(here, "src", "app-host.js").split(sep).join("/"))}`,
    "", "hostApp(application)", ""].join("\n"))
  return { dir, manifest: join(dir, "golem.yaml") }
}
