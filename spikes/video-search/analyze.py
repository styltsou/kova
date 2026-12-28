#!/usr/bin/env python3
"""V1 analysis: compare frame settings from one set of vectors (no dependencies).

  analyze.py <frames.json> <queries.tsv> <model> <vectors.json,...> <query-vectors.json>
             <photo-vectors.json> [<groups.json,...>]

queries.tsv: query <TAB> kind <TAB> right answers. Kind is thing, action, moment or absent. Answers are
separated by ';': a video's name prefix, optionally '@from-to' in seconds, or 'photo:' and a
photo's name prefix. Every setting is a subset of the frames embedded once.
"""
import json, sys
from operator import mul

# Fixed on 2026-12-23, before any vector was made.
PASS = {"hit5": 0.85, "moment": 0.75, "photo_drop": 0.05}
FLOOR = {"siglip": 0.08, "gemma": 0.665}


def dot(a, b):
    return sum(map(mul, a, b))


def load(paths):
    out = {}
    for path in paths.split(","):
        for item in json.load(open(path))["items"]:
            out[item["name"]] = item["vector"]
    return out


def pick(frames, spacing, cap, repeats):
    """Frames about `spacing` seconds apart, at most `cap`, spread evenly; near-repeats dropped."""
    if not frames:
        return []
    end = frames[-1]["at_ms"] + frames[0]["at_ms"]
    count = max(1, min(cap, round(end / 1000 / spacing)))
    chosen = []
    for i in range(count):
        at = end * (2 * i + 1) / (2 * count)
        best = min(range(len(frames)), key=lambda j: abs(frames[j]["at_ms"] - at))
        if best not in chosen:
            chosen.append(best)
    if repeats:
        kept, drift = [], 0.0
        last = -1
        for j in chosen:
            # Sum of the changes since the last kept frame: an upper bound on the difference.
            drift = sum(f["change"] for f in frames[last + 1 : j + 1]) if last >= 0 else 255
            if drift >= repeats:
                kept.append(j)
                last = j
        chosen = kept or chosen[:1]
    bright = [j for j in chosen if not frames[j]["black"]]
    return [frames[j] for j in (bright or chosen[:1])]


def score(values, mode):
    """(score, index) of a video from its frames' scores."""
    if mode == "pair" and len(values) > 1:
        pairs = [(min(values[i], values[i + 1]), i) for i in range(len(values) - 1)]
        s, i = max(pairs)
        return s, i if values[i] >= values[i + 1] else i + 1
    if mode == "mean":
        return sum(values) / len(values), max(range(len(values)), key=values.__getitem__)
    return max((v, i) for i, v in enumerate(values))


def answers(text):
    out = []
    for part in filter(None, (p.strip() for p in text.split(";"))):
        name, _, span = part.partition("@")
        lo, hi = map(float, span.split("-")) if span else (None, None)
        out.append((name, lo, hi))
    return out


