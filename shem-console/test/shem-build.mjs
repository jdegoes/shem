// Ticket 409: the build tier's first step. The console runs shem as a copy of ../shem (`npm run reinstall`), and that
// copy is ../shem's built `dist/`; a merge that changes ../shem/src leaves `dist/` stale, and the TUI tier then fails
// on a flag the old build lacks. So this builds ../shem (`npm run build` there) when its `dist/` is missing or older
// than any file under its `src/`, and says so; otherwise it says the build is current. `dist/`'s age is its oldest
// file's (shem's build removes `dist/` and writes every file anew).
//
// `node test/shem-build.mjs [dir]`: dir is the shem package (default ../shem). Exits as the build does.
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/** Every file under `dir`, with its modification time in ms. */
const files = (dir) => {
  const out = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) out.push({ path: p, mtime: statSync(p).mtimeMs })
    }
  }
  walk(dir)
  return out
}

/** Why `shem`'s `dist/` must be rebuilt, or undefined when it is current. */
export const staleness = (shem) => {
  const dist = join(shem, "dist")
  const built = existsSync(dist) ? files(dist) : []
  if (built.length === 0) return "dist/ is missing"
  const oldest = Math.min(...built.map((f) => f.mtime))
  const newer = files(join(shem, "src")).filter((f) => f.mtime > oldest)
  if (newer.length === 0) return undefined
  newer.sort((a, b) => b.mtime - a.mtime)
  return `${relative(shem, newer[0].path)}${newer.length > 1 ? ` and ${newer.length - 1} more` : ""} newer than dist/`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const shem = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..", "shem"))
  const why = staleness(shem)
  if (why === undefined) {
    console.log(`[shem-build] ${shem}: dist/ is current`)
  } else {
    console.log(`[shem-build] ${shem}: ${why}; rebuilding it (npm run build)`)
    const r = spawnSync("npm", ["run", "build"], { cwd: shem, stdio: "inherit" })
    if (r.status !== 0) { console.error(`[shem-build] the build failed (${r.status ?? r.signal})`); process.exit(1) }
    console.log(`[shem-build] rebuilt ${shem}/dist`)
  }
}
