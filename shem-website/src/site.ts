// The one place the site's and the source repository's addresses live.
export const SOURCE_URL = "https://github.com/jdegoes/shem"

// The site is served under a base path (`/shem`, on GitHub Pages at
// degoes.net/shem/); root-relative paths in the source get it prefixed.
export const BASE = import.meta.env.BASE_URL.replace(/\/$/, "")
export const SITE = (import.meta.env.SITE ?? "").replace(/\/$/, "")

/** A root-relative path ("/docs/") under the base path ("/shem/docs/"). */
export const withBase = (path: string) => (path.startsWith("/") && !path.startsWith("//") ? BASE + path : path)

/** A root-relative path as an absolute URL ("https://degoes.net/shem/docs/"). */
export const absolute = (path: string) => SITE + withBase(path)
