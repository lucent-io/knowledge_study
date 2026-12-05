"""A deterministic release-control lab, not an LLM, GPU scheduler or live cluster."""
import argparse
from copy import deepcopy
from dataclasses import asdict, dataclass, replace
import hashlib
import json


def digest(value):
    payload = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    return hashlib.sha256(payload).hexdigest()


@dataclass(frozen=True)
class Example:
    id: str
    family: str  # curated near-duplicate group, not inferred by simple string matching
    doc: str
    asks_date: bool
    expected: str  # independent human-authored label; never passed into prediction
    critical: bool = False


FACTS = {
    "returns": ("可退", "05-01"), "parking": ("可减免", "06-01"),
    "tax": ("需登记", "07-01"), "transfer": ("需确认", "08-01"),
    "invoice": ("可补开", "09-01"), "delivery": ("可预约", "10-01"),
    "exchange": ("可换", "11-01"), "pickup": ("可自取", "12-01"),
}
CASE = Example("case-17", "return-policy", "returns", True, "可退｜05-01", True)
TRAIN = (Example("t1", "parking-policy", "parking", True, "可减免｜06-01"),
         Example("t2", "tax-policy", "tax", True, "需登记｜07-01"),
         Example("t3", "transfer-policy", "transfer", False, "需确认"))
HOLDOUT = (Example("h1", "invoice-policy", "invoice", True, "可补开｜09-01", True),
           Example("h2", "delivery-policy", "delivery", True, "可预约｜10-01", True),
           Example("h3", "exchange-policy", "exchange", False, "可换"),
           Example("h4", "pickup-policy", "pickup", False, "可自取"))
RUBRIC = {"version": "rule-v1", "mode": "exact", "deadline_ms": 100, "critical_misses_allowed": 0}
MODES = ("pass", "thin", "leak", "incomplete", "stale-gate", "rollback", "wrong-evidence")
MIN_WINDOW_B, MIN_PER_SLICE, REQUIRED_MATURE_WINDOWS = 4, 2, 2  # teaching policy, not a confidence bound


def dataset(name, rows):
    return {"name": name, "digest": digest([asdict(e) for e in rows])}


def validate_splits(train, holdout, diagnostic=(CASE,)):
    seen_ids, seen_families = set(), set()
    for split in (diagnostic, train, holdout):
        ids, families = {r.id for r in split}, {r.family for r in split}
        if not split or len(ids) != len(split) or seen_ids & ids or seen_families & families:
            raise ValueError("empty split, repeated id or overlapping question family")
        seen_ids.update(ids)
        seen_families.update(families)


def make_checkpoint(run, rows):
    # A toy supervised counting rule, intentionally not LoRA or gradient descent.
    if run["training"] != dataset(run["training"]["name"], rows):
        raise ValueError("actual training rows differ from the run's frozen data digest")
    votes = [e.expected == "｜".join(FACTS[e.doc]) for e in rows if e.asks_date]
    shards = {name: {"run": run, "step": 120, "name": name, "state": state}
              for name, state in (("adapter", {"include_date": sum(votes) * 2 > len(votes)}),
                                  ("trainer", {"examples": len(rows), "positive_votes": sum(votes)}))}
    manifest = {"run": run, "step": 120, "shards": {k: digest(v) for k, v in shards.items()}}
    return manifest, shards


def recover(manifest, shards, run):
    names = {"adapter", "trainer"}
    if (manifest["run"] != run or manifest["step"] != 120 or set(manifest["shards"]) != names
            or set(shards) != names):
        raise ValueError("wrong run, step or incomplete checkpoint")
    for k, row in shards.items():
        if ((row["run"], row["step"], row["name"]) != (run, 120, k)
                or digest(row) != manifest["shards"][k]):
            raise ValueError("stale or altered checkpoint shard")
    return deepcopy(shards["adapter"]["state"])


def release(adapter, config, facts=None):
    snapshot = deepcopy(FACTS if facts is None else facts)
    return {"base": digest({"family": "teaching-rule-engine", "revision": 1}),
            "adapter": deepcopy(adapter), "config": deepcopy(config), "knowledge": snapshot}


def predict(version, key, asks_date):
    action, date = version["knowledge"][key]  # the exact snapshot covered by digest(version)
    if version["adapter"]["include_date"] and asks_date:
        return version["config"]["separator"].join((action, date))
    return action


def batch(version, rows, latency_ms):
    return {q.id: {"actual": digest(version), "answer": predict(version, q.doc, q.asks_date),
                   "ms": latency_ms} for q in rows}


