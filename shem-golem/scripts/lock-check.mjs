// This package copies Shem (code/shem) only under Shem's lock (code/shem/test/lock.mjs), as every package does: a
// reinstall (package.json's `reinstall`, which test.sh's setup and scripts/golem-server.mjs --deploy run) and the
// ordering copy's install and build (scripts/ordering-copy.mjs) fail loudly while Shem is being built, or when it has no
// dist/, and copy nothing. Checked on a stand-in layout under the harness's root (deleted at the end), never on code/shem
// itself, whose lock a real build or test may hold: this app's package.json, scripts and sources beside a stand-in
// Shem with the real lock.mjs, its node_modules/shem a marker that must survive.
//   node scripts/lock-check.mjs        (test.sh's setup part runs it)
import { spawn, spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { tempRoot } from "./temp-root.mjs"

const D = resolve(dirname(fileURLToPath(import.meta.url)), "..")
// (under the harness's root, os.tmpdir() or SHEM_GOLEM_TMP: temp-root.mjs, ticket 436)
const ROOT = tempRoot(), PREFIX = "shem-golem-lockcheck-"
const T = mkdtempSync(join(ROOT, PREFIX))
const app = join(T, "shem-golem"), core = join(T, "shem")
let failed = false
const ok = (name, good, why) => { if (good) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${why}`) } }
const env = { ...process.env }
for (const k of Object.keys(env)) if (k.startsWith("npm_") || k === "SHEM_TEST_LOCKS") delete env[k]
let holder
try {
  mkdirSync(join(app, "node_modules", "shem"), { recursive: true })
  writeFileSync(join(app, "node_modules", "shem", "marker"), "the copy before")
  for (const n of ["package.json", ".npmrc", "tsconfig.json", "src", "scripts", "ordering"]) cpSync(join(D, n), join(app, n), { recursive: true })
  mkdirSync(join(core, "test", "properties"), { recursive: true })
  cpSync(join(D, "..", "shem", "test", "lock.mjs"), join(core, "test", "lock.mjs"))
  cpSync(join(D, "..", "shem", "test", "properties", "delivery.ts"), join(core, "test", "properties", "delivery.ts"))
  writeFileSync(join(core, "package.json"), JSON.stringify({ name: "shem", type: "module" }))
  symlinkSync(realpathSync(join(D, "..", "shem-cloudflare")), join(T, "shem-cloudflare"))
  const reinstall = () => spawnSync("npm", ["run", "--silent", "reinstall"], { cwd: app, env, encoding: "utf8", timeout: 60_000 })
  const kept = () => existsSync(join(app, "node_modules", "shem", "marker"))
  const ordering = () => spawnSync("node", [join(app, "scripts", "ordering-copy.mjs"), join(T, "ordering"), "--build"], { cwd: app, env, encoding: "utf8", timeout: 60_000 })
  const said = (r) => `exit ${r.status}: ${`${r.stdout}${r.stderr}`.trim().split("\n").slice(-2).join(" ")}`

  // (a Shem with no dist/)
  let r = reinstall()
  ok("lock-reinstall-without-dist", r.status !== 0 && /has no dist\//.test(r.stderr) && kept(), said(r))

  // (a Shem being built: its build holds its lock, as `npm run build` there does)
  mkdirSync(join(core, "dist"))
  holder = spawn("node", [join(core, "test", "lock.mjs"), "hold", "build", "--", "sleep 120"], { cwd: core, env, stdio: "ignore", detached: true })
  const t0 = Date.now()
  while (!existsSync(join(core, ".test-lock")) && Date.now() - t0 < 30_000) spawnSync("sleep", ["0.1"])
  if (!existsSync(join(core, ".test-lock"))) throw new Error("the stand-in build never took its lock")
  r = reinstall()
  ok("lock-reinstall-during-build", r.status !== 0 && /is being built/.test(r.stderr) && kept(), said(r))
  r = ordering()
  ok("lock-ordering-copy-during-build", r.status !== 0 && /is being built/.test(`${r.stdout}${r.stderr}`) && !existsSync(join(T, "ordering", "node_modules")), said(r))
} catch (e) {
  failed = true
  console.log(`not ok - lock-check: ${e?.message ?? e}`)
} finally {
  if (holder?.pid !== undefined) try { process.kill(-holder.pid, "SIGKILL") } catch {}
  if (T.startsWith(`${ROOT}/${PREFIX}`)) rmSync(T, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
