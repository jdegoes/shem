# The Shem website

The landing page and documentation for Shem, built with
[Astro](https://astro.build) and [Starlight](https://starlight.astro.build).
The design follows the survey in
[`research/agent-framework-websites.md`](../../research/agent-framework-websites.md).

## Run it

```sh
npm install
npm run dev      # http://localhost:4321/shem/
npm run build    # static site in dist/
npm run links    # check every internal link and anchor in dist/
```

## Deployment

The site is served on GitHub Pages from the `jdegoes/shem` repository, at
<https://degoes.net/shem/> (degoes.net is the custom domain of the
account's Pages site, so a repository's site appears under its name).
`astro.config.mjs` sets `site` and `base` (`/shem`), and the workflow
`.github/workflows/pages.yml` at the root of that repository builds
`shem-website/` and deploys `dist/` on every push to `main` that changes
it.

Write root-relative links in the docs as usual (`/docs/quickstart/`):
`rehype-base.mjs` prefixes the base to links and images in Markdown,
`src/components/LinkCard.astro` does so for link cards, and pages and
components use `withBase` from `src/site.ts`. `llms.txt` and the Markdown
twins carry absolute URLs. `npm run links` reports any root-relative link
that misses the base.

## Layout

| Path | Contents |
| --- | --- |
| `src/pages/index.astro` | the landing page |
| `src/styles/landing.css` | the landing page's styles |
| `src/content/docs/docs/` | the docs, one Markdown file per page |
| `src/styles/theme.css` | the docs theme over Starlight |
| `src/components/` | header links, page title, landing code tabs |
| `src/pages/llms.txt.ts` | `/llms.txt`, an index for coding agents |
| `src/pages/llms-full.txt.ts` | `/llms-full.txt`, every page in one file |
| `src/pages/[...slug].md.ts` | each docs page as Markdown, at `<path>.md` |
| `src/site.ts` | the source repository's address, `withBase`, `absolute` |
| `rehype-base.mjs` | prefixes the base path to Markdown links |
| `scripts/` | screenshots, link check, social card |

The sidebar lives in `astro.config.mjs`. A sidebar entry whose page does
not exist is left out with a warning in the build log, and
`src/docs-order.ts` keeps the same order for `llms.txt`.

## Visual review

With the dev server running:

```sh
node scripts/screenshots.mjs http://localhost:4321/shem / /docs/
SCHEME=dark node scripts/screenshots.mjs http://localhost:4321/shem /docs/
node scripts/section-shots.mjs http://localhost:4321/shem/ 390 ".diagram"
```

Screenshots land in `shots/` (ignored by git), at 1440 and 390 pixels
wide; each run reports pages that scroll sideways. `npm run og`
re-renders the social card, `public/og.png`.

## Writing docs

Each page has a `title` and a one-sentence `description`, shown under the
title. Start the body at `##`, lead with what the page covers, and show
code early. Every fact comes from `code/shem/src/shem/README.md`, the
Shem sources, or the provider READMEs.
