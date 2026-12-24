// Make and deploy the ordering copy (properties-delivery.mjs and properties-restarts.mjs run on it):
// `node scripts/ordering-copy.mjs <dir>`, on the server SHEM_GOLEM_API_URL and SHEM_GOLEM_HTTP name (npm run
// properties:delivery and properties:restarts run it on their throwaway server, scripts/golem-server.mjs --ordering).
// `--build` makes and builds it only, with no server (npm run test:parallel builds it once, scripts/parallel.mjs);
// `--from=<dir>` clones one built so (`cp -c`, times kept, so its build is current) and deploys it
// (scripts/golem-server.mjs --ordering-from=<dir>).
//
// The copy is this app's provider hosting delivery.ts's `makeDefinitions` (code/shem/test/properties/delivery.ts, read
// from there, so it is always the core suite's) instead of this app's actors, under another app name (shemgolem108) and
// HTTP domain (shem108.localhost:<the server's HTTP port>, a subdomain), with one component:
//   - src/: this app's, with ordering/ordering.ts (every handler spins first, so each turn is a Golem invocation long
//     enough for the restart part's interrupt to land in) and the actors.ts, main.ts and scripts/cards.ts below;
//   - package.json: Shem from code/shem (an absolute path), and the cards script's esbuild made absolute;
//   - golem.yaml: written here, its `agents:` the copy's permission cards (`npm run cards`).
// golem-server.mjs makes it in its run's directory, deleted with the server.
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { rewrite } from "./build-markers.mjs"

const D = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const C = process.argv[2]
const buildOnly = process.argv.includes("--build"), built = process.argv.find((a) => a.startsWith("--from="))?.slice(7)
// (outside this app's directory: Golem's CLI takes the outermost golem.yaml above where it runs for the application,
// so a copy under golem-temp/ deployed this app, shemgolem, instead of the copy)
if (C === undefined || !isAbsolute(C) || C.startsWith(D + "/")) {
  console.error("usage: ordering-copy.mjs <an absolute directory outside code/shem-golem>")
  process.exit(2)
}
const api = process.env.SHEM_GOLEM_API_URL, http = process.env.SHEM_GOLEM_HTTP
if (!buildOnly && (!api || !http)) { console.error("ordering-copy: SHEM_GOLEM_API_URL and SHEM_GOLEM_HTTP name the server (scripts/golem-server.mjs sets them)"); process.exit(2) }
const port = buildOnly ? "" : new URL(http).port || "80"
const say = (s) => console.log(`# ordering-copy: ${s}`)
const sh = (cmd, args, quiet = false) => execFileSync(cmd, args, { cwd: C, stdio: quiet ? ["ignore", "pipe", "inherit"] : "inherit", encoding: "utf8" })
// (the server's ports, from scripts/golem-server.mjs's fragment, copied: golem.yaml includes it)
const ports = () => {
  if (!existsSync(join(D, "golem-server-ports.yaml"))) { console.error("ordering-copy: no golem-server-ports.yaml (scripts/golem-server.mjs writes it)"); process.exit(2) }
  cpSync(join(D, "golem-server-ports.yaml"), join(C, "golem-server-ports.yaml"))
}
if (built !== undefined) {
  if (!isAbsolute(built) || !existsSync(join(built, "golem.yaml"))) { console.error(`ordering-copy: --from=${built}: not a built copy`); process.exit(2) }
  if (existsSync(C)) { console.error(`ordering-copy: ${C} is there already`); process.exit(2) }
  execFileSync("cp", ["-cRp", built, C], { stdio: "inherit" })
  // (its build made current for its path: Golem's build markers name absolute paths)
  for (const l of rewrite(built, C)) say(`a build marker left as it was (${l}): the deploy builds that step again`)
  ports()
  sh("node", ["scripts/deploy.mjs", "-L"])
  say(`deployed ${C}, cloned from ${built} (shem108.localhost:${port})`)
  process.exit(0)
}

