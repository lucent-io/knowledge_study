"""Replay a sampled request; calculate illustrative KV-page and rollout bounds. No model needed."""
import argparse
import json
import math
from pathlib import Path


SAMPLE = Path(__file__).resolve().parent / "results" / "sample-macos-mlx.json"
GOLD_CONFIG = {"num_hidden_layers": 36, "num_attention_heads": 32,
               "num_key_value_heads": 8, "head_dim": 128}


def timing(sample=SAMPLE):
    rows = json.loads(Path(sample).read_text())["runs"]["burst"]["requests"]
    row = next(r for r in rows if r["id"] == 0 and r["ok"])
    # Each duration was computed on its own host. No subtraction of absolute clocks.
    return {k: round(v, 3) for k, v in {
        "queue_ms": row["queue_ms"],
        "worker_to_first_ms": row["server_first_token_ms"] - row["queue_ms"],
        "client_ttft_ms": row["ttft_ms"],
        "outside_server_interval_ms": row["ttft_ms"] - row["server_first_token_ms"],
        "mean_gap_ms": sum(row["itl_ms"]) / len(row["itl_ms"])
    }.items()}


def pages(lengths, common, block, config=GOLD_CONFIG, bytes_per_element=2):
    """Equal-prefix fan-out, full-block reuse only. Does not model any actual allocator."""
    if (not lengths or min(lengths) <= 0 or not 0 <= common <= min(lengths)
            or block <= 0 or bytes_per_element <= 0):
        raise ValueError("need positive lengths, page size, element width and a valid common prefix")
    per_token = (2 * config["num_hidden_layers"] * config["num_key_value_heads"]
                 * config["head_dim"] * bytes_per_element)
    if per_token <= 0:
        raise ValueError("invalid model dimensions")
    unshared = sum((n + block - 1) // block for n in lengths)
    shared = common // block
    physical = unshared - shared * (len(lengths) - 1)
    return {"kv_bytes_per_token": per_token, "pages_without_reuse": unshared,
            "shareable_prefix_pages": shared, "pages_after_reuse": physical,
            "tail_padding_slots": unshared * block - sum(lengths),
            "physical_MiB": physical * block * per_token / (2**20)}


def rollback(warm_replicas, capacity=40, reserve=0.2, already_committed=0,
             traffic=((80, 1), (10, 4))):
    """Steady-state work/s bound. A fraction applies equally to all traffic classes."""
    if (warm_replicas < 0 or capacity <= 0 or not 0 <= reserve < 1 or already_committed < 0
            or not traffic or any(rate < 0 or cost <= 0 for rate, cost in traffic)):
        raise ValueError("invalid capacity or traffic parameters")
    offered = sum(rate * cost for rate, cost in traffic)
    safe = warm_replicas * capacity * (1 - reserve)
    left = max(0, safe - already_committed)
    return {"offered_work_per_s": offered, "safe_work_per_s": safe,
            "remaining_work_per_s": left, "max_fraction_of_offered": min(1, left/offered) if offered else 1,
            "min_warm_for_all": math.ceil((offered + already_committed) / (capacity * (1-reserve)))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="case", required=True)
    t = subs.add_parser("timing")
    t.add_argument("--sample", type=Path, default=SAMPLE)
    p = subs.add_parser("pages")
    p.add_argument("--lengths", nargs="+", type=int, default=[33, 35])
    p.add_argument("--common", type=int, default=20)
    p.add_argument("--block", type=int, default=16)
    p.add_argument("--config", type=Path, help="Read model shape from a local Qwen-style config.json")
    b = subs.add_parser("rollback")
    b.add_argument("--warm", type=int, default=2)
    b.add_argument("--committed", type=float, default=0, help="other existing work units/s")
    args = parser.parse_args()
    if args.case == "timing":
        result = timing(args.sample)
    elif args.case == "pages":
        cfg = json.loads(args.config.read_text()) if args.config else GOLD_CONFIG
        result = pages(args.lengths, args.common, args.block, cfg)
        result["shape"] = {k: cfg[k] for k in GOLD_CONFIG}
    else:
        result = rollback(args.warm, already_committed=args.committed)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
