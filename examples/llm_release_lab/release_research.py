"""Read-only evidence probes. Replay stored metrics; never start or call a model."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import statistics

from server import encoded  # same serializer as the real registry; no MLX import or I/O

SAMPLE = Path(__file__).parent / "results" / "sample-macos-mlx.json"


def full_fingerprint(entry):
    return hashlib.sha256(encoded({k: v for k, v in entry.items() if k != "fingerprint"})).hexdigest()


def identity(releases, row):
    expected = releases[row["release"]]
    if row["release"] != expected["release"] or full_fingerprint(expected) != expected["fingerprint"]:
        raise ValueError("release manifest disagrees with its recorded ID or digest")
    if row["fingerprint"] != expected["fingerprint"]:
        raise ValueError("response fingerprint does not match the selected release")


def close(label, got, want):
    if not math.isclose(got, want, rel_tol=1e-7, abs_tol=0.0002):
        raise ValueError(f"{label}: stored {got} vs derived {want}")


def replay(row, rate):
    if not row["ok"]:
        raise ValueError("incomplete request, no successful generation to replay")
    n = row["output_tokens"]
    gaps = row["itl_ms"]
    if n < 1 or len(gaps) != n - 1 or n != row["observed_token_events"] or any(v < 0 for v in gaps):
        raise ValueError("inconsistent token count/intervals")
    due = row["id"] * 1000 / rate
    lag = max(0, row["start_ms"] - due)
    close("dispatch lag", row["dispatch_lag_ms"], lag)
    close("end-to-end", row["latency_ms"], row["finish_ms"] - row["start_ms"])
    if n > 1:
        close("TPOT", row["tpot_ms"], statistics.mean(gaps))
    elif row["tpot_ms"] is not None:
        raise ValueError("one token has no TPOT")
    # Distinct clocks supply durations, never subtract host timestamps across machines.
    q, server_first, client_first = row["queue_ms"], row["server_first_token_ms"], row["ttft_ms"]
    if not (0 <= q <= server_first <= client_first + 0.1):
        raise ValueError("first-token/queue durations not nested; verify instrumentation")
    tail = row["latency_ms"] - client_first - sum(gaps)
    if tail < -0.01:
        raise ValueError("last token appears after completion")
    return dict(scheduled_ms=due, client_lag_ms=lag, client_ttft_ms=client_first,
                server_queue_ms=q, worker_to_first_ms=server_first - q,
                outside_server_first_ms=client_first - server_first, after_first_to_last_ms=sum(gaps),
                last_to_done_ms=tail, completion_from_due_ms=row["finish_ms"] - due)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("probe", choices=("identity", "timing", "manifest"))
    p.add_argument("--run", choices=("low", "burst"), default="burst")
    p.add_argument("--request", type=int, default=11)
    args = p.parse_args()
    sample = json.loads(SAMPLE.read_text())
    releases = sample["releases"]
    a, b = releases["A"], releases["B"]
    if args.probe == "manifest":
        for key, entry in releases.items():
            actual = full_fingerprint(entry)
            print(f"{key} manifest_digest={actual} matches_record={actual == entry['fingerprint']}")
            if actual != entry["fingerprint"] or key != entry["release"]:
                raise ValueError("recorded release manifest could not be reproduced")
        print("same_files =", a["weights_and_tokenizer_sha256"] == b["weights_and_tokenizer_sha256"])
        print("changed_fields =", sorted(k for k in a if k != "fingerprint" and a[k] != b[k]))
        print("key_order_irrelevant =", full_fingerprint(a) == full_fingerprint(dict(reversed(list(a.items())))))
        print("changing_policy_changes_digest =", full_fingerprint(a) != full_fingerprint(dict(a, max_output_tokens=127)))
        return
    run = sample["runs"][args.run]
    rows = run["requests"]
    row = next((r for r in rows if r["id"] == args.request), None)
    if row is None:
        p.error("no such request in the selected run")
    if args.probe == "identity":
        for r in rows:
            if r["ok"]:
                identity(releases, r)
        print(f"recorded OK streams verified: {sum(r['ok'] for r in rows)}/{len(rows)}")
        other = "B" if row["release"] == "A" else "A"
        try:
            identity(releases, dict(row, fingerprint=releases[other]["fingerprint"]))
        except ValueError as e:
            print("counterexample: correct label + other digest -> REJECT:", e)
            return
        raise RuntimeError("wrong fingerprint accepted")
    for r in rows:
        if r["ok"]:
            replay(r, run["config"]["rps"])
    result = replay(row, run["config"]["rps"])
    print(f"{args.run} id={row['id']} release={row['release']} shape={row['shape']} output_tokens={row['output_tokens']}")
    for k, v in result.items():
        print(f"{k}={v:.3f}")


if __name__ == "__main__":
    main()