def inspect_window(rows, observations, version, rubric):
    unique = {r.id for r in rows}
    if rubric["mode"] != "exact" or not rows or len(unique) != len(rows) or set(observations) != unique:
        raise ValueError("unsupported grading rule, empty or unpaired observations")
    good, critical_bad = [], []
    for e in rows:
        result = observations[e.id]
        if result["actual"] != digest(version):
            raise ValueError("observed release differs from evaluated release")
        ms = result["ms"]
        ok = (ms is not None and 0 <= ms <= rubric["deadline_ms"] and result["answer"] == e.expected)
        if ok:
            good.append(e.id)
        elif e.critical:
            critical_bad.append(e.id)
    return {"n": len(rows), "good": good, "critical_bad": critical_bad}


def evaluate(a, b, rows, rubric, obs_a, obs_b):
    scr_a, scr_b = [inspect_window(rows, obs, v, rubric) for v, obs in ((a, obs_a), (b, obs_b))]
    old, new = set(scr_a["good"]), set(scr_b["good"])
    return {"baseline": digest(a), "candidate": digest(b), "holdout": dataset("holdout-v2", rows),
            "rubric": digest(rubric), "n": len(rows), "a_good": len(old), "b_good": len(new),
            "wins": sorted(new-old), "losses": sorted(old-new), "critical_bad": scr_b["critical_bad"],
            "allow": len(scr_b["critical_bad"]) <= rubric["critical_misses_allowed"] and len(new) >= len(old)}


def admits(report, a, b, held, rubric):
    # Report is assumed to come from the trusted local evaluator, not the candidate.
    return (report["allow"] and report["baseline"] == digest(a) and report["candidate"] == digest(b)
            and report["holdout"] == held and report["rubric"] == digest(rubric))


