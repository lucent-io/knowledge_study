"""Small open-loop, streaming benchmark for server.py. Python 3.9+, stdlib."""
import argparse
import concurrent.futures
import http.client
import json
import math
import random
import socket
import statistics
import time
from collections import Counter
from pathlib import Path
from urllib.parse import urlsplit


# Anchor + two one-variable contrasts. The token cap is a maximum, not a promise.
SHAPES = {"ss": (False, 8), "ls": (True, 8), "sl": (False, 48)}


def make_jobs(rounds, seed):
    rng = random.Random(seed)
    jobs = []
    for r in range(rounds):
        block = [(v, shape, r) for v in ("A", "B") for shape in SHAPES]
        rng.shuffle(block)
        jobs.extend(block)
    return jobs


def payload(release, shape, r):
    long_input, cap = SHAPES[shape]
    prefix = ("下面是背景资料，不要复述。" +
              "同一服务的不同版本可以独立验证，结果要按版本记录。" * 18 + "\n"
              if long_input else "")
    return {"release": release, "prompt": f"记录号 {r}。{prefix}请从 1 连续列出所有整数到 150。只列数字，不解释。",
            "max_tokens": cap}


def request(url, job, index, scheduled, origin, timeout, expected_fp=None):
    release, shape, repetition = job
    body = json.dumps(payload(*job), ensure_ascii=False).encode()
    start = time.monotonic()
    row = dict(id=index, release=release, shape=shape, repetition=repetition,
               max_tokens=SHAPES[shape][1], start_ms=(start-origin)*1000,
               dispatch_lag_ms=max(0., (start-scheduled)*1000), ok=False)
    conn = http.client.HTTPConnection(url.hostname, url.port, timeout=timeout)
    token_times, first_text, fingerprint, done = [], None, None, None
    try:
        conn.request("POST", "/generate", body, {"Content-Type": "application/json"})
        response = conn.getresponse()
        row["http_status"] = response.status
        if response.status != 200:
            raise ValueError("HTTP %d: %s" % (response.status, response.read(350).decode(errors="replace")))
        while True:
            # HTTP read timeout bounds inactivity, not total request duration.
            line = response.readline(65537)
            if not line:
                break
            if len(line) > 65536:
                raise ValueError("oversized stream event")
            if not line.strip():
                continue
            arrived = time.monotonic()
            event = json.loads(line)
            kind = event.get("type")
            if kind == "meta" and fingerprint is None and not token_times:
                fingerprint = event["fingerprint"]
                if event["release"] != release or not fingerprint:
                    raise ValueError("wrong release or missing manifest fingerprint")
                if expected_fp is not None and fingerprint != expected_fp:
                    raise ValueError("release fingerprint changed after warm-up")
            elif kind == "token" and fingerprint:
                token_times.append(arrived)
                if first_text is None and event["text"].strip():
                    first_text = arrived
            elif kind == "done" and fingerprint:
                done = event
                break
            else:
                raise ValueError("bad stream event: " + str(event)[:240])
        if not done or not token_times:
            raise ValueError("no complete token stream")
        if (done["release"] != release or done["fingerprint"] != fingerprint or
                done["completion_tokens"] != len(token_times)):
            raise ValueError("mismatched release, fingerprint or token count")
        n = len(token_times)
        row.update(fingerprint=fingerprint, input_tokens=done["prompt_tokens"], output_tokens=n,
                   queue_ms=done["queue_ms"], server_first_token_ms=done["first_token_ms"],
                   ttft_ms=(token_times[0]-start)*1000,
                   first_visible_ms=None if first_text is None else (first_text-start)*1000,
                   itl_ms=[(b-a)*1000 for a, b in zip(token_times, token_times[1:])],
                   tpot_ms=(token_times[-1]-token_times[0])*1000/(n-1) if n>1 else None,
                   ok=True)
    except (socket.timeout, TimeoutError) as exc:
        row["error"] = "network timeout: " + str(exc)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, http.client.HTTPException) as exc:
        row["error"] = str(exc) or type(exc).__name__
    finally:
        end = time.monotonic()
        conn.close()
        row.update(finish_ms=(end-origin)*1000, latency_ms=(end-start)*1000,
                   observed_token_events=len(token_times))
    return row


