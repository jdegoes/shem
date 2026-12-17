---
id: 80
title: "An agent skill and llms.txt for Shem"
state: closed
kind: docs
area: [docs, website]
assignee: agent (ticket 80)
created: 2026-12-16
updated: 2026-12-17
decisions: [495, 496]
resolution: fixed
closed_by: a184a2a4
---

## Problem

Coding agents learn tools from packaged skills and `llms.txt`: Golem ships
`npx skills add golemcloud/skills`, Wrangler `--install-skills`
(research/shem-cli-landscape.md, Patterns 10). Shem has no skill. The
website already serves `llms.txt`, `llms-full.txt` and each page as Markdown
(code/shem-website/src/pages/), but nothing in them leads an agent to the
command line.

## Expected

The website's `llms.txt` leads agents to the command line guide, the skill
and the output schema, and a skill teaches an agent to explore and test a
Shem application with `shem` (list, describe, call, inspect, doctor, mcp).

## Plan

- Add the agents block to the existing `llms.txt` and a build check that it
  lists every page; write the skill once the P1 commands exist, and add each
  later command's line to it in the command's commit.

## Done when

- The website's build produces `llms.txt` with the agents block; the skill is
  published and linked from guides/cli.md.

## Spec

Two things for coding agents: the website's `llms.txt` family, which
exists, made to lead an agent to the command line; and a skill that
teaches an agent to explore, call, test and debug a Shem application
with `shem`.

`llms.txt` (exists: `src/pages/llms.txt.ts`, `llms-full.txt.ts` and
`[...slug].md.ts` in code/shem-website, built from the docs collection in
sidebar order, every page also served as Markdown at its path plus
`.md`). What changes:

- `llms.txt` gains a short "For coding agents" block before the
  sections: the command line guide's Markdown URL, the skill's URL, and
  the output schema's URL (ticket 79), each one line.
- The build checks that `llms.txt` lists every docs page and that
  `llms-full.txt` holds each page's Markdown, so a page added later
  cannot be missed.

The skill:

- One folder, `shem`, holding `SKILL.md` in the Agent Skills format (a
  folder with `SKILL.md`, YAML front matter `name` and `description`;
  the format is not covered by the landscape note, so **to verify**
  against its specification before writing). It lives in the shem
  package (so its text matches the installed `shem`) and, through
  scripts/push-shem.sh, in jdegoes/shem; the website serves it too.
- `description` says when to use it: a project has a Shem application
  (a `Cli.app` module, `"shem"` in package.json) or the user asks to
  call, test or debug Shem actors and functions.
- The body teaches a loop, using only commands that exist when it is
  written, each added in the same commit as its command:
  1. Find and check the application: `shem doctor` (ticket 63), else
     `shem list` and its errors.
  2. Learn the surface: `shem list --json`, `shem describe <target>`
     (ticket 60) for one target's schemas and an example argument.
  3. Run it somewhere that keeps state: `shem serve` (ticket 56) and
     `--url`, since a memory application forgets what `create`,
     `submit` and `trigger` leave.
  4. Call: `call`, `create`, `submit | attach @-`, `trigger`, with the
     key forms (JSON, `null`, `arg:`/`create:`) and argument forms
     (JSON, `@file`, `@-`, `=`/`:=` pairs).
  5. Read results: stdout only answers, stderr ends and `shem:` lines,
     exit codes 0 to 4 and what each means for the next step;
     `--json` and `shem output-schema` (ticket 79).
  6. Look inside: `inspect` (ticket 66), `actors`, `calls`, `events`
     (tickets 65, 67, 68) as they land.
  7. Check across providers: `--provider` and `shem check` (tickets 57,
     74); and `shem mcp` (ticket 62) for agents that prefer tools.
  8. Never: deploy, roll back or pass `--yes` unless the user asked;
     never put a token on the command line when the module's `headers`
     or a target (ticket 78) can carry it.
