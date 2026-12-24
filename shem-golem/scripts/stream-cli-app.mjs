// The application module `shem call` runs in process for scripts/stream-paths.mjs: this app's `slow` actor type, its
// calls made with Shem's client API over the Golem router (`Http.provider`, `$SHEM_GOLEM_HTTP/shem`), so the command's
// own Http.handler streams what the router streams.
// Loaded from code/shem's own tree, as `node ../shem/bin/shem.mjs` is run: this package pins effect 4.0.0 (Golem's
// SDK), and the command's Node layers (@effect/platform-node-shared, a dependency of Shem's) need Shem's effect.
import { need } from "./env.mjs"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"

const shem = new URL("../../shem/", import.meta.url)
const { Layer, Schema } = await import(pathToFileURL(createRequire(new URL("package.json", shem)).resolve("effect")).href)
const { Actor, Http, ShemProvider } = await import(new URL("dist/src/shem/index.js", shem).href)
const Cli = await import(new URL("dist/src/shem/Cli.js", shem).href)

const Slow = Actor.define("slow", { make: { run: Schema.Number }, methods: { go: { emits: Schema.Number, result: Schema.String }, pair: { argument: { millis: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
const env = ShemProvider.remote({ actors: [Slow] }).pipe(Layer.provideMerge(Http.provider(`${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`)))
export default Cli.app([Slow], env)
