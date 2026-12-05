"""Contrasts for lessons 07–10. Standard library only; no GPU or network."""
import argparse
import hashlib
import json
import math
import os
import tempfile
from pathlib import Path


def quantize():
    # Deliberately simple uniform grid, NOT a real 4-bit quantizer.
    q = lambda x: round(x / .5) * .5
    base, delta = .56, .21
    cases = {"reference": base + delta, "quant_base_plus_delta": q(base) + delta,
             "quant_merged_from_master": q(base + delta),
             "requant_merged_from_quant_base": q(q(base) + delta)}
    print(" ".join(f"{k}={v:.2f}" for k, v in cases.items()))
    assert [round(v, 2) for v in cases.values()] == [.77, .71, 1., .5]
    assert all(math.isfinite(v) for v in cases.values())  # Finite ≠ equivalent.


def backfill():
    start, reserved_at, safety = 0, 30, 5

    def eligible(job_bound, fits_domain, now=start):
        return fits_domain and now + job_bound + safety <= reserved_at

    candidates = [(20, True), (35, True), (20, False)]
    admissions = [eligible(t, fit) for t, fit in candidates]
    print("join_before_t30:", admissions)
    # When a bound was only an estimate, the reservation can still be violated.
    overrun_wait = max(0, (start + 43) - reserved_at)
    print(f"if_cards_reusable_at_t43: H_wait={overrun_wait}")
    assert admissions == [True, False, False] and overrun_wait == 13


def sha(data):
    return hashlib.sha256(data).hexdigest()


def commit_checkpoint():
    shards = ("s0", "s1")

    def stage(d, step, indices):
        d.mkdir(exist_ok=True)
        for i in indices:
            (d / shards[i]).write_bytes(f"{step}:rank={i}".encode())

    def publish(d, step):
        entries = {}
        for rank, name in enumerate(shards):
            data = (d / name).read_bytes()  # Missing file fails before publication.
            # Tiny fixture carries the producer's step and rank as its entire payload.
            if data != f"{step}:rank={rank}".encode():
                raise ValueError("wrong producer step or rank")
            entries[name] = sha(data)
        payload = json.dumps({"step": step, "shards": entries}, sort_keys=True).encode()
        final = d / "manifest.json"
        if final.exists():
            if final.read_bytes() != payload:
                raise ValueError("immutable manifest conflict")
            return "same-commit"
        temp = d / "manifest.prepared"
        temp.write_bytes(payload)
        os.replace(temp, final)  # Same local filesystem, one writer per attempt.
        return "published"

    def ready(d):
        try:
            m = json.loads((d / "manifest.json").read_bytes())
            return (m["step"] == int(d.name) and set(m["shards"]) == set(shards)
                    and all(sha((d / s).read_bytes()) == m["shards"][s] for s in shards))
        except (OSError, ValueError, KeyError):
            return False

    with tempfile.TemporaryDirectory() as temp:
        old, new = Path(temp) / "3", Path(temp) / "5"
        stage(old, 3, [0, 1])
        assert publish(old, 3) == "published"
        stage(new, 5, [0])
        try:
            publish(new, 5)
            raise AssertionError("missing shard accepted")
        except FileNotFoundError:
            pass
        latest = lambda: max(int(d.name) for d in (old, new) if ready(d))
        incomplete = latest()
        (new / "s1").write_bytes((old / "s1").read_bytes())
        try:
            publish(new, 5)
            raise AssertionError("stale shard accepted")
        except ValueError as exc:
            assert str(exc) == "wrong producer step or rank"
        assert latest() == 3 and not (new / "manifest.json").exists()
        print("precommit: stale rank-1 shard from step 3 -> REJECT")
        stage(new, 5, [1])
        assert publish(new, 5) == "published"
        duplicate = publish(new, 5)
        complete = latest()
        (new / "s0").write_bytes(b"damaged")  # Simulated post-commit corruption.
        corrupt = latest()
        print(f"incomplete->{incomplete} complete->{complete} duplicate={duplicate} corrupt->{corrupt}")
        assert (incomplete, complete, duplicate, corrupt) == (3, 5, "same-commit", 3)


def paired_gate():
    ids = tuple("abcdefghij")
    # Each row: correct response?, wall time in ms. None means client deadline expired.
    a = {i: (i not in "ef", 70) for i in ids}
    b = {i: ((True, 45) if i not in "hij" else (False, None)) for i in ids}
    deadline = 100
    def score(log):
        ontime_correct = {i for i, (correct, ms) in log.items() if correct and ms is not None and ms <= deadline}
        responses = [c for c, ms in log.values() if ms is not None]
        return ontime_correct, f"{sum(responses)}/{len(responses)}"
    assert set(a) == set(b) == set(ids)
    good_a, cond_a = score(a)
    good_b, cond_b = score(b)
    wins, losses = len(good_b - good_a), len(good_a - good_b)
    discordant = wins + losses
    # Exact two-sided conditional binomial (McNemar); didactic only, not a release rule.
    p = min(1, 2 * sum(math.comb(discordant, k) for k in range(min(wins, losses) + 1))
            / 2**discordant)
    critical = set("ij")
    def critical_gate(ontime_correct):
        return "PASS_CRITICAL_ONLY" if critical <= ontime_correct else "BLOCK"
    print(f"returned_only: A={cond_a} B={cond_b}; ontime_correct: A={len(good_a)}/{len(ids)} B={len(good_b)}/{len(ids)}")
    print(f"critical_ij: A={len(good_a & critical)}/{len(critical)} B={len(good_b & critical)}/{len(critical)}; "
          f"wins={wins} losses={losses} exact_p={p:.2f} gate={critical_gate(good_b)}")
    assert critical_gate(good_b) == "BLOCK" and critical_gate(good_a) == "PASS_CRITICAL_ONLY"
    assert (cond_a, cond_b, len(good_a), len(good_b), wins, losses, p) == ("8/10", "7/7", 8, 7, 2, 3, 1)


if __name__ == "__main__":
    cases = {"quantize": quantize, "backfill": backfill, "commit": commit_checkpoint, "paired": paired_gate}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=cases)
    cases[parser.parse_args().case]()