def main():
    framefile, queryfile, model, vecs, qvecs, pvecs = sys.argv[1:7]
    videos = json.load(open(framefile))
    V, Q, P = load(vecs), load(qvecs), load(pvecs)
    V = {k.removeprefix("image:"): v for k, v in V.items() if ":" not in k or k.startswith("image:")}
    queries = []
    for line in open(queryfile):
        if line.strip() and not line.startswith("#"):
            q, kind, right = (line.rstrip("\n").split("\t") + [""])[:3]
            queries.append((q.strip(), kind.strip(), answers(right)))
    names = {v["name"] for v in videos} | {"photo:" + p for p in P}
    for q, _, right in queries:
        for n, _, _ in right:
            assert any(x.startswith(n) for x in names), (q, n)
    S = {q: {k: dot(Q[q], v) for k, v in V.items()} for q, _, _ in queries}
    SP = {q: {"photo:" + k: dot(Q[q], v) for k, v in P.items()} for q, _, _ in queries}
    floor = FLOOR[model]

    def run(label, sets, mode="max", floors=(floor,), detail=False, scorer=None):
        rows = []
        for q, kind, right in queries:
            ranked = []
            for v in videos:
                fs = sets[v["name"]] if sets else None
                if scorer:
                    s, at = scorer(q, v)
                elif fs:
                    s, i = score([S[q][f["file"]] for f in fs], mode)
                    at = fs[i]["at_ms"] / 1000
                ranked.append((s, v["name"], at))
            ranked.sort(reverse=True)
            is_right = lambda n: any(n.startswith(a) for a, _, _ in right)
            rank = next((i + 1 for i, r in enumerate(ranked) if is_right(r[1])), None)
            top = next((r for r in ranked if is_right(r[1])), None)
            spans = [(lo, hi) for a, lo, hi in right if top and lo is not None and top[1].startswith(a)]
            ok = any(lo - 2 <= top[2] <= hi + 2 for lo, hi in spans) if spans and top[2] is not None else None
            alone = sorted(((s, n) for n, s in SP[q].items()), reverse=True)
            mixed = sorted([(s, n) for s, n, _ in ranked] + alone, reverse=True)
            first = lambda lst: next((i + 1 for i, r in enumerate(lst) if is_right(r[1])), 999)
            photo = [a for a, _, _ in right if a.startswith("photo:")]
            prank = lambda lst: next((i + 1 for i, r in enumerate(lst) if any(r[1].startswith(a) for a in photo)), 999)
            rows.append(dict(q=q, kind=kind, rank=rank, ok=ok, top=top, best=ranked[0], mixed=first(mixed),
                             palone=prank(alone) if photo else None, pmixed=prank(mixed) if photo else None,
                             wrong={f: sum(1 for s, n, _ in ranked if s >= f and not is_right(n)) for f in floors},
                             shown={f: bool(top and top[0] >= f) for f in floors}))
        vq = [r for r in rows if r["rank"]]
        n = len(vq)
        frames = sum(len(x) for x in sets.values()) if sets else 0
        by = {}
        for kind in ("thing", "action", "moment"):
            part = [r for r in vq if r["kind"] == kind]
            by[kind] = f"{sum(r['rank'] <= 5 for r in part)}/{len(part)}"
        moments = [r["ok"] for r in vq if r["ok"] is not None]
        ph = [r for r in rows if r["palone"]]
        out = [label, frames, f"{sum(r['rank'] == 1 for r in vq) / n:.2f}", f"{sum(r['rank'] <= 5 for r in vq) / n:.2f}",
               f"{sum(1 / r['rank'] for r in vq) / n:.3f}", by["thing"], by["action"], by["moment"],
               f"{sum(moments)}/{len(moments)}" if moments else "-",
               f"{sum(r['palone'] <= 5 for r in ph)}→{sum(r['pmixed'] <= 5 for r in ph)}/{len(ph)}"]
        print("| " + " | ".join(map(str, out)) + " |")
        if len(floors) > 1:
            absent = [r for r in rows if r["kind"] == "absent"]
            print("  floor: right videos shown | wrong videos per query | absent queries showing anything")
            for f in floors:
                print(f"  {f:.3f}: {sum(r['shown'][f] for r in vq)}/{n} | {sum(r['wrong'][f] for r in vq) / n:.2f} | "
                      f"{sum(r['wrong'][f] > 0 for r in absent)}/{len(absent)}")
        if detail:
            for r in rows:
                if r["rank"] is None or r["rank"] > 1 or r["ok"] is False:
                    print(f"  {r['kind']:7} rank {r['rank']} ok={r['ok']} {r['q']!r}: right "
                          f"{r['top'] and (round(r['top'][0], 3), r['top'][1][:28], r['top'][2])} best {round(r['best'][0], 3), r['best'][1][:28], r['best'][2]}")
        return rows

    def sets(spacing, cap, repeats=0):
        have = {v["name"]: [f for f in v["frames"] if f["file"] in V] for v in videos}
        return {n: pick(fs, spacing, cap, repeats) for n, fs in have.items()}

    print("| Setting | Frames | Hit@1 | Hit@5 | MRR | thing | action | moment | right moment | photos alone→mixed |")
    print("|---|---|---|---|---|---|---|---|---|---|")
    one = {v["name"]: pick([f for f in v["frames"] if f["file"] in V], 1e9, 1, 0) for v in videos}
    run("one frame (middle)", one)
    grid = [(1, 128), (2, 128), (4, 128), (2, 64), (2, 32), (4, 32), (4, 16), (8, 16)] if model == "siglip" else [(1, 32), (2, 32), (4, 32), (4, 16), (8, 16)]
    for sp, cap in grid:
        run(f"{sp} s, most {cap}", sets(sp, cap))
    base = (2, 128) if model == "siglip" else (4, 32)
    for r in (2, 4, 8):
        run(f"{base[0]} s, most {base[1]}, skip repeats {r}", sets(*base, r))
    for mode in ("pair", "mean"):
        run(f"{base[0]} s, most {base[1]}, {mode}", sets(*base), mode)
    fl = [floor + d for d in ((0, .01, .02, .03, .04, .05) if model == "siglip" else (-.03, -.015, 0, .015, .03, .045))]
    print("\nDetail, chosen setting:")
    run("max", sets(*base), "max", fl, True)
    run("pair", sets(*base), "pair", fl)
    if len(sys.argv) > 7:
        G = load(sys.argv[7])
        index = {v["name"]: i for i, v in enumerate(videos)}
        at = {f["file"]: f["at_ms"] / 1000 for v in videos for f in v["frames"]}
        SG = {q: {k: dot(Q[q], v) for k, v in G.items() if not k.startswith("image:")} for q, _, _ in queries}
        def groups(q, v):
            return max((s, at[k[6:]]) for k, s in SG[q].items() if k.startswith(f"group:{index[v['name']]:03}-"))
        print("\n| EmbeddingGemma 2's own video input |")
        run("segments of 4 frames", None, scorer=groups, floors=fl, detail=True)
        run("whole video", None, scorer=lambda q, v: (SG[q][f"whole:{index[v['name']]:03}"], None), floors=fl)
        run("frames and segments", None, scorer=lambda q, v: max(groups(q, v), max((S[q][f["file"]], f["at_ms"] / 1000) for f in v["frames"] if f["file"] in V)))


main()
