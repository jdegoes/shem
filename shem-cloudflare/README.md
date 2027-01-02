# Shem on Cloudflare

The Cloudflare provider for Shem: actors as Durable Objects, tested on
Miniflare (workerd, locally).

## How Shem maps onto Cloudflare

| Shem | Cloudflare |
| --- | --- |
| an actor (definition `D`, key `k`) | Durable Object `ShemActor` named `D/k` |
| one input to an actor | a `/deliver` fetch, one at a time per object |
| the actor's state and routes | the object's storage (`host#<n>`), every wire |
| a request to another actor | a fetch to its object, sent outside the lock |
| a timer (`Timer.Sleep`) | the object's alarm (a stored list of due wires) |
| a function call | run in the caller's function object, answering it |
| a call from outside | the Worker's routes, waiting in the object |
| a function call from outside | `/fn/<name>`, in its own function object |
| one with a key its caller gave | one function object per function |
| a function's table of calls | its shard's function object (`fntable:`) |
| a streaming method, from outside | NDJSON: each element, then the exit |
| a receipt's record | the actor's object, with its snapshot |
| a receipt's retention | an expiry mark (`rexp:`), read by the alarm |
| `triggerAt` in a function | the function object's storage and alarm |
| sends not yet gone | stored with the snapshot; an alarm sends them |
| recovery | a function object re-runs the calls it lost |
| function implementations | built once per function object |
| the `functions` Layer | built as the Worker starts, to check it |

