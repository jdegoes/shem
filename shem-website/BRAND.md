# Shem brand kit

One hand, one vision: warm dark ground, an editorial serif, one clay
accent, and clay lit from inside. This kit covers every surface: the home
page, the docs, the 404, the social card and the talk decks. The values
below are the live ones; the source of truth is the CSS named in each
section. Change the CSS and this file together.

## The idea

Shem's name is the word placed in a golem to bring clay to life. The
brand is that image: **clay, lit from inside**. Dark, quiet, warm, with
one ember of colour. It is confident and a little wry ("Page not found.
*Nothing else was lost.*"), never loud.

## Colour

Dark is the default everywhere. The light theme exists in the docs only;
the home page, 404, card and decks are dark.

| Role | Dark | Light (docs) |
| --- | --- | --- |
| Page | `#0e0c0a` | `#fbf8f3` |
| Raised band | `#13110e` | — |
| Surface (cards, tables) | `#171411` | `#f3ede4` |
| Code background | `#12100d` | `#fdfbf7` |
| Terminal background | `#0b0a08` | — |
| Text | `#f3ede4` (16.8:1) | `#1a1612` (17.0:1) |
| Secondary text | `#c9c0b4` (10.9:1) | `#463f37` (9.8:1) |
| Muted text | `#8f867a` (5.5:1) | `#6b6258` (5.6:1) |
| Clay: labels, accents | `#f08a5d` (7.9:1) | `#9c441c` (6.1:1) |
| Clay soft: italics, links | `#ffb48f` (11.3:1) | `#9c441c` |
| Clay deep: gradient foot | `#d9572b` | — |
| Clay fill | `#2a1a12` | `#faede4` |
| Hairlines | cream at 8%, 14%, 22% | ink at 10%, 16%, 26% |

- **One accent.** Clay is the only hue in the interface. The light theme
  derives every accent from one darker clay.
- **Sage** (`#9fc4a4` dark, `#376b43` light) appears only in code strings,
  success lines and tip callouts. **Rose** (`#ef8f8f` / `#a8323a`) appears
  only in errors and danger callouts. **Gold** (`#e9c27a` / `#835511`)
  appears only in caution callouts. There is no mint, blue or purple.
- **Every text colour passes WCAG AA** on every background it sits on,
  code comments included. Check new colours before shipping.

Source: `src/styles/landing.css` (`:root`), `src/styles/theme.css`
(docs, both themes).

## Type

- **Instrument Serif:** display. Page and section headings, statements,
  slide titles, the wordmark.
- **Inter** (variable): body, UI, buttons.
- **JetBrains Mono** (variable): code, eyebrows, labels, table heads,
  small controls.

- **Scale** (web): label 0.75rem, small 0.875rem, body 1.0625rem, lede
  1.1875rem, h2 `clamp(2.5rem, 4.4vw, 3.75rem)`, h1
  `clamp(3.25rem, 5.6vw, 5.5rem)`, closing heading
  `clamp(3rem, 7vw, 6rem)`, code 0.8125rem. Decks scale the same faces to
  the slide.
- **Display setting:** weight 400, letter-spacing −0.022em, line-height
  0.98. The same on slides.
- **Prose** is held to 40rem.

### The italic accent

The signature move: a heading ends in an **authored payoff phrase**, set
in Instrument Serif italic, in clay soft:

- Durable actors and functions *for Effect.*
- Any app. Two primitives. *Zero infrastructure.*
- Crash mid-call. *Still one result.*
- Page not found. *Nothing else was lost.*

Rules:

- One payoff per heading, at its end, written as part of the copy. Never
  applied mechanically, for example to the last word of every title.
- Docs page titles are plain: roman, in the text colour. They have no
  payoff phrase.
- Never quote or echo the hero in another heading or label (decision 472).

## Labels

- **Eyebrow:** mono, uppercase, 0.75rem, weight 500, letter-spacing
  0.14em, clay, after a short clay rule (`— DURABILITY`). On slides the
  same, scaled. Plain words that describe or sell a little; never a quote
  of the page's own copy.
- **Navigation labels** (sidebar groups, table of contents, table heads):
  the same mono and tracking, in muted grey, with no rule.

## The mark

- An orange rounded tile holding the glyph (`src/assets/logo.svg`),
  beside the wordmark "Shem" in Instrument Serif.
- Web: in the top bar on every page. Decks: about 27px, top left, on the
  title slides and section dividers only.

## Imagery

- **Clay still lifes, lit from inside, on black:** a single object, one
  key light, an ember glow within, a soft vignette. Warm grade; no cool
  tones. Sources: `public/talk/`, `public/open-mic/`.
- **On the web,** an image is feathered into the page so no edge shows:
  a radial mask that reaches transparent inside its box, and a lighten
  blend over the ground. Used on the social card, the 404 and the home
  page.
- **On the home page,** four stills (cropped copies in `src/assets/`,
  class `.still`), each matched to its section: the clockwork egg in the
  hero, whole, in the open space above the headline beside the code
  window, at the heart of the glow; the lump and the lit bowl, framed
  alike, flanking the Primitives list; the steps with a glowing seam in
  the Durability band's top right; the tools and a lit lump in the
  closing call to action.
- **Rules:** three to five images a page, not one per section. They live
  in backgrounds, gutters and margins, never in the flow, so they push
  nothing apart, and never touch text, the code or the top bar. An
  object shows whole or not at all, never a fragment behind a window.
  Each fades out inside its section. On narrower screens they move or
  drop out: the egg moves beside the text in one column and drops below
  960px, the pair below 1200px, the steps on phones. Decorative:
  `alt=""`, `aria-hidden`, avif and webp, lazy below the fold; the
  hero's is eager and about 20 KB.
- **Story slides are the one exception.** A talk's story moments may use
  clay characters and a light thought bubble: the Effect Days talk's
  "Would they support Golem?" slide (a clay character, a golem figure and
  a cream bubble) is the model. Attendees loved it, and it stays as
  given. Keep such slides rare, keep their chips and labels in the
  system's type, and never carry characters onto the website.

## Atmosphere

- **The ember glow:** radial clay gradients from the top. It fades out at
  its foot, so no edge shows.
- **The grid:** 64px squares in hairline, masked to fade.
- Both are for hero-level openings only: the home hero, the closing call
  to action, the 404 and the social card. Docs pages have neither; they
  are for reading.
- **Clay stills** sit inside that atmosphere: the hero's egg and the
  closing lump are its light source, so the glow and the photo read as
  one.

## Components

- **Buttons.** The primary is a clay gradient pill (`#f6a06f` to
  `#e36c3c`, text `#1d0f07`) and the only primary style anywhere: the top bar,
  the hero, the 404 and the docs. Large page buttons carry a soft clay
  glow; the top bar's is flat. The secondary is a dark pill with a
  hairline border.
- **Tertiary controls** ("Copy a prompt for your coding agent", "View as
  Markdown", "Copy page") are mono ghost pills: mono 0.75rem, a hairline
  border, muted text.
- **Cards and tables:** surface fill, a 1px hairline, radius 16px (small
  elements 10px). Tables are framed the same way, with mono grey heads;
  on phones the first column stays in view while the rest scrolls.
- **Code windows:** the code background, a hairline, radius 16px. The
  window bar (three dots and a mono filename tab) appears **only when
  there is a filename**; otherwise a plain frame. Terminal transcripts
  have their own darker pane and colour each line by kind (command,
  output, failure in rose, result in sage).
- **Code colours:** Vesper with warm strings, in `src/code-themes.mjs`,
  shared by the home page and the docs. Light: Vesper's roles mapped to
  ink and clay on cream.
- **Callouts:** one per meaning, each with one hue in both themes. Note
  is clay, tip sage, caution gold, danger rose. The preview notice
  is always a note titled "Preview".
- **The top bar** is one layout on every page: the brand at the left,
  then Docs · Providers · Reference, GitHub and Get started at the right.
  It is 64px tall, 88% opaque with a 16px blur, and has one hairline.
  Docs add search and the theme button. On phones: the brand and Get
  started (docs add search and the menu). Top-bar links always leave the
  page; no same-page anchors (decision 476).

## Layout and spacing

- **Spacing scale:** 4, 8, 12, 16, 24, 32, 48, 64, 96, 128px
  (`--s-1` to `--s-10`).
- **Container:** 1200px with a gutter of `clamp(1.25rem, 4vw, 2.5rem)`.
- **Section padding:** `clamp(5.5rem, 10vw, 9rem)`.
- Section heads are centred on desktop and left-aligned on phones.
- Nothing scrolls sideways at 390px; code and tables scroll inside their
  frames.

## Voice

- Short and confident. A heading states a strength; the docs carry the
  caveats.
- Accurate always. The home page may sell, but never claims what Shem
  does not do (decision 469).
- Name things by what they are; no internal labels (ticket numbers, test
  ids) on public pages.

## How this kit was checked

Three independent design reviewers (a brand designer, an art director, a
design-system product designer) judged every surface, cold, over three
rounds. Cohesion went from 7, 7, 7 to 8, 8, 7, and all three agreed it
reads as one creator. The rounds and their findings are in
`research/shem-website-redesign-brief.md` in the working repository.
