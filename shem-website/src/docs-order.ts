// Docs in sidebar order, and a page rendered back to plain Markdown.
import type { CollectionEntry } from "astro:content"
import { absolute } from "./site"

const sections: ReadonlyArray<readonly [string, RegExp]> = [
  ["Start here", /^docs(\/(quickstart|why-shem|the-model))?$/],
  ["Concepts", /^docs\/concepts\//],
  ["Guides", /^docs\/guides\//],
  ["Providers", /^docs\/providers/],
  ["Reference", /^docs\/reference\//]
]

const sidebar = [
  "docs", "docs/quickstart", "docs/why-shem", "docs/the-model",
  "docs/concepts/definitions", "docs/concepts/invocations", "docs/concepts/clients",
  "docs/concepts/turns", "docs/concepts/implementations", "docs/concepts/pieces",
  "docs/concepts/calls-and-modes", "docs/concepts/values",
  "docs/guides/streaming", "docs/guides/composing-functions", "docs/guides/composing-actors", "docs/guides/modes", "docs/guides/running", "docs/guides/harnesses", "docs/guides/claude-agent",
  "docs/guides/workspaces", "docs/guides/tools", "docs/guides/durability", "docs/guides/deploys", "docs/guides/idempotency",
  "docs/guides/policies", "docs/guides/http", "docs/guides/cli", "docs/guides/patterns",
  "docs/providers", "docs/providers/memory-sqlite", "docs/providers/cluster",
  "docs/providers/golem", "docs/providers/cloudflare",
  "docs/reference/modules", "docs/reference/handlers", "docs/reference/checks",
  "docs/reference/names", "docs/reference/glossary"
]

export const order = (entries: ReadonlyArray<CollectionEntry<"docs">>) =>
  entries
    .filter((e) => sidebar.includes(e.id))
    .sort((a, b) => sidebar.indexOf(a.id) - sidebar.indexOf(b.id))
    .map((entry) => ({ entry, section: sections.find(([, r]) => r.test(entry.id))?.[0] ?? "Docs" }))

// MDX imports and components are page furniture, not content: drop them.

export const toMarkdown = (e: CollectionEntry<"docs">) => {
  const body = (e.body ?? "")
    .replace(/^import .*$/gm, "")
    .replace(/<\/?(CardGrid|Card|LinkCard)[^>]*>/g, (tag) => {
      const title = tag.match(/title="([^"]*)"/)?.[1]
      const href = tag.match(/href="([^"]*)"/)?.[1]
      const desc = tag.match(/description="([^"]*)"/)?.[1]
      if (href) return `- [${title}](${href})${desc ? `: ${desc}` : ""}`
      return title ? `**${title}.**` : ""
    })
    .replace(/\]\((\/[^)\s]*)\)/g, (_, path) => `](${absolute(path)})`)
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  return `# ${e.data.title}\n\n> ${e.data.description ?? ""}\n\n${body}\n`
}
