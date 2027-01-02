---
id: 576
title: "Cloudflare tests: a long poll goes as a GET, which send resends after workerd's idle close"
state: closed
kind: test
area: [provider-cloudflare, tests]
assignee: agent-a823
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-a823
---

## Problem

Ticket 540's fix has `test/send.mjs` resend only an idempotent request
whose kept-open connection workerd closed unread. A wait's long poll
(`/__poll`, `test/long-poll.mjs`) went as an unkeyed POST, so the same
5 s idle close after a stall of workerd's thread could cut it, and it
was not resent (the coordinator, 2027-01-01).

## Fix

- A poll is a read: the Worker makes the request it names again and
  again until the answer changes. It now goes as `GET
  /__poll?look=<JSON>`, with what it asks in its query
  (`test/long-poll.mjs`, `test/long-poll-worker.mjs`).
- `test/send-check.mjs` SC-5, in SC-1's shape: a wait's second look,
  a long poll, written on its kept-open connection while workerd is
  stopped past its idle close, is sent again once and answered. With
  the poll as a POST it failed, "fetch failed (POST /__poll, 5003 ms
  in: SocketError UND_ERR_SOCKET other side closed)".
- The long poll's users passed through the runner: `held-answer`,
  `leases`, `room-waits`, `stream-bounds` and its mutants, and
  `send-check`.

## Log

- 2027-01-01: filed, fixed and closed (agent a823), from ticket 540.
