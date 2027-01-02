// A check's stream of requests, paced and bounded (ticket 610): `send(i)` every `every` ms while `going()`, with at most
// `cap` of its requests unanswered. A send that comes due while `cap` are out waits until one of them ends.
//
// Each request through Shem's router on Golem creates its own agent, and Golem keeps that agent while the request is
// held. deploy-check's streams once sent on a clock alone. In ticket 544's deploy part, at a load near 250, requests
// were held for a median of 23 s instead of 0.2 s, and about 1,400 routers were live at once by 06:26. The server's RSS
// went with them, 61 to 96 MiB a router, about what ticket 571 measured for an agent instance (77.6 MiB). It grew from
// 6.5 to 138 GiB in six minutes, past Golem's 128 GiB for agents, and the deploy's own loads were never answered. The
// count was the check's own: one agent for each request it sent, 11 a second by design, with no retries (Golem's log,
// ticket 610).
//
// `onCap(n)`: told each time a send waits at the cap, with the number of requests out. `stop`, if given, a promise
// that ends a wait at the cap once it settles (the stream is over, `going()` false by then).
export const paced = async ({ every, cap, going, send, onCap, stop }) => {
  const out = new Set()
  let i = 0
  while (going()) {
    if (out.size >= cap) {
      onCap?.(out.size)
      await Promise.race(stop === undefined ? out : [...out, stop])
      continue
    }
    const p = Promise.resolve(send(i++)).then(() => { out.delete(p) }, () => { out.delete(p) })
    out.add(p)
    await new Promise((r) => setTimeout(r, every))
  }
}