def live_traffic(window):
    n = 10 if window == 0 else 40
    # Gold is a separate fixture, not generated by asking the candidate for its answer.
    labels = (("returns", "可退", "05-01"), ("parking", "可减免", "06-01"),
              ("tax", "需登记", "07-01"), ("transfer", "需确认", "08-01"))
    rows = []
    for i in range(n):
        ask = i % 2 == 0
        key, action, date = labels[(i // 2 + window) % len(labels)]
        id_ = f"live-{i}" if window == 0 else f"window-{window}-{i}"
        rows.append(Example(id_, key+"-live", key, ask, f"{action}｜{date}" if ask else action, ask))
    if window == 0:
        b_ids = {rows[0].id}
    else:
        # Deterministic quotas within each question slice; not a randomized A/B test.
        b_ids = {e.id for asks in (True, False) for e in
                 sorted((r for r in rows if r.asks_date == asks), key=lambda r: digest(r.id))[:2]}
    return [e for e in rows if e.id not in b_ids], [e for e in rows if e.id in b_ids]


def window_status(rows, checked):
    counts = {"asks_date": sum(e.asks_date for e in rows), "no_date": sum(not e.asks_date for e in rows)}
    invalid = len(checked["good"]) != checked["n"] or bool(checked["critical_bad"])
    if invalid:  # any deadline or quality miss violates this deliberately strict teaching policy
        return "FAIL", counts
    mature = checked["n"] >= MIN_WINDOW_B and min(counts.values()) >= MIN_PER_SLICE
    return ("MATURE" if mature else "INSUFFICIENT"), counts


def run(mode):
    if mode not in MODES:
        raise ValueError(mode)
    held = dataset("holdout-v2", HOLDOUT)
    trail = []
    def record(stage, decision, **evidence):
        trail.append({"stage": stage, "decision": decision, "evidence": evidence})

    def end(outcome, route="A", feedback=None):
        return {"mode": mode, "events": trail, "outcome": outcome, "route": route,
                "feedback": feedback, "holdout_unchanged": dataset("holdout-v2", HOLDOUT) == held}

    config = {"separator": "｜", "template": "rule-v1"}
    a = release({"include_date": False}, config)
    source = CASE.doc if mode != "wrong-evidence" else "parking"
    answer = predict(a, source, CASE.asks_date)
    record("diagnose", "compare trace", case=CASE.id, served=digest(a), knowledge_digest=digest(a["knowledge"]), expected_doc=CASE.doc,
           retrieved_doc=source, answer=answer, expected=CASE.expected)
    if source != CASE.doc:
        return end("REPAIR_RETRIEVAL", feedback={"case": CASE.id, "owner": "retrieval"})
    if answer == CASE.expected:
        return end("NO_REPRODUCTION", feedback={"case": CASE.id, "owner": "trace replay"})
    rows = TRAIN if mode != "leak" else TRAIN + (replace(HOLDOUT[0], id="paraphrase-99"),)
    try:
        validate_splits(rows, HOLDOUT)
    except ValueError as exc:
        record("data", "reject", reason=str(exc))
        return end("BLOCKED_DATA")
    train = dataset("data-v3", rows)
    job = {"id": "run-17", "training": train, "base": a["base"]}
    record("data", "freeze", train=train, holdout=held, diagnostic=CASE.id)
    manifest, shards = make_checkpoint(job, rows)
    if mode == "incomplete":
        del shards["trainer"]
    try:
        adapter = recover(manifest, shards, job)
    except ValueError as exc:
        record("checkpoint", "reject", reason=str(exc), available=sorted(shards))
        return end("BLOCKED_CHECKPOINT")
    b = release(adapter, config)
    regression_ok = predict(b, CASE.doc, CASE.asks_date) == CASE.expected
    record("export", "bind", run=job["id"], checkpoint="ckpt-120", checkpoint_digest=digest(manifest),
           candidate=digest(b), regression=regression_ok)
    if not regression_ok:
        record("regression", "reject", case=CASE.id)
        return end("BLOCKED_GATE")
    report = evaluate(a, b, HOLDOUT, RUBRIC, batch(a, HOLDOUT, 40), batch(b, HOLDOUT, 45))
    record("evaluate", "scored", **report)
    if mode == "stale-gate":
        b = release(adapter, {**config, "separator": "/"})  # a new serving artifact under the same alias B
    if not admits(report, a, b, held, RUBRIC):
        record("admission", "reject", approved=report["candidate"], requested=digest(b))
        return end("BLOCKED_GATE")
    record("admission", "canary", candidate=digest(b), fraction="1/10")
    # Ten synthetic *new requests*, not a reused holdout row. Exactly one routed to B
    # by deterministic bucket assignment. One additional B stream spans the decision.
    bindings = {"stream-already-open": digest(b)}
    consecutively_mature = 0
    for window in range(1 if mode in ("thin", "rollback") else 3):
        a_rows, b_rows = live_traffic(window)
        live_b = batch(b, b_rows, 140 if mode == "rollback" else 45)
        checked = inspect_window(b_rows, live_b, b, RUBRIC)
        decision, counts = window_status(b_rows, checked)
        consecutively_mature = consecutively_mature + 1 if decision == "MATURE" else 0
        record("observe", decision, window=window, offered=len(a_rows)+len(b_rows),
               routed_a=len(a_rows), routed_b=len(b_rows), b_slices=counts,
               a_window=inspect_window(a_rows, batch(a, a_rows, 40), a, RUBRIC),
               b_window=checked, deadline_ms=RUBRIC["deadline_ms"], mature_in_a_row=consecutively_mature)
        if decision == "FAIL":
            break
    if decision == "FAIL":
        # A has explicitly reserved headroom for all new requests in this drill.
        record("route", "A for new", assumed_old_capacity="sufficient", new_target=digest(a),
               b_inflight=len(bindings))
        owner = bindings.pop("stream-already-open")  # already-open stream completes on its bound release
        record("drain", "retire B", last_finished_on=owner, b_inflight=len(bindings))
        bad = next(e.id for e in b_rows if e.id not in checked["good"])
        card = {"case": bad, "release": digest(b), "ms": live_b[bad]["ms"],
                "hypothesis": "deadline miss; measure queue vs generation",
                "use": "diagnostic-only; curate a new split, do not append to holdout-v2"}
        record("feedback", "open next case", **card)
        return end("ROLLED_BACK", feedback=card)
    if consecutively_mature < REQUIRED_MATURE_WINDOWS:
        record("route", "keep canary", required_mature=REQUIRED_MATURE_WINDOWS, actual=consecutively_mature)
        return end("CONTINUE_CANARY", "CANARY")
    record("route", "B for new", evidence="two mature synthetic windows; no production confidence bound")
    return end("SIMULATED_PROMOTION", "B")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("mode", choices=MODES)
    cli.add_argument("--json", action="store_true")
    args = cli.parse_args()
    result = run(args.mode)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        for ev in result["events"]:
            print(f"{ev['stage']} | {ev['decision']} | {json.dumps(ev['evidence'], ensure_ascii=False)}")
        print(f"outcome={result['outcome']} route={result['route']} "
              f"holdout_unchanged={str(result['holdout_unchanged']).lower()}")
