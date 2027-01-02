import re, sys, glob, collections
# Ticket 577: each profiled stall over 50 ms, outside module loading, classed by its stack: a store read on the loop
# (`load`/`overlaid`, with the dist line that called it), a write (the writing connection's statements), or other.
def stalls(path):
    text = open(path).read()
    out = []
    for block in re.split(r"\n(?=stall )", text):
        m = re.match(r"stall ([\d.]+) ms \(([^)]+)\)", block)
        if not m: continue
        ms, phase = float(m.group(1)), m.group(2)
        lines = block.split("\n")[1:]
        if any("node:internal/modules/esm" in l for l in lines[:3]): kind = "module loading"
        elif any(" load dist/src/shem-cluster.js" in l or "overlaid" in l for l in lines):
            caller = set()
            for l in lines:
                if "overlaid" in l:
                    fr = [f.strip() for f in l.split("<")]
                    # the frame after the last `load`
                    idx = max(i for i, f in enumerate(fr) if f.startswith("load "))
                    if idx + 1 < len(fr): caller.add(re.sub(r"^.*?(\S+:\d+)$", r"\1", fr[idx + 1]))
            kind = "read on the loop (from " + ", ".join(sorted(caller)) + ")"
        elif any(re.search(r"\bsync dist/src/shem-cluster|commit|RELEASE|exec ", l) for l in lines): kind = "write or other statement"
        else: kind = "other: " + "; ".join(l.strip()[:60] for l in lines[:2])
        out.append((ms, phase, kind))
    return out
for label, d in (("before 577", sys.argv[1]), ("577", sys.argv[2])):
    print(f"== {label} ({d})")
    total = collections.Counter()
    for f in sorted(glob.glob(d + "/stalls-*.txt")):
        for ms, phase, kind in stalls(f):
            if kind == "module loading": continue
            total[kind.split(" (")[0]] += 1
            print(f"  {f.split('/')[-1]}: {ms} ms ({phase}) {kind}")
    print("  totals:", dict(total))
