import re, sys, collections
# Ticket 610: each ShemHttp router's life from the server log: created (the executor's "Creating the worker instance"),
# its HTTP invocation stored a success, its instance stopped ("notifying parent about being stopped"), interrupted.
ts = None
created, stored, stopped, interrupted, uri = {}, {}, {}, {}, {}
idem = {}  # idempotency key -> agent
agent_re = re.compile(r"ShemHttp\(\)\[([0-9a-f-]{36})\]")
entry = []
def flush():
    if not entry: return
    text = "".join(entry)
    found = agent_re.findall(text)
    if not found: return
    msg = entry[0]
    u = re.search(r"uri: (\S+)", text)
    for a in set(found):
        if u and a not in uri: uri[a] = u.group(1)
        if "Creating the worker instance" in msg: created.setdefault(a, ts)
        elif "notifying parent about being stopped" in msg: stopped.setdefault(a, ts)
        elif "interrupt" in msg.lower(): interrupted.setdefault(a, ts)
for line in open(sys.argv[1], errors="replace"):
    m = re.match(r"  (\S+Z)\s+\w+\s+\S+: (.*)", line)
    if m:
        flush(); entry = [line]; ts = m.group(1)
    else:
        entry.append(line)
flush()
kind = lambda u: "ring" if u.endswith("/ring") else "count" if u.endswith("/count") else "reattach" if "/receipts/" in u else "hang" if u.endswith("/hang") else u[:30]
print("routers created", len(created), "stopped", len(stopped))
per = collections.defaultdict(lambda: [0, 0])
for a, t in created.items(): per[t[:16]][0] += 1
for a, t in stopped.items(): per[t[:16]][1] += 1
live = 0
for k in sorted(per):
    live += per[k][0] - per[k][1]
    print(" ", k, "created", per[k][0], "stopped", per[k][1], "live after", live)
never = [a for a in created if a not in stopped]
print("never stopped", len(never), collections.Counter(kind(uri.get(a, "?")) for a in never).most_common())
print("stopped, by kind", collections.Counter(kind(uri.get(a, "?")) for a in stopped).most_common())
# how long the stopped ones lived
import datetime
p = lambda t: datetime.datetime.fromisoformat(t.replace("Z", "+00:00"))
life = collections.defaultdict(list)
for a in stopped:
    if a in created: life[created[a][:15]].append((p(stopped[a]) - p(created[a])).total_seconds())
for k in sorted(life):
    v = sorted(life[k]); print("  lived, created", k + "x", "n", len(v), "median", round(v[len(v)//2], 1), "max", round(v[-1], 1))
