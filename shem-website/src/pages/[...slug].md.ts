// Each docs page as plain Markdown, at its path plus `.md`.
import type { APIRoute, GetStaticPaths } from "astro"
import { getCollection, type CollectionEntry } from "astro:content"
import { toMarkdown } from "../docs-order"

export const getStaticPaths: GetStaticPaths = async () =>
  (await getCollection("docs")).map((entry) => ({ params: { slug: entry.id }, props: { entry } }))

export const GET: APIRoute = ({ props }) =>
  new Response(toMarkdown((props as { entry: CollectionEntry<"docs"> }).entry), {
    headers: { "content-type": "text/markdown; charset=utf-8" }
  })
