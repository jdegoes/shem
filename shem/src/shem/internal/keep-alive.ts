/**
 * A Node HTTP server's idle keep-alive connections closed only once they are idle (ticket 117).
 *
 * Node closes a keep-alive connection that has carried no request for `keepAliveTimeout` (and its buffer) from a
 * timer. After the event loop has stalled past that timeout, the timer runs in the loop's timers phase, before the
 * poll phase reads what has arrived meanwhile, so a request a client sent on that connection during or right after
 * the stall is in the socket, unread, when Node destroys it: the client hears `ECONNRESET`, a reset where it should
 * have had an answer. Its caller cannot tell a call that was refused from one that was lost. Measured in Cluster's
 * `ticket70` under the suite's load: an attach sent on a pooled connection 16 s after its previous response, the
 * server's keep-alive timer destroying that connection 5 ms later (`socketOnTimeout`), the attach unread.
 *
 * Guarded, the server hears each such timeout itself (Node then leaves the connection to it) and closes the
 * connection a turn later, once the poll phase has read what was there, and only if it read nothing: a connection
 * a request came in on goes on, its keep-alive timer started again after that request's answer. An idle connection
 * still closes at its timeout, one turn late. A request that reaches the server after it closed the connection is
 * the race keep-alive has between any client and server; a client's own idle timeout shorter than the server's
 * (Node's fetch: 4 s against 5 s) keeps it from reusing such a connection while it runs.
 */
interface Timing { readonly bytesRead: number; destroy(): void }
interface Server { on(event: "timeout", listener: (socket: Timing) => void): unknown }

/** Guard `server` (a `node:http` Server): its keep-alive connections closed only once idle, a turn after their timeout. */
export const guardKeepAlive = <S extends Server>(server: S): S => {
  server.on("timeout", (socket) => {
    const read = socket.bytesRead
    setImmediate(() => { if (socket.bytesRead === read) socket.destroy() })
  })
  return server
}
