---
id: 192
title: "Console web: threat model and security of the backend, the browser and the agent"
state: open
kind: feature
area: [console, console-web, claude-agent]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

The console writes to production and sends data to a model; nothing yet says
what it defends against. The mock builds HTML from strings and escapes by hand.

## Expected

- A written threat model: a local attacker, a malicious web page, a hostile
  actor state or transcript, a prompt injection, a leaked link or clipboard.
- The backend checks Host (against DNS rebinding) and Origin and a per-launch
  secret, binds loopback, and sets a strict CSP for the app.
- Tokens and the model key in the OS keychain where there is one; saved
  investigations and `~/.config/shem/console.json` written owner-only.
- Redaction (C34) in the backend before anything leaves for the model; Copy as
  command never prints a token.
- Writes on production gated as G-UI's Confirmation table says, with the agent's
  proposals always asking.
- The job service (`shem console serve`), which runs writes unattended and posts
  webhooks, holds its tokens and webhook secrets in the keychain and serves only
  loopback.
- Covers the web host (`effect/ui/html` behind `shem console --web`), its
  backend and the job service; the terminal's own threats are in #336 and #337.

## Plan

- After #191; before any write ticket (#208 on). Step 2 of the map's "Order to
  build".
- Part of #187 (the umbrella). Terminal counterpart: #336.
- Depends on: #191 (`shem console --web`, the local server the browser talks
  to).
- Gains with: #266 (the job service), whose secrets and binding this ticket's
  `describe("job service")` block checks when it lands.
- Map items: C1, C33, C34, C35 (`research/console-functionality.md`).
- Guide sections: "8 Agent (C33, C34)"; "10 Settings"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/redaction.test.ts` (`Story.check`: a short budget under
  `npm test`, the full one under `npm run properties`): no redacted path
  survives into a model request, and Copy as command never prints a token;
  `test/unit/confirmation.test.ts`: G-UI's Confirmation table per action and
  connection, the agent's proposals always asking;
  `test/unit/prompt-injection.test.ts`: hostile text in state, errors and
  transcripts reaches the model only inside its quoted-data envelope, and no
  tool call is taken from it.
- **Integration:** `test/integration/web-security.test.ts`, against #331's
  gated variant (decision 916):
  - a request with a wrong `Host` (DNS rebinding), a foreign `Origin` or no
    session secret is refused, and the server binds loopback only;
  - every HTML response carries the exact CSP the threat model sets, with
    `frame-ancestors 'none'`, and `X-Frame-Options: DENY`;
  - through a fake keychain Layer (`test/fixture/fake-keychain.ts`), the
    connection's token and the model key are stored in the keychain, and
    neither appears in `console.json`, a saved investigation, a log line or any
    response; saved files are owner-only (mode 600);
  - a `describe("job service")` block, landing with #266, does the same for the
    job service's tokens and webhook secrets, and checks it serves loopback
    only;
  - redaction reaches the model proxy, and a prompt injection in an actor's
    state, sent to a recording model stub, arrives quoted as data, and the
    write it asks for is not made;
  - no deep link, copied link or printed command carries the session secret or
    a token.
- **System:** `test/system/web/security.walk.ts`: Playwright loads the app and
  a hostile page on another local port; the hostile page's requests are
  refused and it cannot frame the app; the app runs with no CSP violation; a
  link copied from each screen carries no secret; an actor whose state holds a
  prompt injection gets an answer whose proposal opens only in the operation's
  dialog.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: John's review of the threat model is a follow-up outside Done
  when, which lists automated tests only (decision 916).
