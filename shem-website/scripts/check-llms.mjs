// After each build (ticket 80): every docs page (src/content/docs) is listed in llms.txt, served as Markdown at its
// path plus `.md`, and held whole in llms-full.txt; and llms.txt's block for coding agents is there. A page added to
// the docs but not to the sidebar order (src/docs-order.ts), which both files follow, fails the build here.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const site = join(dirname(fileURLToPath(import.meta.url)), "..")
const dist = join(site, "dist")
const content = join(site, "src", "content", "docs")
// (astro.config.mjs's site and base)
const origin = "https://degoes.net/shem"

const pages = []
const walk = (d) => readdirSync(d).forEach((f) => {
  const p = join(d, f)
  if (statSync(p).isDirectory()) walk(p)
  else if (/\.mdx?$/.test(f)) pages.push(relative(content, p).replace(/\.mdx?$/, "").replace(/\/index$/, ""))
})
walk(content)

const llms = readFileSync(join(dist, "llms.txt"), "utf8")
const full = readFileSync(join(dist, "llms-full.txt"), "utf8")
const problems = []
for (const id of pages) {
  if (!llms.includes(`](${origin}/${id}.md)`)) problems.push(`${id}: not listed in llms.txt`)
  const md = join(dist, `${id}.md`)
  if (!existsSync(md)) { problems.push(`${id}: no ${id}.md`); continue }
  if (!full.includes(readFileSync(md, "utf8").trimEnd())) problems.push(`${id}: its Markdown is not in llms-full.txt`)
}
const agents = /^## For coding agents\n\n((?:- .*\n)+)/m.exec(llms)
if (agents === null) problems.push("llms.txt has no \"For coding agents\" block")
else for (const path of ["/docs/guides/cli.md", "/skills/shem/SKILL.md", "/schema/shem-output.json"])
  if (!agents[1].includes(`(${origin}${path})`)) problems.push(`llms.txt's block for coding agents does not link ${path}`)

if (problems.length > 0) {
  console.error(`check-llms: ${problems.length} problems:\n  ${problems.join("\n  ")}`)
  process.exit(1)
}
console.log(`check-llms: llms.txt lists all ${pages.length} docs pages, llms-full.txt holds each, and the block for coding agents is there`)
