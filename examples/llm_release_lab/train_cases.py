"""Four small deterministic teaching experiments; stdlib only, no GPU or network."""
import argparse
from dataclasses import dataclass, replace


def adapter_lab():
    # One output dimension, two input dimensions, rank one, alpha/r = 1.
    def forward(w, vector):
        w0, w1 = w
        x0, x1 = vector
        return w0 * x0 + w1 * x1 + 3 * (x0 - x1)

    manifest = {"base": "base@r1", "tokenizer": "vocab@r1", "adapter": "adapter@r9"}
    actuals = [
        (manifest, (2, 1), (1, 0)),
        ({**manifest, "base": "base@r2"}, (4, 1), (1, 0)),
        ({**manifest, "tokenizer": "vocab@r2"}, (2, 1), (0, 1)),
    ]
    answers = []
    for actual, w, x in actuals:
        mismatch = [key for key, value in manifest.items() if actual[key] != value]
        number = forward(w, x)  # Educational counterfactual, NOT a served result.
        print(f"mismatch={','.join(mismatch) or '-'} simulated_output={number} "
              f"admission={'BLOCK' if mismatch else 'ACCEPT'}")
        answers.append((mismatch, number))
    assert answers == [([], 5), (["base"], 7), (["tokenizer"], -2)]


def queue_lab():
    # Minutes. One 16-card domain; L needs 4 for 90 min, H needs 16 for 60 min.
    low, arrival, high, save = 90, 30, 60, 2
    plans = {
        "run_now": (low, low),
        "reserve": (arrival, arrival + high + low),
        "suspend": (arrival + save, arrival + save + high + (low - arrival)),
    }
    for name, (h_start, l_finish) in plans.items():
        print(f"{name}: H_wait={h_start-arrival} H_finish={h_start+high} L_finish={l_finish}")
    assert [x[0] - arrival for x in plans.values()] == [60, 0, 2]
    print(f"if_H_never_arrives: run_now_L_finish={low} reservation_expires_L_finish={arrival + low}")
    free_by_domain = [8, 8]
    print(f"single_domain_16: total={sum(free_by_domain)} "
          f"fit={any(free >= 16 for free in free_by_domain)}")
    assert sum(free_by_domain) == 16 and max(free_by_domain) < 16


@dataclass(frozen=True)
class State:
    w: float = 0
    momentum: float = 0
    cursor: int = 0


def step(s, truth):
    velocity = 0.5 * s.momentum + (s.w - truth[s.cursor])
    return State(s.w - 0.25 * velocity, velocity, s.cursor + 1)


def checkpoint_lab():
    data = [1, -1, 2, 0, -2, 1]
    def run(state, limit):
        while state.cursor < limit:
            state = step(state, data)
        return state
    snap = run(State(), 3)
    baseline = run(State(), 6)
    candidates = [{"step": 5, "committed": False, "parts": {"w"}},
                  {"step": 3, "committed": True, "parts": {"w", "momentum", "cursor"}}]
    chosen = max(c["step"] for c in candidates if c["committed"]
                 and c["parts"] == {"w", "momentum", "cursor"})
    exact = run(snap, 6)
    wrong = run(replace(snap, momentum=0), 6)
    print(f"newest_complete_step={chosen} next_sample_index={snap.cursor}")
    for name, state in [("baseline", baseline), ("full_restore", exact), ("weights_only_with_cursor", wrong)]:
        print(f"{name}: w={state.w:.8f} matches_baseline={state == baseline}")
    assert chosen == snap.cursor and exact == baseline and wrong != baseline


def quality_gate_lab():
    gold = {k: v for k, v in zip("abcdefgh", ["ok", "ok", "ask", "ok", "ok", "ok", "ok", "deny"])}
    critical = {"h"}
    a = {**gold, "a": "wrong", "b": "wrong"}
    b = {**gold, "h": "ok"}
    for name, preds in [("A", a), ("B", b), ("B_fixed", gold)]:
        assert set(preds) == set(gold)
        wrong = {k for k in gold if preds[k] != gold[k]}
        gate = ("BLOCK" if wrong & critical else
                "INSUFFICIENT" if len(gold) < 100 else "CHECK_PERFORMANCE")
        print(f"{name}: exact={len(gold)-len(wrong)}/{len(gold)} "
              f"critical_fail={len(wrong & critical)} gate={gate}")
        if name == "B":
            regressions = [k for k in gold if a[k] == gold[k] and preds[k] != gold[k]]
            wins = [k for k in gold if a[k] != gold[k] and preds[k] == gold[k]]
            print(f"paired_A_to_B: wins={','.join(wins)} regressions={','.join(regressions)}")
            assert gate == "BLOCK" and regressions == ["h"] and wins == ["a", "b"]
        else:
            assert gate == "INSUFFICIENT"


if __name__ == "__main__":
    labs = {"adapter": adapter_lab, "queue": queue_lab, "checkpoint": checkpoint_lab,
            "gate": quality_gate_lab}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=labs)
    labs[parser.parse_args().case]()
