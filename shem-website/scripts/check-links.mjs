// Check every internal link (and #anchor) in the built site resolves.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { join } from "node:path"
const dist = new URL("../dist/", import.meta.url).pathname
// The base path the site is served under (astro.config.mjs): every root-relative link must carry it.
const base = "/shem"
const files = []
const walk = (d) => readdirSync(d).forEach((f) => { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : p.endsWith(".html") && files.push(p) })
walk(dist)
const ids = new Map()
const idsOf = (file) => ids.get(file) ?? ids.set(file, new Set([...readFileSync(file, "utf8").matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))).get(file)
const target = (path) => {
  const clean = decodeURI(path)
  for (const c of [clean, join(clean, "index.html"), clean + ".html"]) {
    const f = join(dist, c)
    if (existsSync(f) && statSync(f).isFile()) return f
  }
}
let bad = 0
for (const f of files) {
  const html = readFileSync(f, "utf8")
  for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
    if (/^(https?:|mailto:|data:)/.test(href)) continue
    if (href.startsWith("/") && href !== base && !href.startsWith(base + "/")) { console.log(`${f.slice(dist.length)} -> ${href} (outside the base ${base})`); bad++; continue }
    const local = href.startsWith("/") ? href.slice(base.length) || "/" : href
    if (local.startsWith("/_astro") || local.startsWith("/pagefind")) continue
    const [path, hash] = local.split("#")
    const file = path === "" ? f : path.startsWith("/") ? target(path) : target(join(f.slice(dist.length - 1).replace(/[^/]*$/, ""), path))
    if (!file) { console.log(`${f.slice(dist.length)} -> ${href} (missing page)`); bad++; continue }
    if (hash && file.endsWith(".html") && !idsOf(file).has(decodeURIComponent(hash))) { console.log(`${f.slice(dist.length)} -> ${href} (missing anchor)`); bad++ }
  }
}
console.log(`${files.length} pages, ${bad} broken links`)
process.exit(bad ? 1 : 0)
