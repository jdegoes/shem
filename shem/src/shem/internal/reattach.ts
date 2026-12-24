/**
 * An attach over HTTP made of as many requests as it takes (decision 517). One attach request waits at most
 * `ATTACH_BOUND` for its invocation's end; past it the router lets go, its invocation running on, and answers "still
 * running": 202 `{"running": {"elements": n, "received": m}}` for a call that neither streams nor receives, or that
 * object as the last line of its NDJSON stream. `n` is the elements that request wrote, `m` the elements of its
 * caller's it passed to the invocation (a method that receives). The caller attaches again: every element again from
 * the first, so it skips those it has heard, and it sends again what was not passed on. `Http.provider`, the CLI and
 * the MCP server attach this way, so a caller hears every element and the end, and never a raw provider timeout.
 */

/** What a router says when its attach leaves at its bound. */
export interface Running { readonly elements: number; readonly received: number }

/** The "still running" an answer or a stream's last line carries, if it is one. */
export const runningOf = (o: unknown): Running | undefined => {
  if (o === null || typeof o !== "object" || !("running" in o)) return undefined
  const r = (o as { running: unknown }).running
  if (r === null || typeof r !== "object") return undefined
  const { elements, received } = r as { elements?: unknown; received?: unknown }
  return { elements: typeof elements === "number" ? elements : 0, received: typeof received === "number" ? received : 0 }
}

const isStream = (r: Response) => r.status === 200 && (r.headers.get("content-type") ?? "").startsWith("application/x-ndjson") && r.body !== null

/**
 * One attach, attaching again for as long as each request answers "still running": `send(running)` makes the next
 * request (`running`: what the last one said; none for the first). For a call that neither streams nor receives, the
 * last request's answer. For one that streams, one NDJSON body: each element once, in order (those an attach again
 * gives that were heard already skipped), then the end line; an attach again that answers no stream (its record gone:
 * 404 tagged `ReceiptNotFound`) ends it with that answer's body as its end line, as a router writes one mid-stream.
 */
export const reattaching = async (send: (running: Running | undefined) => Promise<Response>): Promise<Response> => {
  let r = await send(undefined)
  for (;;) {
    if (r.status !== 202) break
    const text = await r.text()
    let o: unknown
    try { o = JSON.parse(text) } catch { o = undefined }
    const running = runningOf(o)
    if (running === undefined) return new Response(text, { status: r.status, statusText: r.statusText, headers: r.headers })
    r = await send(running)
  }
  if (!isStream(r)) return r
  const enc = new TextEncoder()
  let reader = r.body!.pipeThrough(new TextDecoderStream()).getReader()
  let rest = "", heard = 0, skip = 0
  const lines: Array<string> = []
  const body = new ReadableStream<Uint8Array>({
    pull: async (c) => {
      for (;;) {
        const l = lines.shift()
        if (l === undefined) {
          const { done, value } = await reader.read()
          if (done) {
            if (rest.trim() !== "") { lines.push(rest); rest = ""; continue }
            c.close()
            return
          }
          const ls = (rest + value).split("\n")
          rest = ls.pop() ?? ""
          lines.push(...ls.filter((x) => x.trim() !== ""))
          continue
        }
        let o: unknown
        try { o = JSON.parse(l) } catch { o = undefined }
        if (o !== null && typeof o === "object" && "element" in o) {
          if (skip > 0) { skip--; continue }
          heard++
          c.enqueue(enc.encode(l + "\n"))
          return
        }
        const running = runningOf(o)
        if (running === undefined) { c.enqueue(enc.encode(l + "\n")); return }
        // (still running: attached again, its elements heard so far skipped)
        await reader.cancel().catch(() => undefined)
        lines.length = 0
        rest = ""
        const next = await send(running)
        if (!isStream(next)) {
          const text = (await next.text()).trim()
          c.enqueue(enc.encode((text === "" ? JSON.stringify({ defect: `the attach again answered ${next.status}` }) : text) + "\n"))
          c.close()
          return
        }
        reader = next.body!.pipeThrough(new TextDecoderStream()).getReader()
        skip = heard
      }
    },
    cancel: (reason) => reader.cancel(reason)
  }, { highWaterMark: 1 })
  return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } })
}
