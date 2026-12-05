"""Small offline experiments for chapters 03–06. No model or network required."""
import argparse
import copy
import hashlib
import json
import math


def fingerprint(data):
    payload = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(payload.encode()).hexdigest()[:16]


def manifests():
    # All identifiers here describe a toy release, not a deployable Hub revision.
    base = {"weights": "weights-01", "tokenizer": "tok-01", "template": "chat-01",
            "engine": "engine-01", "adapter": None, "decode": {"max_tokens": 32}}
    candidate = copy.deepcopy(base)
    candidate["template"] = "chat-02"
    reordered = dict(reversed(list(base.items())))
    assert fingerprint(base) == fingerprint(reordered) != fingerprint(candidate)
    print(f"A={fingerprint(base)} B={fingerprint(candidate)} changed=template weights_unchanged=True")
    print("same manifest in different field order:", fingerprint(base) == fingerprint(reordered))


def stages():
    # Milliseconds, same monotonic client clock. Server queue is an independent duration.
    for name, sent, arrivals, server_queue in [
        ("baseline", 0, [100, 120, 140, 160], 10),
        ("queued", 0, [300, 320, 340, 360], 210),
        ("slow_decode", 0, [100, 180, 260, 340], 10),
    ]:
        gaps = [y - x for x, y in zip(arrivals, arrivals[1:])]
        print(f"{name}: TTFT={arrivals[0]-sent} ms, gaps={gaps} ms, "
              f"TPOT={sum(gaps)/len(gaps):.0f} ms, server_queue={server_queue} ms")


def kv(tokens, streams, bits):
    if min(tokens, streams, bits) < 1:
        raise ValueError("tokens, streams and bits must be positive")
    # 36 layers; 8 KV heads (not the 32 query heads); 128 dimensions.
    bytes_per_token = 2 * 36 * 8 * 128 * bits / 8
    gib = bytes_per_token * tokens * streams / 2**30
    print(f"per-token={bytes_per_token/1024:.1f} KiB; tokens/stream={tokens}; "
          f"streams={streams}; KV-only={gib:.4f} GiB")


def rollback():
    offered = 100
    capacity_per_warm_replica = 40  # synthetic sustainable requests/s at the given SLO
    need = math.ceil(offered / capacity_per_warm_replica)
    def move(route, target, ready):
        ok = ready >= need
        current = target if ok else route
        print(f"request {route}->{target}, target_ready={ready}/{need}: "
              f"{'allow' if ok else 'hold'}; route={current}")
        return current
    route = move("A", "B", 0)
    assert route == "A"                  # candidate fails preflight
    route = move(route, "B", 3)
    assert route == "B"
    route = move(route, "A", 1)
    assert route == "B"                  # old release exists but lacks warm capacity
    route = move(route, "A", 3)
    assert route == "A"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("topic", choices=("manifest", "stages", "kv", "rollback"))
    parser.add_argument("--tokens", type=int, default=2048)
    parser.add_argument("--streams", type=int, default=4)
    parser.add_argument("--bits", type=int, default=16)
    args = parser.parse_args()
    if args.topic == "kv":
        kv(args.tokens, args.streams, args.bits)
    else:
        {"manifest": manifests, "stages": stages, "rollback": rollback}[args.topic]()
