// Prefix the site's base path to root-relative links and images in Markdown
// ("/docs/x/" becomes "/shem/docs/x/"), so the docs' sources stay base-free.
export default function rehypeBase(base) {
  const prefix = base.replace(/\/$/, "")
  const fix = (v) => (typeof v === "string" && v.startsWith("/") && !v.startsWith("//") && !v.startsWith(prefix + "/") ? prefix + v : v)
  const walk = (node) => {
    if (node.type === "element" && node.properties) {
      if (node.tagName === "a") node.properties.href = fix(node.properties.href)
      if (node.tagName === "img") node.properties.src = fix(node.properties.src)
    }
    for (const child of node.children ?? []) walk(child)
  }
  return () => (tree) => walk(tree)
}
