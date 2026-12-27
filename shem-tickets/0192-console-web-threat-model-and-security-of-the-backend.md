---
id: 192
title: "Console web: threat model and security of the backend, the browser and the agent"
state: open
kind: feature
area: [console, console-web, claude-agent]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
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

## Plan

- Part of #187 (the umbrella).
- Depends on: #191 (`shem console --web`, the local server the browser talks
  to).
- Map items: C1, C33, C34, C35 (`research/console-functionality.md`).
- Guide sections: "8 Agent (C33, C34)"; "10 Settings"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Tests for each defence (rebinding, cross-origin, CSP violations, redaction
  reaching the proxy, file modes); a review of the threat model by John.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
