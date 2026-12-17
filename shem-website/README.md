# The Shem website

The landing page and documentation for Shem, built with
[Astro](https://astro.build) and [Starlight](https://starlight.astro.build).
The design follows a survey of agent framework websites in the design
notes of the working repository this one is synced from
(`research/agent-framework-websites.md` there).

## Run it

```sh
npm install
npm run dev      # http://localhost:4321/shem/
npm run build    # static site in dist/
npm run links    # check every internal link and anchor in dist/
npm test         # build, then check links
npm run output-schema   # rewrite public/schema/shem-output.json from ../shem
```

`public/schema/shem-output.json` is `shem output-schema`'s document (the
JSON Schemas of every `shem` command's output), served at
`/shem/schema/shem-output.json`. Each build checks it is that document
when `../shem` is built (`scripts/output-schema.mjs`); the core's tests
check it always.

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

## The talk

`/talk/` (<https://degoes.net/shem/talk/>) is the Effect Days 2026 talk,
deployed with the site but not linked from it (`noindex`). It is a deck
built into the site: `src/pages/talk/index.astro` holds the 28 static
slides, `src/components/talk/` the shell (`Deck.astro`, `Slide.astro`,
`Cue.astro`), `Code.astro`, which colours code in the talk's
palette (Flue muted, Shem in full colour), and `Sig.astro`, which
colours every Haskell signature (`::` aligned; `.k-sigs` shows them as
an overlay over faded code). `src/styles/talk.css` is the
shell's look, `src/styles/talk-kit.css` the deck's visual kit (title,
agenda, section divider, statement, content header, comparison, thought
bubble) and `src/styles/talk-slides.css` each content slide's body.
`public/talk/` holds the generated clay images (gpt-image-2, no text in
them; `golem.jpg` from the Golem logo) and the Effect logo.

- Keys: `→`, `↓`, `Space` or `PageDown` go forward a step or a slide; `←`,
  `↑`, `PageUp` or `Backspace` go back; `Home` and `End`; `O` the
  overview (click a slide to go there); `F` full screen; `T` a timer
  against the 25-minute slot and the slide number.
- On a phone or with a mouse: tap or click the left third of the screen
  to go back and anywhere else to go forward, or swipe left or right.
- The URL keeps the place: `#/4/2` is slide 4, step 2.
- A slide's children with `data-step="n"` appear at step n. A demo
  that drives its own steps sets `steps` on its `Slide` and listens for
  `talk:step` (and `talk:enter`) events on the slide; a demo that wants a
  key handles it on `document` and calls `preventDefault()`.
- `npm run talk:pdf` writes `talk.pdf` (every step shown, one page per
  slide) as a fallback; build first.

## Layout

| Path | Contents |
| --- | --- |
| `BRAND.md` | the brand kit: colour, type, labels, imagery, components |
| `src/code-themes.mjs` | the code themes, shared by landing and docs |
| `src/pages/index.astro` | the landing page |
| `src/pages/404.astro` | the 404, served by GitHub Pages as `404.html` |
| `src/styles/landing.css` | the landing page's styles |
| `src/content/docs/docs/` | the docs, one Markdown file per page |
| `src/styles/theme.css` | the landing page's system for the docs, dark first |
| `ec.config.mjs` | docs code blocks: a window bar only with a file name |
| `src/components/` | header links, page title, landing parts |
| `src/components/landing/` | landing and 404 top bar, footer, code tabs |
| `src/components/docs/` | header, theme toggle, footer |
| `src/pages/llms.txt.ts` | `/llms.txt`, an index for coding agents |
| `src/pages/llms-full.txt.ts` | `/llms-full.txt`, every page in one file |
| `src/pages/[...slug].md.ts` | each docs page as Markdown, at `<path>.md` |
| `src/site.ts` | the source repository's address, `withBase`, `absolute` |
| `rehype-base.mjs` | prefixes the base path to Markdown links |
| `scripts/` | screenshots, link check, social card, the talk's PDF |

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
re-renders the social card, `public/og-card.png` (renamed when it
changes, so X and other sites that cache cards by URL fetch the new one).

## Writing docs

Each page has a `title` and a one-sentence `description`, shown under the
title. Start the body at `##`, lead with what the page covers, and show
code early. Every fact comes from `code/shem/src/shem/README.md`, the
Shem sources, or the provider READMEs.