def run(url, jobs, rate, workers, timeout, fingerprints=None):
    origin = time.monotonic()
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = []
        for i, job in enumerate(jobs):
            due = origin+i/rate
            time.sleep(max(0., due-time.monotonic()))
            futures.append(pool.submit(request, url, job, i, due, origin, timeout,
                                       (fingerprints or {}).get(job[0])))
        rows = [f.result() for f in futures]
    return rows


def summary(rows):
    groups = {}
    for release in ("A", "B"):
        for shape in SHAPES:
            cell = [r for r in rows if r["release"] == release and r["shape"] == shape]
            ok = [r for r in cell if r["ok"]]
            def median(name):
                vals = [r[name] for r in ok if r.get(name) is not None]
                return round(statistics.median(vals), 2) if vals else None
            groups[release+"/"+shape] = dict(offered=len(cell), ok=len(ok),
                in_tok=median("input_tokens"), out_tok=median("output_tokens"),
                queue_ms=median("queue_ms"), ttft_ms=median("ttft_ms"),
                tpot_ms=median("tpot_ms"), e2e_ms=median("latency_ms"))
    elapsed = max(r["finish_ms"] for r in rows)/1000
    return dict(groups=groups, offered=len(rows), ok=sum(r["ok"] for r in rows),
                errors=dict(Counter(r["error"] for r in rows if not r["ok"])),
                max_dispatch_lag_ms=round(max(r["dispatch_lag_ms"] for r in rows), 2),
                completed_ok_rps=round(sum(r["ok"] for r in rows)/elapsed, 3),
                output_tok_per_wall_second=round(sum(r.get("output_tokens", 0) for r in rows)/elapsed, 2))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--url", default="http://127.0.0.1:18765")
    p.add_argument("--rounds", type=int, default=2, help="requests per release × profile cell")
    p.add_argument("--rps", type=float, default=1, help="offered requests/second across all cells")
    p.add_argument("--workers", type=int, default=12, help="client thread ceiling")
    p.add_argument("--timeout", type=float, default=60, help="socket inactivity timeout, seconds")
    p.add_argument("--seed", type=int, default=41)
    p.add_argument("--out", type=Path, help="new JSON file for configuration, raw requests and summary")
    args = p.parse_args()
    url = urlsplit(args.url)
    if (url.scheme != "http" or not url.hostname or url.path not in ("", "/") or
            not math.isfinite(args.rps) or args.rps<=0 or not math.isfinite(args.timeout) or args.timeout<=0 or
            args.rounds<1 or args.workers<1):
        p.error("give an HTTP base URL, finite positive RPS/timeout, and positive rounds/workers")
    if args.out and (args.out.exists() or not args.out.parent.is_dir()):
        p.error("--out must be a new file in an existing directory")
    warmup = []
    for release in ("A", "B"):
        t = time.monotonic()
        r = request(url, (release,"ss",-1), -1, t, t, args.timeout)
        if not r["ok"]:
            p.exit(1,"Warm-up failed for "+release+": "+r["error"]+"\n")
        warmup.append(r)
    fingerprints = {r["release"]:r["fingerprint"] for r in warmup}
    rows = run(url, make_jobs(args.rounds,args.seed), args.rps,args.workers,args.timeout,fingerprints)
    result = summary(rows)
    print("cell     ok/offered    inTok   outTok   queue_ms    TTFT_ms    TPOT_ms    E2E_ms")
    for name, g in result["groups"].items():
        vals = [g[k] for k in ("in_tok","out_tok","queue_ms","ttft_ms","tpot_ms","e2e_ms")]
        print(f"{name:7}{g['ok']:3}/{g['offered']:<6}", *(f"{v:10.2f}" if v is not None else f"{'-':>10}" for v in vals))
    print(json.dumps({k:v for k,v in result.items() if k!="groups"}, ensure_ascii=False))
    if args.out:
        with args.out.open("x", encoding="utf-8") as out:
            json.dump(dict(config={**vars(args),"out":str(args.out)},warmup=warmup,
                           requests=rows,summary=result),out,ensure_ascii=False,indent=2,allow_nan=False)
        print("Raw report:",args.out)
    return 0 if result["ok"]==result["offered"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
