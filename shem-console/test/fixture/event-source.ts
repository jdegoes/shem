// The browser's EventSource for a test in Node (ticket 221), which has none: what src/web/sse.ts reads the backend's
// server-sent streams with. It reads the stream with fetch, sending the session's cookie; dispatches `message` and
// named events (`gap`, `shem-error`); and, as a browser does, reconnects after a drop with the last id it saw as
// `Last-Event-ID`, so a test sees the backend's resume. `drop()` cuts every open stream, as a lost connection would.
// Not a full EventSource: only what sse.ts uses (onopen, onmessage, onerror, addEventListener, readyState, close).

type Listener = (e: { readonly data: string; readonly lastEventId: string }) => void

const open = new Set<NodeEventSource>()

export class NodeEventSource {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  static cookie = ""
  static retryMs = 100
  /** Each connection made, with the `Last-Event-ID` it sent (`null` on the first). */
  static readonly connections: Array<{ readonly url: string; readonly lastEventId: string | null }> = []

  readyState = NodeEventSource.CONNECTING
  onopen: (() => void) | null = null
  onmessage: Listener | null = null
  onerror: (() => void) | null = null
  private readonly listeners = new Map<string, Array<Listener>>()
  private lastId: string | null = null
  private controller: AbortController | null = null

  readonly url: string
  constructor(url: string) {
    this.url = url
    open.add(this)
    void this.connect()
  }

  addEventListener(name: string, f: Listener) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), f]) }

  close() {
    this.readyState = NodeEventSource.CLOSED
    open.delete(this)
    this.controller?.abort()
  }

  /** Cuts the stream as a lost connection would: the source reconnects with its last id. */
  drop() { this.controller?.abort() }

  private dispatch(name: string, data: string) {
    const e = { data, lastEventId: this.lastId ?? "" }
    if (name === "message") this.onmessage?.(e)
    for (const f of this.listeners.get(name) ?? []) f(e)
  }

  private async connect() {
    if (this.readyState === NodeEventSource.CLOSED) return
    const controller = new AbortController()
    this.controller = controller
    NodeEventSource.connections.push({ url: this.url, lastEventId: this.lastId })
    try {
      const r = await fetch(this.url, {
        signal: controller.signal,
        headers: { accept: "text/event-stream", cookie: NodeEventSource.cookie, ...(this.lastId === null ? {} : { "last-event-id": this.lastId }) }
      })
      if (r.status !== 200 || r.body === null) { this.close(); this.onerror?.(); return }
      this.readyState = NodeEventSource.OPEN
      this.onopen?.()
      const reader = r.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
          const block = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          let name = "message", data: Array<string> = [], id: string | null = null
          for (const line of block.split("\n")) {
            if (line.startsWith("event: ")) name = line.slice(7)
            else if (line.startsWith("data: ")) data.push(line.slice(6))
            else if (line.startsWith("id: ")) id = line.slice(4)
          }
          if (id !== null) this.lastId = id
          if (data.length > 0) this.dispatch(name, data.join("\n"))
        }
      }
    } catch { /* aborted, or the connection went: reconnect below unless closed */ }
    if (this.readyState === NodeEventSource.CLOSED) return
    this.readyState = NodeEventSource.CONNECTING
    this.onerror?.()
    setTimeout(() => void this.connect(), NodeEventSource.retryMs)
  }
}

/** Cuts every open stream (`drop`). */
export const dropAll = () => { for (const s of open) s.drop() }

/** Installs it as the global EventSource, with the session's cookie; returns the undo. */
export const installEventSource = (cookie: string) => {
  const before = (globalThis as { EventSource?: unknown }).EventSource
  NodeEventSource.cookie = cookie
  ;(globalThis as { EventSource?: unknown }).EventSource = NodeEventSource
  return () => {
    for (const s of [...open]) s.close()
    ;(globalThis as { EventSource?: unknown }).EventSource = before
  }
}
