// @ts-check
import { defineConfig } from "astro/config"
import starlight from "@astrojs/starlight"
import vue from "@astrojs/vue"
import { existsSync } from "node:fs"
import rehypeBase from "./rehype-base.mjs"

// Served on GitHub Pages under degoes.net/shem/.
const site = "https://degoes.net"
const base = "/shem"

// Keep sidebar entries whose page exists; warn about the rest, so a page
// that is missing shows up in the build log instead of failing it.
const docs = new URL("./src/content/docs/", import.meta.url)
const exists = (slug) =>
  [".md", ".mdx", "/index.md", "/index.mdx"].some((ext) => existsSync(new URL(slug + ext, docs)))
const pages = (items) =>
  items.filter((item) => exists(item.slug) || (console.warn(`[sidebar] missing page: ${item.slug}`), false))

export default defineConfig({
  site,
  base,
  markdown: { rehypePlugins: [rehypeBase(base)] },
  devToolbar: { enabled: false },
  integrations: [
    // Vue islands for the talk's interactive demos (src/components/talk/).
    vue(),
    starlight({
      title: "Shem",
      description:
        "Durable actors and functions for Effect: actors remember each conversation, document or game; functions finish what they start.",
      logo: { src: "./src/assets/logo.svg", alt: "Shem" },
      favicon: "/favicon.svg",
      // The site's own 404 (src/pages/404.astro) replaces Starlight's.
      disable404Route: true,
      head: [
        { tag: "meta", attrs: { property: "og:image", content: `${site}${base}/og-card.png` } },
        { tag: "meta", attrs: { property: "og:image:width", content: "1200" } },
        { tag: "meta", attrs: { property: "og:image:height", content: "630" } },
        { tag: "meta", attrs: { name: "twitter:image", content: `${site}${base}/og-card.png` } },
        { tag: "link", attrs: { rel: "alternate", type: "text/plain", title: "llms.txt", href: `${base}/llms.txt` } }
      ],
      customCss: [
        "@fontsource-variable/inter",
        "@fontsource-variable/jetbrains-mono",
        "@fontsource/instrument-serif/400.css",
        "@fontsource/instrument-serif/400-italic.css",
        "./src/styles/theme.css"
      ],
      components: {
        Header: "./src/components/docs/Header.astro",
        SocialIcons: "./src/components/DocsNav.astro",
        ThemeProvider: "./src/components/docs/ThemeProvider.astro",
        ThemeSelect: "./src/components/docs/ThemeSelect.astro",
        Footer: "./src/components/docs/Footer.astro",
        PageTitle: "./src/components/PageTitle.astro"
      },
      // Code blocks: configured in ec.config.mjs (it holds functions).
      lastUpdated: false,
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
      sidebar: [
        {
          label: "Start here",
          items: pages([
            { label: "Introduction", slug: "docs" },
            { label: "Quickstart", slug: "docs/quickstart" },
            { label: "Why Shem", slug: "docs/why-shem" },
            { label: "The model", slug: "docs/the-model" }
          ])
        },
        {
          label: "Concepts",
          items: pages([
            { label: "Definitions", slug: "docs/concepts/definitions" },
            { label: "Invocations", slug: "docs/concepts/invocations" },
            { label: "Clients", slug: "docs/concepts/clients" },
            { label: "Turns and consistency", slug: "docs/concepts/turns" },
            { label: "Implementations", slug: "docs/concepts/implementations" },
            { label: "How the pieces fit", slug: "docs/concepts/pieces" },
            { label: "Calls and modes", slug: "docs/concepts/calls-and-modes" },
            { label: "Values and Schemas", slug: "docs/concepts/values" }
          ])
        },
        {
          label: "Guides",
          items: pages([
            { label: "Streaming functions", slug: "docs/guides/streaming" },
            { label: "Composing functions", slug: "docs/guides/composing-functions" },
            { label: "Composing actors", slug: "docs/guides/composing-actors" },
            { label: "Running a program", slug: "docs/guides/running" },
            { label: "Agents and harnesses", slug: "docs/guides/harnesses" },
            { label: "Claude Agent SDK", slug: "docs/guides/claude-agent" },
            { label: "Workspaces", slug: "docs/guides/workspaces" },
            { label: "Tools and MCP", slug: "docs/guides/tools" },
            { label: "Durability and receipts", slug: "docs/guides/durability" },
            { label: "Deploys", slug: "docs/guides/deploys" },
            { label: "Idempotency keys", slug: "docs/guides/idempotency" },
            { label: "Policies and interception", slug: "docs/guides/policies" },
            { label: "HTTP and webhooks", slug: "docs/guides/http" },
            { label: "The command line", slug: "docs/guides/cli" },
            { label: "Patterns", slug: "docs/guides/patterns" }
          ])
        },
        {
          label: "Providers",
          items: pages([
            { label: "Overview", slug: "docs/providers" },
            { label: "Memory and SQLite", slug: "docs/providers/memory-sqlite" },
            { label: "Effect Cluster", slug: "docs/providers/cluster" },
            { label: "Golem", slug: "docs/providers/golem" },
            { label: "Cloudflare", slug: "docs/providers/cloudflare" }
          ])
        },
        {
          label: "Reference",
          items: pages([
            { label: "Modules", slug: "docs/reference/modules" },
            { label: "Handlers and operations", slug: "docs/reference/handlers" },
            { label: "Compile-time checks", slug: "docs/reference/checks" },
            { label: "Naming rules", slug: "docs/reference/names" },
            { label: "Glossary", slug: "docs/reference/glossary" }
          ])
        }
      ]
    })
  ]
})