mkdirSync(C, { recursive: true })
// (everything but node_modules made afresh)
for (const name of readdirSync(C)) if (name !== "node_modules") rmSync(join(C, name), { recursive: true, force: true })
// (.npmrc: Shem installed as a copy, install-links, as in this app; installed as a link, the build resolved Shem's own
// effect, 4.1.2 in code/shem/node_modules, beside this app's 4.0.0, and failed on its types. Run through npm run, the
// install had the setting from npm's environment, npm_config_install_links, and run without it, as test:parallel's
// steps are, it had not)
for (const name of ["src", "scripts", "package.json", "tsconfig.json", ".npmrc"]) cpSync(join(D, name), join(C, name), { recursive: true })
for (const name of readdirSync(join(C, "src"))) if (/^host.*-types\.ts$/.test(name) || name === "app.ts" || name === "deploy-probe.ts" || name === "deploy-twin.ts") rmSync(join(C, "src", name))
cpSync(join(D, "ordering", "ordering.ts"), join(C, "src", "ordering.ts"))
const delivery = readFileSync(join(D, "..", "shem", "test", "properties", "delivery.ts"), "utf8")
const from = delivery.indexOf("export const makeDefinitions"), to = delivery.indexOf("\n}\n", from)
if (from < 0 || to < 0) { console.error("ordering-copy: no makeDefinitions in delivery.ts"); process.exit(1) }
writeFileSync(join(C, "src", "delivery-defs.ts"), `// makeDefinitions, verbatim from code/shem/test/properties/delivery.ts\n${delivery.slice(from, to + 3)}`)
writeFileSync(join(C, "src", "actors.ts"), `export { orderingActors as mainActors } from "./ordering.js"\n`)
writeFileSync(join(C, "src", "main.ts"), [
  `import { host, cleanupFromEnv } from "./shem-golem.js"`,
  `import { mainActors } from "./actors.js"`,
  `;(host as any)({ actors: mainActors, http: "/shem", cleanup: cleanupFromEnv })`, ""].join("\n"))
writeFileSync(join(C, "scripts", "cards.ts"), [
  `import { cards } from "../src/cards.js"`,
  `import { mainActors } from "../src/actors.js"`,
  `const all = cards([{ component: "shemgolem108:effect-main", actors: mainActors as any }])`,
  `const lines = ["agents:"]`,
  `for (const [type, { initialCard }] of Object.entries(all)) {`,
  `  lines.push(\`  \${type}:\`, "    initialCard:", "      lowerBound:", "        positive:")`,
  `  for (const g of initialCard.lowerBound.positive) lines.push(\`          - "\${g}"\`)`,
  `}`,
  `console.log(lines.join("\\n"))`, ""].join("\n"))
const pkg = JSON.parse(readFileSync(join(C, "package.json"), "utf8"))
// (the real directories: a clone of this app, scripts/parallel.mjs, has links to them beside it)
pkg.dependencies.shem = `file:${realpathSync(join(D, "..", "shem"))}`
pkg.scripts.cards = pkg.scripts.cards.replace("../shem-cloudflare/", `${realpathSync(join(D, "..", "shem-cloudflare"))}/`)
writeFileSync(join(C, "package.json"), JSON.stringify(pkg, null, 2) + "\n")
// (the HTTP API on the subdomain `shem108` of the server's HTTP port: Golem routes a literal `domain` here to no
// deployment, "No deployment for domain"; its `localServer` ports from scripts/golem-server.mjs's fragment, copied)
// (built without a server: a fragment with no ports, replaced by the server's when a clone is deployed)
if (buildOnly) writeFileSync(join(C, "golem-server-ports.yaml"), "manifestVersion: 1.6.0\n")
else ports()
const manifest = (agents) => `manifestVersion: 1.6.0
app: shemgolem108
includes:
  - golem-server-ports.yaml
environments:
  local:
    server: local
secretDefaults:
  local:
    shemDeploy: "{}"
resourceDefaults:
  local:
    credits:
      limit: { type: Capacity, value: 10 }
      enforcementAction: reject
      unit: credit
      units: credits
httpApi:
  deployments:
    local:
      - subdomain: shem108
        scheme: http
        agents:
          ShemHttp: {}
components:
  shemgolem108:effect-main:
    dir: ""
    templates: effect
    env:
      SHEM_GOLEM_API_URL: "{{ SHEM_GOLEM_AGENT_API_URL }}"
      SHEM_GOLEM_API_TOKEN: 5c832d93-ff85-4a8f-9803-513950fdfdb1
${agents}
`
writeFileSync(join(C, "golem.yaml"), manifest(""))
// (the copy installs Shem from code/shem, and its build reads it there: under code/shem's lock (code/shem/test/lock.mjs),
// which fails loudly while code/shem is being built or has no dist/, as every package's reinstall of it does)
const core = realpathSync(join(D, "..", "shem"))
const { copying } = await import(join(core, "test", "lock.mjs"))
let release
try { release = copying(core, `the ordering copy's install and build (${C})`) } catch (e) { console.error(`not ok - ordering-copy: ${e.message}`); process.exit(1) }
rmSync(join(C, "node_modules", "shem"), { recursive: true, force: true })
sh("npm", ["install", "--silent", "--no-audit", "--no-fund"])
writeFileSync(join(C, "golem.yaml"), manifest(sh("npm", ["run", "cards", "--silent"], true).trim()))
sh("golem", ["build", "--force-build", "--skip-check", "-Y"], true)
release()
if (buildOnly) { say(`built ${C}`); process.exit(0) }
sh("node", ["scripts/deploy.mjs", "-L"])
if (!existsSync(join(C, "golem.yaml"))) process.exit(1)
say(`deployed ${C} (shem108.localhost:${port})`)
