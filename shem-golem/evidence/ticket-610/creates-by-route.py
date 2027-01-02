import re, sys, collections
# Ticket 610: each CreateWorker the executor answered, with its agent, minute and (worker-service side) route/uri.
ts = None
entry = []
creates = []   # (minute, agent, uri)
def flush():
    if not entry: return
    text = "\n".join(entry)
    if "API request succeeded" in text and "gRPC create_worker" in text:
        m = re.search(r'gRPC create_worker .*?agent_id: "([^"]+)"', text)
        creates.append((ts[:16] if ts else "?", m.group(1) if m else "?", "executor"))
    if "Call to executor succeeded" in text and 'op: "create_worker"' in text:
        u = re.search(r"uri: (\S+)", text)
        a = re.search(r'name: "([^"]+)"', text)
        creates.append((ts[:16] if ts else "?", a.group(1) if a else "?", "service " + (u.group(1) if u else "?")))
for line in open(sys.argv[1], errors="replace"):
    m = re.match(r"  (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z) ", line)
    if m:
        flush(); entry = [line]; ts = m.group(1)
    else:
        entry.append(line)
flush()
ex = [c for c in creates if c[2] == "executor"]
sv = [c for c in creates if c[2] != "executor"]
print("executor creates", len(ex), "distinct agents", len({c[1] for c in ex}))
typ = lambda a: a.split("/")[-1].split("(")[0]
print("by type:", collections.Counter(typ(c[1]) for c in ex).most_common(12))
print("distinct by type:", collections.Counter(typ(a) for a in {c[1] for c in ex}).most_common(12))
per = collections.Counter((c[0], typ(c[1])) for c in ex)
for k in sorted(per):
    if per[k] >= 20: print(" ", k, per[k])
print("service-side creates", len(sv))
uri = lambda u: re.sub(r"[0-9a-f]{8}-[0-9a-f-]{27}", "<uuid>", re.sub(r"\d+", "N", u))
print("by uri:", collections.Counter(uri(c[2]) for c in sv).most_common(15))
agents = collections.Counter(c[1] for c in ex)
print("most created agents:", agents.most_common(5))
