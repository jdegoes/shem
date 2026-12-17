/**
 * `shem init`'s templates (ticket 59): the files of a small working application (a counter actor, a greeting
 * function, a test calling each through `shem` on memory), the same module on every provider (`Cli.app(definitions,
 * implementations)`, ticket 57); the provider chosen sets package.json's `"shem": {"provider"}` and adds what its
 * deploy uses. Plain text, made from the versions `init` reads (`Versions`); `init.ts` writes them.
 */

/** The providers `init` writes an application for, and the in-process provider each runs on by default. */
export const TEMPLATES = { memory: "memory", sqlite: "sqlite", cloudflare: "cloudflare-local", golem: "golem-local" } as const
export type Template = keyof typeof TEMPLATES

/** What the templates' package.json names: the package running `init` and its siblings (`file:` paths, while Shem is
 *  not on npm), and the versions they use. */
export interface Versions {
  /** `file:` the shem package running `init`. */
  readonly shem: string
  readonly effect: string
  readonly typescript: string
  /** cloudflare: `file:` shem-cloudflare beside it, and its esbuild and Miniflare (which cloudflare-local runs on). */
  readonly cloudflare?: { readonly package: string; readonly esbuild: string; readonly miniflare: string; readonly wrangler: string }
  /** golem: `file:` shem-golem beside it, and the Golem Effect SDK's version (shem-golem's). */
  readonly golem?: { readonly package: string; readonly sdk: string }
}

/** One file: its path in the folder (with `/`), and its text. */
export interface File { readonly path: string; readonly text: string }

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

const packageJson = (name: string, template: Template, v: Versions) => {
  const dependencies: Record<string, string> = { effect: v.effect, shem: v.shem }
  const devDependencies: Record<string, string> = { typescript: v.typescript }
  if (template === "cloudflare" && v.cloudflare !== undefined) {
    dependencies["shem-cloudflare"] = v.cloudflare.package
    Object.assign(devDependencies, { esbuild: v.cloudflare.esbuild, miniflare: v.cloudflare.miniflare, wrangler: v.cloudflare.wrangler })
  }
  if (template === "golem" && v.golem !== undefined) {
    dependencies["@golemcloud/effect-golem"] = v.golem.sdk
    dependencies["shem-golem"] = v.golem.package
  }
  const sorted = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a < b ? -1 : 1))
  return json({
    name, version: "0.1.0", private: true, type: "module",
    scripts: { build: "tsc -p .", test: "node --test" },
    dependencies: sorted(dependencies), devDependencies: sorted(devDependencies),
    shem: { app: "./dist/app.js", provider: TEMPLATES[template] }
  })
}

const tsconfig = json({
  compilerOptions: {
    strict: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true,
    outDir: "dist", rootDir: "src", types: []
  },
  include: ["src"]
})

const definitions = `// What the application offers: each definition a name and Schemas, nothing about how it runs.
import { Schema } from "effect"
import { Actor, Fn } from "shem"

/** A counter, made with a start: next counts up by one, add by any amount; each gives the new count. */
export const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number }, result: Schema.Number }
  }
})

/** A greeting for a name. */
export const Greet = Fn.define("greet", {
  argument: { name: Schema.String },
  result: Schema.String
})
`

const implementations = (template: Template) => `// How each definition behaves.${template === "cloudflare" ? " Nothing here may need Node alone: the same code runs in a\n// Cloudflare Worker (cloudflare-local, shem deploy cloudflare)." : ""}
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "shem"
import { Counter, Greet } from "./definitions.js"

const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.start }) },
  methods: {
    next: ({ state, succeed }) =>
      ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) =>
      ({ state: state + argument.by, do: [succeed(state + argument.by)] })
  }
})

const greet = Fn.implement(Greet)(({ name }) =>
  Effect.succeed(\`Hello, \${name}!\`))

/** Every implementation, without a provider: the command chooses one (--provider), as a deploy does. */
export const implementations = Layer.mergeAll(ShemProvider.host(counter), greet)
`

const app = `// The application the shem command runs: its definitions and implementations, without a provider, so it runs on
// any (package.json's "shem": {"provider"}, or --provider).
import * as Cli from "shem/cli"
import { Counter, Greet } from "./definitions.js"
import { implementations } from "./implementations.js"

export default Cli.app([Counter, Greet], implementations)
`

const test = `// Each definition called through the shem command, on memory (nothing kept). Run npm run build first.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const bin = fileURLToPath(new URL("../node_modules/shem/bin/shem.mjs", import.meta.url))
const shem = (...args) =>
  execFileSync(process.execPath, [bin, ...args, "--provider", "memory"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

test("counter: next counts up from its start", () => {
  assert.equal(shem("call", "counter", '{"start":0}', "next"), "1")
})

test("counter: add adds", () => {
  assert.equal(shem("call", "counter", '{"start":5}', "add", "by:=2"), "7")
})

test("greet greets", () => {
  assert.equal(shem("call", "fn/greet", "name=Ada"), '"Hello, Ada!"')
})
`

const where: Record<Template, string> = {
  memory: "on memory: nothing is kept past a command (or past `shem serve`)",
  sqlite: "on SQLite, in `.shem/store.db`: keys and calls outlive a command",
  cloudflare: "on cloudflare-local: a Cloudflare Worker on Miniflare, its storage in `.shem/cloudflare/`",
  golem: "on golem-local: a local Golem server (the `golem` CLI must be installed)"
}

const readme = (name: string, template: Template) => `# ${name}

A Shem application: a \`counter\` actor and a \`greet\` function
(\`src/definitions.ts\`), their implementations
(\`src/implementations.ts\`), and the module the \`shem\` command runs
(\`src/app.ts\`). package.json's \`"shem"\` field names the module and the
provider it runs on: ${where[template]}.

## Build and test

\`\`\`sh
npm install
npm run build
npm test
\`\`\`

## Call it

\`\`\`sh
shem call counter '{"start":0}' next
shem call fn/greet name=Ada
shem list
\`\`\`

The same module runs on any provider: add \`--provider memory\`,
\`sqlite\`, \`cloudflare-local\` or \`golem-local\`.

## Serve it

\`\`\`sh
shem serve
\`\`\`

Other commands reach the server with \`--url\`.
${template === "cloudflare" ? `
## Deploy it

\`\`\`sh
shem deploy cloudflare
\`\`\`

The first deploy writes \`wrangler.jsonc\`; the Worker's name is this
package's name.
` : template === "golem" ? `
## Deploy it

\`\`\`sh
shem deploy golem
\`\`\`

The first deploy writes \`golem.yaml\`; the application's name is this
package's name. It needs the \`golem\` CLI.
` : ""}`

const gitignore = (template: Template) => ["node_modules", "dist", ".shem", ...(template === "cloudflare" ? [".wrangler"] : [])].join("\n") + "\n"

/** The template's files, in the order they are written and listed. */
export const files = (name: string, template: Template, versions: Versions): ReadonlyArray<File> => [
  { path: "package.json", text: packageJson(name, template, versions) },
  { path: ".npmrc", text: "install-links=true\n" },
  { path: ".gitignore", text: gitignore(template) },
  { path: "tsconfig.json", text: tsconfig },
  { path: "README.md", text: readme(name, template) },
  { path: "src/definitions.ts", text: definitions },
  { path: "src/implementations.ts", text: implementations(template) },
  { path: "src/app.ts", text: app },
  { path: "test/app.test.mjs", text: test }
]
