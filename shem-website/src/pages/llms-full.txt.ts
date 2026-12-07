// The whole documentation as one Markdown file, in sidebar order.
import type { APIRoute } from "astro"
import { getCollection } from "astro:content"
import { order, toMarkdown } from "../docs-order"

export const GET: APIRoute = async () => {
  const docs = order(await getCollection("docs"))
  const body = docs.map((d) => toMarkdown(d.entry)).join("\n\n---\n\n")
  return new Response(body + "\n", { headers: { "content-type": "text/plain; charset=utf-8" } })
}
