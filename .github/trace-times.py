# Adds up, over every trace below a folder, how long each kind of step took. Steps inside another step count only for the outer one.
import glob, json, sys, zipfile
from collections import defaultdict
kinds, tests, slow = defaultdict(lambda: [0, 0.0]), [], []
for path in glob.glob(sys.argv[1] + "/**/trace.zip", recursive=True):
    steps, archive = {}, zipfile.ZipFile(path)
    for name in archive.namelist():
        if not name.endswith(".trace"): continue
        for line in archive.read(name).decode("utf8", "replace").splitlines():
            e = json.loads(line)
            if e["type"] == "before":
                p = e.get("params") or {}
                steps[(name, e["callId"])] = [e["startTime"], None, e.get("title") or f"{e.get('class', '')}.{e.get('method', '')}", str(p.get("selector") or p.get("expression") or p.get("url") or "")[:90], name]
            elif e["type"] == "after" and (name, e["callId"]) in steps: steps[(name, e["callId"])][1] = e["endTime"]
    own = sorted(s for s in steps.values() if s[1] and not s[4].startswith("test.trace")) or sorted(s for s in steps.values() if s[1])
    if not own: continue
    end, busy = 0, 0.0
    for s in own:
        if s[0] < end: continue
        took = (s[1] - s[0]) / 1000; end = s[1]; busy += took
        k = kinds[s[2]]; k[0] += 1; k[1] += took; slow.append((took, s[2], s[3]))
    whole = (max(s[1] for s in own) - own[0][0]) / 1000
    tests.append((whole, busy, path.split("/")[-2][:80]))
total = sum(t[0] for t in tests)
print(f"{len(tests)} tests, {total:.0f} s in them, {sum(t[1] for t in tests):.0f} s in steps, the rest between steps")
for name, (n, s) in sorted(kinds.items(), key=lambda x: -x[1][1])[:16]: print(f"{s:8.1f} s {s / max(total, 1):5.0%} {n:6} x  mean {s / n * 1000:7.0f} ms  {name}")
same = defaultdict(lambda: [0, 0.0])
for took, name, what in slow: k = same[(name, what)]; k[0] += 1; k[1] += took
print("\nthe costliest single steps, by what they do:")
for (name, what), (n, s) in sorted(same.items(), key=lambda x: -x[1][1])[:22]: print(f"{s:8.1f} s {n:5} x  mean {s / n * 1000:7.0f} ms  {name} | {what}")
print("\nlongest tests:"); [print(f"{w:6.1f} s, {b:6.1f} in steps  {t}") for w, b, t in sorted(tests, reverse=True)[:6]]