- Length: short enough to read whole (**inference:** under 300 lines),
  pointing at the docs' Markdown pages for detail rather than copying
  them.

How an agent gets it:

- `npx skills add jdegoes/shem`, if that tool finds a skill in a
  subfolder of a repository (**to verify**; Golem's is `npx skills add
  golemcloud/skills`, research/shem-cli-landscape.md, Golem).
- `shem skill`, a small command: prints `SKILL.md` on stdout (the copy
  in the installed package, so it matches that version), or with
  `--path` the folder's path, so `cp -r "$(shem skill --path)"
  .claude/skills/` installs it. It reads no module and calls nothing;
  it exits 0. Approved by John (decision 496).
- The website serves the folder's files at a fixed URL, listed in
  `llms.txt`.

Exit codes and providers: `shem skill` exits 0 (2 for an unknown flag);
the skill and `llms.txt` are text, the same for every provider, and the
skill tells an agent each provider's documented limits by linking the
provider pages.

Open questions:

- Where the skill's folder lives in code/ (**inference:**
  `code/shem/skills/shem/`, shipped in the package's files).
- Whether one skill or two (using an application versus writing one with
  Shem's library); this ticket is the first only.

## Use cases

- A coding agent opening a project that uses Shem loads the skill and,
  without reading the source, runs `shem doctor`, `shem list --json` and
  a first valid `shem call`.
- An agent asked "why does this actor return the wrong total" follows
  the skill's loop: serve, call, `inspect` the actor's state, and
  report.
- An agent with web access but no package fetches `llms.txt`, follows
  its "For coding agents" block to the command line guide, and learns
  the exit codes before it scripts anything.
- A developer installs the skill with one command and their agent stops
  guessing key syntax (`'"alice"'`, not `alice`).

## Help sketch

```text
DESCRIPTION
  print Shem's skill for coding agents (SKILL.md), or the path of its
  folder, to install it where your agent reads skills

USAGE
  shem skill [flags]

FLAGS
  --path    print the skill folder's path instead of SKILL.md

EXAMPLES
  # read it
  shem skill | head -4
  ---
  name: shem
  description: Explore, call, test and debug a Shem application's
    actors and functions with the shem command line.

  # install it for Claude Code in this project
  cp -r "$(shem skill --path)" .claude/skills/
```

## Acceptance criteria

1. The website's build produces `llms.txt` with the "For coding agents"
   block, whose three URLs resolve in the link check (`npm test` in
   code/shem-website).
2. The build fails when a docs page is missing from `llms.txt` or from
   `llms-full.txt`.
3. The skill's `SKILL.md` validates against the Agent Skills format
   (front matter `name` and `description`), and every `shem` command
   line in it runs against test/cli-app.ts in a test (each example's
   exit code as the skill states it).
4. A test fails when `shem --help` lists a command the skill does not
   mention, so a new command cannot ship without its skill line.
5. If `shem skill` is accepted: it prints the packaged `SKILL.md` byte
   for byte, `--path` prints an existing folder holding it, both exit 0
   with no module found, and an unknown flag exits 2.
6. guides/cli.md links the skill and says how to install it; the Shem
   guide's command line section and code/README.md mention it.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
- 2026-12-16: spec, use cases, help sketch and acceptance criteria added
  (research by an agent).
  Corrected Problem, Expected and Plan: `llms.txt` already exists.
- 2026-12-16: John approved `shem skill` (decision 496).
- 2026-12-17: the format verified against its specification before
  writing: <https://agentskills.io/specification> (front matter `name`,
  1 to 64 lowercase letters, digits and single hyphens, the folder's
  name; `description`, 1 to 1024 characters, what it does and when to use
  it; optional `license`, `compatibility`, `metadata`, `allowed-tools`;
  the body loaded on activation, under 500 lines; other files one level
  down) and Claude Code's <https://code.claude.com/docs/en/skills.md>
  (skills read from `~/.claude/skills/<name>/SKILL.md` and a project's
  `.claude/skills/<name>/SKILL.md`; its extra fields, such as
  `when_to_use`, are refused outside Claude Code, so the skill uses only
  the specification's: `name`, `description`, `license`). The `skills`
  tool's discovery: <https://github.com/vercel-labs/skills> and its
  docs/creating-skills.md.
- 2026-12-17: built. The skill is code/shem/skills/shem/SKILL.md (open
  question: there, shipped in the package's `files`; one skill, for
  using an application, not writing one), under 170 lines: find and
  check (`doctor`), learn the surface (`list`, `describe`, `schema`),
  call (key and argument forms), run where state is kept (`serve` and
  `--url`, `dev`, `restart`, `targets`), read the result (stdout,
  stderr, exit codes 0 to 4 and 130 with the next step for each,
  `--json`, `output-schema`), test (`try`, `check`, `--provider`, the
  provider pages), MCP (`mcp`), and never deploying, rolling back,
  passing `--yes` or putting a token on the command line unless asked.
  `shem skill` (cli/skill.ts) prints it, `--path` its folder; its
  `output-schema` entry is text (`stdoutJson: never`, with or without
  `--json`). The website serves the package's copy at
  /shem/skills/shem/SKILL.md (src/pages/skills/shem/SKILL.md.ts, a raw
  import; Pages' workflow now also runs on `shem/skills/**`); `llms.txt`
  has a "For coding agents" block (the command line guide's Markdown,
  the skill, the output schema); guides/cli.md has a section on the
  skill and how to install it; the Shem guide and code/README.md
  mention it.
- 2026-12-17: tests. test/cli-skill.ts: SKILL1 the format (criterion
  3's first half); SKILL2 every command in the tree mentioned as `shem
  <command>` (criterion 4); SKILL3 every command line of the skill's sh
  blocks run in a shell against test/cli-app.ts, with the exit code each
  states (`# exit N`, else 0); SKILL4 `shem skill` byte for byte,
  `--path`, no module, an unknown flag (criterion 5); SKILL5 the install
  line, into a temporary project, and the folder's structure. The
  website: scripts/check-llms.mjs, run after every build (`postbuild`),
  fails when a docs page is missing from `llms.txt`, has no `.md`, or
  its Markdown is missing from `llms-full.txt`, or the block for coding
  agents lacks a URL (criterion 2); scripts/check-links.mjs resolves
  every URL `llms.txt` lists to a built file (criterion 1). Both checks
  were seen to fail on a page removed from, and a URL broken in, a copy
  of the built `llms.txt`.
- 2026-12-17: adjustments. Criterion 3: a "command line" is a line of the
  skill's sh blocks; commands named in its prose (`dev`, `restart`,
  `init`, `targets`, `completion`, `deploy cloudflare`, `submit` and
  `attach` in process) are not run there, since they need a build, a
  store, a folder or a platform; `check`'s lines run against
  test/cli-app-without-provider.ts, since `check` needs a module without
  its provider; `shem serve --port 8787 &` runs in the background on a
  free port, and the later lines' `http://127.0.0.1:8787` become its
  URL. Writing the test showed that `submit | attach` fails on a memory
  application in one shell line (exit 1, interrupted): the skill sends
  them only against `shem serve`. Criterion 4 walks the command tree
  (root.ts's `commands` and their subcommands, so `deploy cloudflare`,
  and later `deploy golem`, count), and checks `shem --help` lists each,
  rather than parsing help text. Exit 5 is not in the skill: no command
  writes it yet; its first inspection command adds it.
- 2026-12-17: `npx skills add jdegoes/shem`: the `skills` tool (1.11.0)
  run on a local copy of jdegoes/shem's layout (`shem/skills/shem/`)
  lists the skill, so the docs give it; after the sync,
  `npx skills add jdegoes/shem --list` lists it from GitHub too. The
  held commands (65 to 71, 76,
  77) each have a Log line saying they must add their skill line, which
  SKILL2 enforces.