Sends happen after the actor's one-wire-at-a-time lock is released, so two
actors calling each other do not deadlock. What a wire sends is stored
with its snapshot, in one write: its timers, and its sends to other
objects, numbered, so an object evicted before they went sends them again
and the receiver applies each once. While sends are stored, the object's
alarm is due within a second (`OUTBOX_WATCH`), so an evicted object sends
them from it, not only when a wire next wakes it (ticket 8). A restart
with a call in the outbox, or with its run under way, is recovered the
same way, the object left to its alarm (`test/restart-outbox.mjs`, whose
watch `test/restart-outbox-mutants.mjs` checks; ticket 516). So is a
restart that comes after the watch alarm has run with the send still
under way: that alarm ends with the call in the outbox and none held, and
sets the watch again (RO-3, whose mutant removes that re-arm; ticket
519). A receiver
drops a sender's wire numbered at or below the last it applied from that
sender, except an element toward its caller, which carries its index in
its stream: the actor's host hears each index once, in order, and holds
the stream's end until it has heard every element the end counts
(decision 462), so an element sent before the end but arriving after it
is heard before the end. The same holds for a caller over a request:
the object writes its lines in their elements' index order (each line's
`n` is that index), an element ahead of a gap waiting for it and the end
until every element it counts is written, and a receipt's record keeps
elements in index order and its end only once complete, so `/attach`
replays only that. An element toward a caller without its index is a
defect, logged and not delivered. Nothing is
heard after the end: an element sent to a request the actor no longer
holds is dropped (decision 307). Function calls run in the caller's
function object, a
Durable Object of their own (`shem.fn/<SHA-256 of the actor's name>`, in the same
namespace), so a long call outlives its caller's object (ticket 9). The
actor's call, the elements it sends the call, and its interruption go
there through its outbox, in order; the function object stores each call
and its elements until the call's end is delivered to the caller (by
`/deliver`, tried again while refused), keeps a watchdog alarm while it
holds any, and re-runs from the start, fed the stored elements, a call an
eviction lost. A call its caller interrupts is held until its run has
ended, an uninterruptible part included, and only then forgotten (ticket
147, `test/ticket147.mjs`). Until it has ended it is logged at each
mid-call bound, by name (ticket 425). A restored actor asks again for
the calls it waits on: the function object ignores one it still runs.
The asks go with the first
turn the restored actor stores, so a turn undone (one waiting for room
for a caller's elements, below) asks again as it is applied (audit 6,
finding 13: the turn undone dropped them, and a call whose function
object had lost its run waited on that object's 10 s watchdog;
`test/room-waits.mjs`'s RW-CF4). A function object numbers each run of a
call (`frun:<handle>`, written as the run begins, deleted with the call)
and its answers to an actor carry that number, so the actor hears one
run of a call it waits on, as on every provider: an answer of an earlier
run is dropped, and a later run's after it had an element ends its
request interrupted and stops the later run (audit 6, finding 16: an
actor heard the first run's elements, then the second's from its start;
`test/held-answer.mjs`'s HA-CF2). An answer the actor holds open while it
has no room, the request dropped (an eviction), is sent again and the
call runs once (HA-CF1). The
snapshot, and any large wire, is stored in chunks of at most 60,000
characters (under a value's 128 KiB limit), all in that one write; a
write the storage still refuses leaves the actor as stored, and the
turn runs again until a run of it is stored, its caller hearing that
run, as on every provider (decision 481; before, a refused invocation's
caller heard interruption). A turn's writes are one write: its puts
and its deletes go in one transaction when it has both, so the storage
refuses all of them or none (made as two, a refused delete left the
puts stored and the turn, run again, was applied twice:
`test/properties-refusals.mjs`; `test/refused-turn.mjs` RD-CF checks
it deterministically). A wire from another object is refused to
its sender, which sends it again; an invocation from a caller over a
request (`/call`) is tried again by the object while the caller waits,
the pause from 200 ms doubling up to the refused-turn bound,
`ShemProvider.RefusedTurnWait` as the `functions` Layer gives it, else
the lease every provider defaults to (`DEFAULT_LEASE`, 15 s); a caller
that goes away stops it, nothing of it applied. A storage that keeps
refusing holds a caller at most that bound: past it, from the turn's
first refusal, the caller hears `Unavailable` (`StoreRefused`,
`ran: true`), once, a caller over a request from the object's own try,
an actor at its sender's next try, and the invocation is still tried
until a run of it is stored. The wait is measured from the first
refusal the object sees; an eviction starts it again. Meanwhile every
other wire to the actor is refused to its sender (`HeldBehind`), which
sends it again, so the refused invocation goes first, as on memory,
SQLite and Effect Cluster; an eviction lets them go on in any order
(`test/refused-turn.mjs`, RO-CF) (`test/refused-turn.mjs`: the relay's own
turn or its callee's refused once, at once or late, as Effect Cluster's
CP checks on memory, SQLite and Cluster; and refused until the caller
hears, then the storage recovering, applied once, as its CU checks). A trigger
from outside
(`Prefer: respond-async`, `.trigger`) is kept in the actor's object
(`ktrig:`) before its turn is tried, as memory and SQLite keep a
triggered request before queueing it, and is answered 202 once kept; a
turn of it the storage refuses is tried again from the alarm every
200 ms, as theirs is, and the snapshot that applies it deletes it, so it
is applied once, after an eviction too (`test/trigger-refused.mjs`).
An alarm run a refused write cuts short (a due timer it could not move
to the outbox, say) comes back within 50 ms, backing off to 5 s while
the storage still refuses, never later for an end it keeps to collect
(`test/alarm-refused.mjs`).

## Use

```ts
// src/worker.ts
import { host } from "./shem-cloudflare.js"
import { counter, desk, price } from "./app.js"

const { ShemActor, worker } = host({
  actors: [counter, desk], functions: price })
export { ShemActor }
export default worker
```

Bind the Durable Object namespace as `SHEM` with class `ShemActor`.

`host`'s types check the program is whole: `functions` must implement
every function the actors call (and need nothing more), and every actor
type they create or call must be among `actors`, since every actor type
lives in this Worker's one namespace (`src/host-types.ts`,
`src/host2-types.ts` and `src/host3-types.ts` hold the checks). A
handler's trigger (`trigger.<call>(…)`) names a declared call, so it is
checked as a request is. A call triggered through the foundation
(`Core`'s `request(id).m(…).trigger()`, with no call to await it) leaves
no trace in the actor's types, and neither does a harness's workspace
(constructor data, an id or null), so host the actor types such calls
reach yourself: `Workspace.files` beside a harness whose instances have a
workspace.

`host` also builds the `functions` Layer once as the Worker starts (in
the module's global scope, where Cloudflare runs a Worker's startup), as
memory builds it when its program starts (ticket 22): a Layer that fails,
or a `ShemProvider.remote` naming a function or actor type nothing here
implements, throws there with the error memory reports, so the Worker
does not start and `wrangler deploy` refuses it. The build collects the
functions the Layer implements, which the Worker serves at `/fn/<name>`.
A Layer that cannot be built there (it waits on something asynchronous,
uses the provider beyond registering and naming, or calls an API a
Worker's global scope refuses, which workerd marks by throwing an `Error`
whose message starts "Disallowed operation called within global scope")
is built on the first `/fn/` request instead, and each `/fn/` request is
answered 500 with its error until it builds. Only `/fn/` routes wait for
it: actor routes and `/call` need no function (an actor's function calls
run in function objects, which build the Layer themselves), so they are
served at once, even while a Layer never finishes building. A `/fn/`
request waits for it at most 30 seconds (`FUNCTIONS_WAIT`), then is
answered 503, an `Unavailable` `NotStarted` (`ran: false`, kind
`function`) through core's mapping, as every 503 is, so no caller waits
for ever (`Http.provider`'s trigger waits for its 202, and dies with
that `Unavailable`); no `Retry-After`, which core gives only
`Exhausted`; the build goes on (`test/ticket22-startup.mjs`). It runs
in the request that began it, which is held until it ends; one whose
request is let go first (its caller gone, or `FUNCTIONS_WAIT` passed)
is forgotten, and the next `/fn/` request builds again, since workerd
may cancel what a completed request left running (T22-CF7 to CF9).

`POST /call` takes `{ actor, key, method, argument }`: the key is the
actor id's key (`arg:<argument as JSON>`, respelled canonically), the
argument the method's argument as JSON. It answers like Shem's
`Http.handler`: 400 for a body or argument that does not decode or a key
that does not match the constructor, 404 for an unknown actor, method or
created actor (and refuses a method that receives: one JSON request
cannot carry its elements). As on a method's route, `Prefer:
respond-async` triggers the call (202 once its actor's object keeps it,
with `Preference-Applied: respond-async`), and a `Trigger-At` keeps it
for that time (a timer in the actor's object; the 202 echoes the time
and carries the timer's reference, its id in `Shem-Timer`, ticket 71;
400 for a method that streams). On every `POST`, before anything else
(so before a `/fn/` request waits for the functions Layer, and before
`/call`'s body is read), a `Trigger-At` that is not an RFC 3339
date-time (`Http.parseRfc3339`) is 400, as `Http.handler` answers it;
a valid one is read only on `/call`, a method's route and a function's
(`test/trigger-at-first.mjs`). Every other request goes to Shem's
`Http.handler` itself, run over the actors' objects (ticket 15): calls
(`POST /<actor>/<key>/<method>`), creation (`POST /<actor>`), submission
and re-attachment (`.../<method>/receipts[/<handle>]`), and methods that
receive (NDJSON bodies), so Effect code anywhere uses these actors with
Shem's whole client API through `Http.provider(workerUrl)` (CF9,
`test/ticket15-http.mjs`). The Worker's provider for it creates an actor
with an `init` to a new object, opens a call in the actor's object
(`/call`, under a handle the Worker picks) and sends it the elements its
caller sends (`/feed`) and its interruption (`/interrupt`), and keeps a
submission in the actor's object (`/submit`), its record (elements and
end) written with the snapshot that applies it and with each that
answers it, so a receipt outlives an eviction; `/attach` reads what is
kept, then hears the rest. The record's end stamps its deadline, the
`receiptRetention` given to `host` on (24 hours when left out, as
`ShemProvider.ReceiptRetention` is elsewhere), or the retention its
submission asked (`Invocation.withRetention`, up to `host`'s
`maxReceiptRetention`, 7 days when left out), with an expiry mark keyed
by it, and the object's alarm, listing only the marks due, deletes the
record and its elements then (ticket 32). Records an earlier Shem
version ended are not migrated: they get no deadline. Shem had no
release before this change. (Decided by: John.)
A re-attach with no record (never submitted, another method's, or past
its deadline, deleted yet or not) is answered `{"notFound":true}`,
which the Worker ends with `ReceiptNotFound`, 404 over HTTP
(`test/ticket32-retention.mjs`). A re-attached caller that goes away
interrupts the invocation, and the record keeps that end (written with
the snapshot that applies the interruption), so every later attach ends
interrupted at once (ticket 20, `test/ticket15-http.mjs`'s CF5).
An attach over HTTP past `ATTACH_BOUND` answers "still running" with
its invocation running on (decision 517), and the object applies that
bound itself (decision 662). The Worker sends what is left of the bound
with `/attach`. The object, still waiting when the bound passes,
answers `{"left":true}` and ends the attach there, so the request's
abort that follows finds it left. Leaving is that one answer: an
earlier `/detach` sent before the abort was reordered by the runtime
as a stream's answer ended, and interrupted the invocation
(`test/ticket32-retention.mjs`'s CF13, with the real bound; its mutants
`object-never-leaves`, `leave-interrupts` and `leave-beside-the-end` in
`test/attach-bound-mutants.mjs`, which `npm test` runs).
A call triggered at a time is cancelled before it fires at `POST
/<actor>/<key>/<method>/timers/<id>/cancel` or `POST
/fn/<name>/timers/<id>/cancel` (ticket 71), which Http.handler answers
over the Worker's provider (`cancelTimer`). An object has one alarm, so
its timers are Shem's own list in storage (`timer:` keys; a function's,
`ftrig:`), each kept with its id (`freshTimerId()`), the alarm at the
earliest. An actor's timer is cancelled in its object (`/timerCancel`);
a function's in the function object named by its id
(`shem.fn/<digest of "timer:<id>">`, where the Worker keeps it), which
sends the cancel on (`/fntimerCancel`) to the function object that keeps
one Effect code there triggered (its id, `tptr:<id>`, recorded first).
The timer is deleted in one storage write under the object's lock, the
one its alarm takes due timers out under, so a cancel either drops it
(`{"cancelled":true}`: it never runs, after an eviction or a restart too)
or finds it gone (`{"cancelled":false}`: fired, cancelled before, or
never made). The alarm is left set; woken for nothing due, it is set
again for the earliest left. `/calls` lists each pending timer with its
reference and `/inspect` with its id (`test/ticket71-timers.mjs`).
The routes serve functions too (ticket 23): `POST /fn/<name>` for every
function the `functions` Layer implements (not one implemented from
another definition than the actors call), each call run in a function
object of its own (`shem.fn/<digest of "http:<handle>">`), kept there as
an actor's function call is (one an eviction cuts off runs again, with
its key), its answers streamed back (`/fncall`), what its caller sends
it and its interruption sent there (`/fn`). A caller whose function
object is evicted mid-call reconnects (`/fnattach`, backing off for up to
about three minutes while the object is away): the call kept there runs
again from its start, with its key and what was sent it, and the caller
hears its real end, as a receipt re-attached would. The object names
each run (`{"run": id}`) and numbers its elements (`n`), and gives a
caller that attaches the run's elements it has not yet acknowledged; the
Worker passes on exactly one run's elements, each once, then that run's
end, and where it cannot (the run it had elements from was lost and
another ran: a run again need not yield the same elements; or it missed
an element, held for it no longer) its caller hears interruption, never
two runs spliced or a stream with a hole, and the call is interrupted:
the Worker aborts its request to the object and sends the interruption,
again, backing off from 100 ms to 5 s, however long the object refuses
it, until the object takes it, the Worker's request kept alive
meanwhile (`ctx.waitUntil`); a caller going away sends its interruption
so too. The object takes an interruption by applying it or, where the
storage refuses that write, by keeping it (`cstop:<handle>`, a small
write of its own): a function object stops the run at once and forgets
the call instead of running it again, after an eviction too (as its
alarm, or a caller asking again, would run it); an actor's object
applies it from its alarm, 200 ms on, until a turn applying it is
written (a turn applying it that has no room for a caller's elements is
tried again as room comes, below, not every 200 ms). A going away the
object hears itself (the request-signal flag)
is sent so from its memory. So no run goes on unheard, with or without
the request-signal flag (`test/reconnect-streams.mjs`;
`test/stream-runs.mjs`'s SR-CF3: the later run stops at once, its call
forgotten, and no further run begins; `test/torn-stop.mjs`: without the
flag, stops refused for 4 s are sent until taken, a stop whose
forgetting the storage refuses is kept and survives an eviction, and an
actor's interruption refused, or whose turn the storage refuses, still
stops its stream). Only an interruption the object can neither apply
nor keep, while every write is refused, for as long as the Worker's
request may be kept alive, is lost. The caller of an actor's method whose
object is evicted mid-call is reconnected too (`/reattach`): the actor
restored from its snapshot goes on with the invocation, and the caller
is given what it answered meanwhile, then the rest, so it hears the one
invocation, each element once (`test/evicted-mid-call.mjs`'s EMC-CF4);
it is attached in the same step that reads what is kept for it (what is
answered between is held for it, then given after), so an element
answered meanwhile is never lost (`test/actor-stream-bounds.mjs`'s
ASB-CF6). An attach to a receipt cut off is attached again. The Worker
acknowledges the elements its caller has read (taken from the call's
Channel, not merely passed on to it), every 32 (`ACK_EVERY`) or
1,000,000 characters, and at once when the object asks, so the object
holds what its caller holds unread, as on every provider
(`shem/internal/bounds.ts`, exported from `shem/provider`), and only
those not yet acknowledged: an
actor's are kept in its storage (`cout:<handle>:<n>`),
written with the snapshot that answers each, a function call's in its
run's memory, written with its end. An acknowledgement the object
refuses or that is lost is sent again, backing off from 100 ms to 5 s,
until the call ends, and a caller that reconnects and is given elements
it already had acknowledges them again, so a run waiting for room never
waits on a lost acknowledgement (`test/stream-runs.mjs`'s SR-CF1 and
SR-CF2). A caller cut off cannot acknowledge. What is held for a caller
is at most 10,000 elements (`MAX_REPLAY`, the core's `HELD_ELEMENTS`)
and at most 8,000,000 characters of their JSON (`MAX_REPLAY_CHARS`,
`HELD_CHARS`), exactly, except that
when nothing is held for a caller, what comes next is held whole: a
function call's next element, or all of an actor's turn's elements for
that caller, so one element longer than 8,000,000 characters, or a turn
whose elements together exceed either bound, is held alone (memory holds
every element, so a turn that could never fit is applied, not left
waiting for ever). A function call's run that would hold more
waits, its next element not taken, until the caller reads and
acknowledges some, as on every provider. An actor's turn that would
keep more waits too, as on memory and SQLite, its caller attached or
not (audit 5, finding 6: it let an attached caller go): the turn is
undone (the actor restored to its last snapshot written), and applied
whole once there is room, so all of one turn's elements are kept where
none are. A request from outside the object (a client's call, element,
interruption, submission or creation; a function's answer) waits on its
request, its caller asked to acknowledge what it has (an `{"ack":true}`
line, which the Worker answers at once, so a caller that had fewer than
32 elements unacknowledged is not left waiting on itself; a function
call's run asks so too). A turn begun inside the object (its own sends,
its outbox, its alarm, a trigger) is not held there, where it would
hold the object's send chain: it is refused for want of room, kept
where it was (an outbox send, a trigger, a kept interruption), and
tried again once an acknowledgement makes room for it, not on a timer
(audit 6, finding 14: a kept interruption was tried from the alarm every
200 ms, each try restoring the actor and undoing the turn); after an
eviction, which forgets what waited, the object's next load arms its
alarm to try what it keeps again, once. A send another object refuses
for room is tried again after 5 s (`ROOM_RETRY`), that object asking its
own caller; an unnumbered send is sent again, its tries not counted.
What a caller sends an invocation whose invoke waits for room (its
elements, its interruption) is applied after the invoke, as on memory,
where the invoke is applied first (audit 6, finding 16: it went ahead,
the actor dropped it, and the invocation waited for ever for the
elements, or ran on unheard; `test/room-waits.mjs`'s RW-CF2 and
RW-CF3). A turn waiting for a caller that is cut off waits until the
caller reconnects or its lease lapses (below). A caller that
stops its invocation (interrupts it, or goes away, its request aborted)
reads nothing more, so it is let go at once (`letGoStopped`), as on
memory and SQLite: what was kept for it is deleted and a turn waiting
for room for it goes on (`test/held-bound.mjs`'s CF-HB4; before, it
waited 15 minutes).

What a callee holds of a sender's input is bounded too (ticket 111,
`HELD_INPUT_ELEMENTS` and `HELD_INPUT_CHARS`, 10,000 elements and
8,000,000 characters of their JSON, unapplied). The Worker's port (a
caller in Effect code, and so `Http.handler`'s request bodies) says it
keeps the bound (`applies`) and tells each element applied once its
object's answer ends: `/feed` answers once the turn handling it is
stored; `/fn` (asked with `taken`) answers once the element is stored,
its answer's body ending once the call's run takes it (`takes`, in the
function object's memory: an eviction loses the wait with the request,
whose caller counts that element gone). What the caller sends after,
its interruption among them, waits only for the store, never for a run
that may take nothing more. Before, `/feed` was sent each
element as it came, one at a time, the rest queued in the Worker's
memory without bound, and `/fn` answered once the element was stored.
Between actors, a turn counts each element it sends on a stream
(`streamKeyOf`: its input to an actor it requested, `~in/`; its output
to an actor calling it, `~out/`; its input to a function call it made,
`~fin/`) from its snapshot until the receiver applied it: an element to
an actor while it is in the outbox (`out:`), one to a function call
until the function object reports the run took it (`/fntook`, sent
again, backing off, until heard or the call is no longer kept; made
again by a later run of it), its record (`fin:<handle>:<seq>`) kept with
the snapshot and deleted then, or once the call's end is heard or this
actor interrupts it. A turn that would leave a stream past its bound
waits for room, as for a caller's output (`roomNeeded`, `hasRoom`):
a stream's receiver is asked nothing, and makes room as it applies.
Before, a turn sent whatever its receiver held, kept in its outbox, and
the function object took every element as it came. `test/input-bound.mjs`
checks each (IBCF1 to IBCF5: an echo, a relay of four streams, an actor
feeding a run that holds back, a client over HTTP to a function the
Worker serves, and that client going away, which interrupts the run
without the request-signal flag),
and `test/input-bound-mutants.mjs` removes each part.
A cycle of parties waiting on each other's streams waits (decision 800).

A caller cut off is taken as gone by the rule every provider keeps, with
one number (`shem/internal/bounds.ts`): its liveness lease. Each Worker
request with calls open, and each function object whose code calls,
holds one lease, a Durable Object of its own (`shem.lease/<id>`) whose
record (`leaseAt`) one timer renews every second while any of its calls
is open (none for a request whose calls all end within the first
second; the record deletes itself once unrenewed 15 minutes). Each call
records its lease (`clease:<handle>`, with the snapshot that applies its
invoke, or with a function call). An object whose caller is not attached
(cut off with the object, evicted or reset) reads the lease when it next
loads, and from its alarm while elements are kept for a caller; once the
lease has gone unrenewed 10 seconds (`CALLER_LEASE`), or, for a call
opened with none, once the caller has been cut off that long since the
object first found it so (`caway:<handle>`, kept, so an eviction does
not restart it), the call is fenced, as on Effect Cluster: a function
call's run is interrupted and the call forgotten, an invocation is
interrupted and its record collected, what was kept for the caller is
deleted, and a turn waiting for room for it goes on. A caller that
reconnects within its lease keeps its call, however long it was cut
off; one that comes back after the fence hears interruption; a call that
had ended keeps its end 15 minutes (`END_KEPT`) for a caller that
resumes. What an object deletes it deletes from its alarm, a batch of at
most 128 keys at a time, each its own write, so a write the storage
refuses repeats one batch and the ones before it stay done
(`purge:<prefix>`; ends collected, and the elements a call was sent
once it is forgotten, are deleted so too). (Before, a caller cut off was
let go 15 minutes after its object found it away, whatever its liveness,
and the call went on to its end: decision 391. `test/leases.mjs`: a
caller whose lease lapses is fenced 10 s on, its record deleted, and
resuming hears interruption; a caller cut off 12 s whose lease is
renewed keeps its call and hears every element once.)
(`test/stream-bounds.mjs`: a 3,000-element stream held at most a few
dozen; 12,000,000 characters streamed to a caller cut off for 15 seconds
held at most 8,000,000, and the caller heard every element; a 9,000,000
character element was held alone; a caller cut off for good waits the
run while its lease is renewed, and once it gives up its call is fenced;
a run with fewer than 32 elements unacknowledged asks for them.
`test/actor-stream-bounds.mjs`: an actor's object kept at most 79
elements of 100,002 characters, the next turn waiting until they were
acknowledged, the caller never let go and given all 100 and the end; a
9,000,000-character element was kept alone; a turn waiting for a caller
cut off goes on once its call is fenced, 10 s on with no lease; those
10 s outlast evictions; a quiet invocation's call is fenced from the
alarm;
1,500 elements were deleted in batches through a storage refusing
writes over 300 keys, and one batch besides. `test/actor-backpressure.mjs`:
a caller attached whose acknowledgements are refused for 3 s, then cut
off and reconnected, given 100 elements of 100,000 characters, from a
client's elements and from a timer's turns, every one in order, without
interruption, the object keeping at most 79 for it either way; a caller
asked to acknowledge fewer than 32 elements does.
`test/room-waits.mjs`: a kept interruption waiting for room is not
tried by the alarm while it waits, is applied once the caller
acknowledges, after an eviction too, and is then no longer kept.
`test/held-bound.mjs`, the checks `code/shem/test/held-bound.ts`
makes on memory and SQLite: a caller in a function object that does not
read holds the actor's turn back at 10,000 elements and at 8,000,000
characters, a turn of 2 waiting for room for both, a whole turn and a
single 9,000,000-character element admitted where nothing is held, the
actor's other messages going on, a caller that goes away letting
the actor go at once, and a client of the Worker's HTTP route that does
not read holding the turn back, CF-HB5, which failed while
`Http.handler` took every element as it came). An end
answered while no caller is attached is
not lost: the end of every call or invocation a caller waits on through
these routes is kept in its object's storage (`cend:<handle>`; not
`POST /call`'s, whose answer is passed on as it is and is never
reconnected), written with
the end itself (an actor's snapshot, a function object's forgetting the
call), until the Worker has read it or for 15 minutes, then collected by
the object's alarm, which reads only the due expiry marks
(`cexp:<due>:<handle>`, sorted by time). A function object forgets a
call whose run has ended in bounded writes: the run's elements its
caller has not acknowledged, at most 128 keys and 1,000,000 characters a
write, then the end with the call's record deleted, in one small write;
while the storage refuses one, it is tried again, backing off from 50 ms
to 5 s, from where it stopped, and the run stays listed as ended, so the
call is never run again for it (its caller, reconnecting meanwhile, is
given that end; `test/stream-runs.mjs`'s SR-CF4). The Worker's
acknowledgements (`/ack`: elements had, ends read) go in one request per
object for all those queued in one turn of its event loop, sent before
the end that prompted one reaches its caller; a function call's run lets
go at once of what its caller had, and what is kept in storage is
deleted under the object's lock, a batch at a time with the count it
changes. One the object refuses is sent again up to 5 tries, about
1.5 s, before its port is told (and sends it again later, as above),
and the Worker's `fetch` keeps its request alive (`ctx.waitUntil`) until
the acknowledgements sent while it was served are answered (a Worker
that wraps `worker.fetch` passes it `ctx`). Ends an earlier deploy kept
without an expiry mark are collected too: an object's first request
after it loads sets its alarm where such ends are left (or a deletion
is left to do), and the alarm scans them, 128 at a time, deleting each
past its hold and marking each still held, then marks the scan done
(`cendScanned`, `test/ends-scan.mjs`). A caller stops reconnecting at
its mid-call bound: 60 s of time away from its object
(`MID_CALL_BOUND`, the first-call bound, as a lost object starts again
at the next request), counted from the loss and started over by each
element; an answered reconnect that then fails counts its time too.
`host({ midCallBound })` sets another, a duration greater than zero and
at most 15 minutes, so no reconnect outlives the end it reads, even
across further evictions. Each reconnect waits at most what is left of
the bound. A caller that cannot reach its object in that time hears
`Unavailable` (`Unconfirmed`, `ran: true`, decision 596; 500 with its
body over HTTP), as a provider that cannot confirm a call's outcome
answers on every provider, or, if it
has had elements of the call, interruption, as a caller whose run was
lost after it had an element does on every provider, the same as on
Effect Cluster past its own mid-call bound (`test/mid-call-bound.mjs`,
`test/stream-bounds.mjs`'s SB-CF7); it
then has no call open, its
lease lapses, and the call is fenced 10 s on
(`test/ticket23-functions.mjs`'s CF5 and CF6,
`test/evicted-mid-call.mjs`, `test/reconnect-bounds.mjs`, whose calls
are held on a gate until each eviction is posted, its order checked by
`test/reconnect-bounds-mutants.mjs`,
`test/reconnect-streams.mjs`).
Each request that opens a call or reconnects to it waits at most the
first-call bound, `START_BOUND` (60 s), for its object's answer: twice
the 30 s an object may hold off its requests while it starts (Cloudflare
resets one whose `blockConcurrencyWhile` holds longer). Past it the
request is aborted, which the object takes for the call's interruption
if it ever reads it, and the caller hears `Unavailable` (`Unconfirmed`,
`ran: true`, since the Worker cannot tell whether the object opened the
call); the Worker's own `POST /call` route answers 500 with that body.
workerd ends no such request itself: `test/start-bound.mjs` (FCB-CF1)
checks a call over Shem's route and over `POST /call` to an object that
awaits without end, beside the same request sent with no bound, which
has no answer 15 s past the bound; FCB-CF3 reports the start lag of an
object evicted and reached again against the bound (a few milliseconds
on Miniflare).
With `Prefer: respond-async`
and `Trigger-At` (alone, now), the call goes to a function object that
keeps it in its storage with its alarm (`/fntrigger`) and is answered 202,
so `Fn.client(F).triggerAt` through `Http.provider` is kept by the Worker
(ticket 21): 400 for a time that is none, an argument that does not
decode, or a function that streams or receives.
Either form honours `Idempotency-Key` (one not empty makes the call one
per (actor, method, key) within the callee's window: each actor keeps
the calls it ended in its table of calls by key, in its storage with
its snapshot, bounded by `host`'s `callTableBounds`, decisions 714, 780
and 805: `test/same-key.mjs`, CF-SK1 to CF-SK11, the watermark among
them; its mutants `test/same-key-mutants.mjs`) and reads
`Shem-Key` as the invocation's key only,
answers non-POST with 405 and an argument for a method without one with
400 (CF10), and interrupts the invocation when its caller cancels the
body or aborts the request. The runtime delivers the abort under the
`enable_request_signal` compatibility flag (on by default from
compatibility date 2026-11-17): set it with an earlier date.
`test/ticket4-abort.mjs` checks every route and both kinds of method
(and that without the flag the abort never reaches the object).

A function call with a key is one call per key too (decision 1042,
provisional, ticket 118 F3), as on memory, SQLite and Cluster. Each
shard of a function's table, one per (function, calling scope), is kept
in the one function object that runs every call of the shard, in its
storage (`fntable:<shard>`: the shard's `CallTable` and the call each
running key runs at), so a key is claimed, attached to and recorded in
one object, a step at a time, each in one write. An actor's calls run
in its own function object already; a call whose key its caller gave
(`/fn/<name>` with `Idempotency-Key`, a keyed `triggerAt`, and a call
Effect code in a function or the Worker makes with a key it gives, the
provider's `callOnce`) runs in one object per function
(`shem.fn/<digest of "key:<shard>">`), not in one of its own, by the
implementation built there under its name. A call
claims its key first: a new key is marked running at the call (an
unsafe function's start recorded in the same write) and runs; a key
running at another call attaches to that run, which gives the newcomer
what it has answered so far, then the rest and its end (the run goes on
while one is attached, its own caller gone); a kept key is answered
from the table (its elements and end, or `Unconfirmed`), and nothing
runs. A call whose run an eviction cut off claims its key again as it
runs again: a function safe to repeat runs again, and one declared
`replay: "unsafe"` is `Unconfirmed`. The end is recorded before it is
sent; a record the storage refuses is withheld and every caller hears
`Unconfirmed`, and a run every caller left records nothing.
`callTableBounds` bounds each shard as it bounds an actor's table.

Every keyed outside call of one function goes through that one object,
since all keys an outside caller gives share one scope: it is a
serialization point per function that caps the function's keyed
throughput, and one hot spot. What it serializes is its steps, not
whole runs: each claim, attach and record, and each step of its calls'
own (a call kept as it arrives, an element its caller sends, a call
forgotten), goes one at a time, each a write. Runs go on side by side
between those steps (`serial` is a chain of steps, and a run is a fiber
outside it), but share the object's one thread, memory and request
rate. Calls without a key keep an object each, and an actor's calls go
to its own function object. A kept run (scope "") runs through core's
`keptRun` with a client of every function its object built
(`implementations`), so it has its host's services, never its caller's
(decision 1063); an object hosts no actor, so a function reaches one
through its own Layer. Before, it had its build context only, and its
own client was not found.
A call over a request has its end stored (`fheard:`) before its caller
hears it, so a call kept through an eviction whose end its caller heard
is forgotten when its object next loads it, never run again (ticket 507,
decision 1093; before, it ran again as its caller's lease lapsed).
`test/function-table.mjs`, CF-FT1 to CF-FT15 (no CF-FT8: a call's runs
are numbered in storage before each begins), and its mutants
`test/function-table-mutants.mjs` (the installed core's `executeCall`
report among them).

A deploy of a new Worker over the same Durable Object storage (ticket 13,
decision 409; the guide's Deploys) is adopted by each object when it next
starts: the newest code wins. An object whose snapshot does not decode
under the new Schemas is not hosted and its storage is left as it was:
the callers of its open invocations, and every later call, hear
`Unavailable` naming it and why, and a message to it is dropped and
reported. A method the new definition no longer has ends its open
invocations `Unavailable` ("no such method m") when its object next
starts, and so does a new call of it; an end or element that does not
decode ends its call `Unavailable` too. `test/deploys.mjs` builds a Worker
of each version of ticket 13's actors (`test/deploys-app.ts`, through
`test/deploys-kit.mjs`) and deploys them in turn over one storage with
work in flight; `test/properties-deploys.mjs` runs the deploy property's
every case.

### A `shem` application module as a Worker

`hostApp(application)` (`src/app-host.ts`) takes a `shem` application
module without its provider, `Cli.app(definitions, implementations)`,
and gives `host`'s `{ ShemActor, worker }`: it collects the actor
implementations from the module's Layer and gives the whole Layer as
`functions`, its actors' hosting left to `host`.
`hostApp(application, { inspection: mode })` sets who may use the
inspection routes, by `shem serve`'s mode: `"open"`, anyone; `"module"`,
what the module's verifier (`Cli.app`'s `inspection`) accepts, 403
without one; `"off"`, no one (403). Left out, as in the entry `deploy
cloudflare` generates, they answer 403. cloudflare-local's entry gives
`serve`'s mode (open bound to loopback, `module` beyond it, `off` with
`--no-inspect`), and `open` to a command in process (ticket 413,
`test/ticket413-serve-inspection.mjs`). `shem --provider
cloudflare-local` (`src/local.mjs`, exported as
`shem-cloudflare/local`) bundles the module with it as a Worker
(refusing a Node module a Worker lacks, naming the import) and runs it
on Miniflare, its Durable Object storage in `.shem/cloudflare/`, the
objects SQLite-backed as the config `deploy cloudflare` writes declares
them (the folder's `backend` file says so; a folder an earlier,
key-value-backed cloudflare-local wrote, files and no marker, is refused
with exit 2, saying to move it aside);
Under `shem serve --provider cloudflare-local`, `shem restart <actor>
<key>` evicts that actor's object (`state.abort`, reached through
Miniflare's namespace, never a Worker route), and `shem restart`
restarts Miniflare over the storage. One actor's answer says whether
the eviction cut a turn (`"cut"`, decision 708): the object reads
whether one of its serial steps is under way in the same synchronous
step as its abort, and keeps it, keyed by the eviction's id, for the
Worker to read once (`/.shem/evicted`, which `handle` refuses). This
relies on the Worker and the object sharing an isolate, as they do in
Miniflare. `test/evict-cut.mjs` holds a turn's write on a gate (its own
object class wraps `state.storage`; product code has no hook) and
checks a held turn (true), an idle object and a call waiting on a
function (false), and that nothing is kept once read;
`test/evict-cut-mutants.mjs` requires it to catch the count read after
the abort, a step never counted, and requests in flight counted
instead. A cut turn's work resumes, its effect once (ticket 125): the
object keeps a caller's invoke (`ktrig:`, with its caller's lease) in a
write of its own before its first turn, and the turn's write deletes it;
a restored object applies one still kept when its caller reconnects
(`/reattach`) or from its alarm, and a caller's interruption drops it.
EC-CF1 holds a turn's write, evicts the object, and checks that the
caller hears 7 and the next call gives 8; `refused-turn.mjs`'s RG-CF
checks that a caller that leaves while its turn is refused has nothing
applied. `test/evict-cut-mutants.mjs` requires them to catch the invoke
not kept, not resumed on a reconnect, and not dropped by an
interruption. `test/cli-local.mjs` checks that
each command prints and exits as on memory, and both restarts; its
CLI-CF10 runs `shem check -- try` without `--seed`, as users do, and
`test/check-seed-mutants.mjs` requires it to catch a check that does
not give every provider the one seed it picks.

`shem deploy cloudflare` (`src/deploy.mjs`, exported as
`shem-cloudflare/deploy`) deploys such a module: the same entry and
bundle (into `.shem/deploy/cloudflare/`), the bundle started once on
Miniflare (a startup that throws is refused before the upload),
`wrangler.jsonc` written once if the project has no Wrangler config
(the binding `SHEM` to `ShemActor`, that class declared in `exports`
with `"storage": "sqlite"`, this package's compatibility date and
flags) and only checked from then on (the binding, and the class
declared in `exports` or by a migration), then `wrangler deploy` (the project's
Wrangler, else the one on the PATH), whose output file gives back the
URL and version. `test/cli-deploy.mjs` runs it against a stand-in
Wrangler (`test/wrangler-stub.mjs`), so no test reaches Cloudflare, and
runs the files it writes on Miniflare with the config's own settings.

## Test

```sh
npm install && npm test   # type-check, esbuild bundle, then Miniflare
npm run properties        # the property suites
```

Both run their files side by side through `test/run.mjs` and Shem's
`test/run-file.mjs`, which core and Cluster use too (see
`code/README.md`), checked against `test/manifest.json`: under a CPU
budget (`SHEM_TEST_WIDTH`; `1` runs them one after another), each file
in its own temporary folder, which it must leave empty (`test/temp.mjs`
deletes what a file makes), with `CLOUDFLARE_CF_FETCH_ENABLED=false`.
Every failure is reported. A file that prints nothing for longer than
its deadline is hung, and a hang fails the suite rather than waiting for
ever. The runner names the file, prints its last lines and what keeps
it alive (Shem's `test/hang-report.mjs`; no answer means its event loop
is blocked), and kills it and every process it started, Miniflare's
`workerd` too. `node test/run.mjs test leases.mjs` runs one file of a
suite. `SHEM_RUN_TIMES=1` prints each file's time and its longest
silence. `SHEM_RUN_SILENT_MS` sets one deadline for every file. A file
run under the storage limits (`test/limits-register.mjs`) fails if none
of its Workers was built with the limits shim.

The tests that make many requests (those that look at an object's state
again and again, sample what a run holds while it streams, and the
property files that call through Shem's `Http.provider`) send them over
connections kept open (`test/send.mjs`): Miniflare's `dispatchFetch`
closes its connection after each request, leaving a port in TIME_WAIT
for 30 s, and 16 such tests run at once used up the machine's ephemeral
ports, so every request failed to connect. A wait for a state to change
asks by long poll (`test/long-poll.mjs`, a GET, which `send` may
resend): the Worker asks again itself
and answers once the answer changes, or after 1 s. Run alone, no test
file leaves more than about 200 ports in TIME_WAIT at once, most a few
dozen (the property files that start a Miniflare for each case still
leave one for each connection open when a runtime is disposed).
Workerd closes a kept-open connection once it has been idle 5 s. After
a stall of its thread (a busy isolate, a loaded machine) that timer
fires before workerd reads a request already written on the
connection, which then ends unanswered. `send` sends such a request
again when it is idempotent: a GET or HEAD, or one carrying its own
idempotency key. An unkeyed write, or a request on a connection never
answered on, is not sent again (`test/send-check.mjs`, ticket 540).
A test's looks at what an object has stored go as GETs, what they ask
in their query, so one cut so is sent again (SC-6, ticket 624; its
mutant `peek-as-post`, `test/send-check-mutants.mjs`). Every read a
test sends through `send` is a GET, or carries its own key. An unkeyed
POST is marked `/* write */` in its call, and `test/post-gate.mjs`, in
`npm test`, flags one that is neither (decision 1421).

The tests that cut a runtime off and start another over its storage do
so on what an object has stored, not at fixed times
(`test/store-peek.mjs`, with `test/store-peek-worker.mjs` in the test's
Worker). The object reads its own storage without waking its actor and
answers by long poll. Such a test waits after the restart while anything
moves, and fails once nothing has for 10 s. The work it cuts off is
started by an actor's trigger, not by the test's call. A call's caller
goes with the cut, and on a loaded machine its lease ran out before the
restart was done.

The Miniflare checks cover state, functions, actor-to-actor requests,
alarms, NDJSON streams, a harness (its model steps are streaming function
calls), recovery (a process killed mid-call; a new
one over the same storage re-runs the call, at least once, same key), and
the Worker's statuses, and a harness with a workspace (`Workspace.files`,
whose files are the workspace object's storage; a Worker has no shell).
`test/ticket4-abort.mjs`, `test/ticket8-outbox.mjs` and
`test/ticket9-functions.mjs` check that a caller's going away interrupts
its invocation, that an object evicted with sends still to go sends them
without another wire, and that a long function call completes, run once,
after its caller's object is evicted. `test/ticket14-trigger-at.mjs`
checks that a function's `triggerAt` made by a function's implementation
(Effect code in a function object) is kept there, its alarm set for its
time: it runs once, with its key, after its object is evicted or the
runtime restarts, and again if an eviction cuts it off mid-run (ticket
14). The function object builds its `functions` Layer over a provider
of its own, which keeps that `triggerAt` and offers the whole client API
(ticket 17): it reaches the actors' objects as the Worker does (a call
opens its invocation in the actor's object, a creation is an `init` to a
new one, a submission is kept there, a call triggered at a time is a
timer there), calls another function (`ShemProvider.remote`) through the
implementation the `functions` Layer built or registered, and runs the
function call again, with its key, when an object one of its operations
reached is lost mid-answer, once the lost run has ended, its
uninterruptible part included, said at each mid-call bound until then
(ticket 425, `test/ticket425.mjs`). `test/ticket17-implementation.mjs` checks an
implementation that calls an actor (the one awaiting it too), creates
one, calls another function, submits and attaches a receipt, streams,
sends elements, triggers calls and interrupts one, each answer compared
with the same implementation's on memory, and that its calls answer
after their actor's or its own function object is evicted mid-call.
`test/ticket15-http.mjs` runs `shem/test/http-receipts.ts`'s checks
against the Worker, by hand and through `Http.provider`;
`test/ticket23-functions.mjs` runs its `/fn/` checks and
`shem/test/http-trigger-at.ts`'s against the Worker: calls, keys,
errors, streams, functions that receive (both ways at once),
interruption, a call kept through an eviction, and a function's
`triggerAt` through `Http.provider` run once with its key after its
caller has gone and after a restart, and that a caller evicted mid-call
hears its call's real end. `test/evicted-mid-call.mjs` checks the same of
an actor's method, unary and streaming. `test/ticket22-startup.mjs`
checks that a missing remote function, a Layer that fails, one that dies
and one dying with its own error naming the global scope stop the Worker
starting with memory's error, that an asynchronous Layer's error answers
`/fn/` routes while actor routes and `/call` are served, and that a Layer
that never finishes leaves actor routes served and answers `/fn/` 503
after 30 seconds, and that a build whose request was let go before it
ended is not left cached: a later `/fn/` request is served once the
build can finish (T22-CF7), that such a build, held with its request,
ends and serves the next request with no other built (T22-CF8), and
that it is forgotten, the next request beginning a build of its own
(T22-CF9); their mutants are in `test/startup-mutants.mjs`.
`test/reconnect-streams.mjs` checks that a streaming
caller reconnecting after an eviction hears one run's elements, each
once, or interruption, and that an end its caller took is not kept.
`test/trigger-at-first.mjs` checks that a bad `Trigger-At` is 400 first
on every `POST` (a `/fn/` request while the Layer builds or after it
failed, `/call`, every route) and that `/call` triggers a call as a
method's route does; a refusal while the Layer builds is bounded by
controls in the same run that need no Layer, and
`test/trigger-at-first-mutants.mjs` requires that bound to catch a
refusal made after the Layer's wait (ticket 326).
`test/abort-during-begin.mjs` checks that a caller
gone at any moment (while its call is kept or looked up, or before the
object began) interrupts it. `test/element-count-refused.mjs` checks
that a turn the storage refuses, applied again, numbers its element from
the same count. `test/stream-bounds.mjs` checks what a function call's
run holds for a streaming caller, `test/actor-stream-bounds.mjs` what an
actor's object keeps for one (its bounds, the 10 s a caller with no
lease may be cut off, across evictions and with no further element, its
deletions in batches, and a
reattach that loses no element), `test/stream-runs.mjs` that lost
acknowledgements stall no run, that a caller hearing interruption stops
the later run, and that a run whose end could not be kept is not run
again, `test/ends-scan.mjs` that ends an earlier deploy
kept unmarked are collected, and `test/alarm-refused.mjs` that an alarm
run a refused write cut short comes back soon (with the refusals
property's counterexample, run as drawn). `SHEM_PROPERTY_CASE` runs
`test/properties-refusals.mjs` on one counterexample's JSON alone.
