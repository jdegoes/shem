// An index of the docs for coding agents (https://llmstxt.org).
import type { APIRoute } from "astro"
import { getCollection } from "astro:content"
import { order } from "../docs-order"
import { absolute } from "../site"

export const GET: APIRoute = async () => {
  const docs = order(await getCollection("docs"))
  const lines = [
    "# Shem",
    "",
    "> Shem is a TypeScript framework for durable, typed agents on Effect: actors and functions with Schemas for everything, run by a provider (memory, SQLite, Effect Cluster, Golem, Cloudflare). It is an early, unpublished preview; the API will change.",
    "",
    "Every page is also served as Markdown at its path plus `.md`. The whole documentation, in one file: " + absolute("/llms-full.txt"),
    ""
  ]
  let section = ""
  for (const d of docs) {
    const s = d.section
    if (s !== section) lines.push("", `## ${s}`, ""), (section = s)
    lines.push(`- [${d.entry.data.title}](${absolute(`/${d.entry.id}.md`)}): ${d.entry.data.description ?? ""}`)
  }
  return new Response(lines.join("\n") + "\n", { headers: { "content-type": "text/plain; charset=utf-8" } })
}
