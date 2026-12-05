"""A synthetic rollout: aggregate mix reversal and immature feedback, no model needed."""
from dataclasses import dataclass
from fractions import Fraction


@dataclass(frozen=True)
class Exposure:
    eid: str
    release: str
    length: str
    good: bool
    label_minute: int


def make_window():
    # Tuple = release, input class, offered, good. All exposures occur at t=0.
    rows = []
    for ver, length, n, good in (("A", "short", 10, 9), ("A", "long", 80, 56),
                                 ("B", "short", 80, 64), ("B", "long", 10, 6)):
        for i in range(n):
            late = ver == "B" and length == "short" and i < 12
            rows.append(Exposure(f"{ver}-{length}-{i}", ver, length, i < good, 15 if late else 2))
    return rows


def bounds(rows, at):
    if not rows or len({r.eid for r in rows}) != len(rows):
        raise ValueError("need nonempty, unique exposures")
    known_good = sum(r.good for r in rows if r.label_minute <= at)
    pending = sum(r.label_minute > at for r in rows)
    return Fraction(known_good, len(rows)), Fraction(known_good + pending, len(rows)), pending


def compare(rows, at):
    bounds(rows, at)  # includes a cross-release identity check
    result = {}
    for ver in ("A", "B"):
        arm = [r for r in rows if r.release == ver]
        lo, hi, pending = bounds(arm, at)
        fixed_mix = [bounds([r for r in arm if r.length == kind], at) for kind in ("short", "long")]
        result[ver] = (lo, hi, pending, sum(b[0] for b in fixed_mix) / 2,
                       sum(b[1] for b in fixed_mix) / 2)
    return result


def main():
    rows = make_window()
    for minute in (5, 15):
        for ver, (lo, hi, pending, mix_lo, mix_hi) in compare(rows, minute).items():
            print(f"t={minute:2} {ver}: pending={pending:2}  pooled=[{float(lo):.1%},{float(hi):.1%}]"
                  f"  equal_mix=[{float(mix_lo):.1%},{float(mix_hi):.1%}]")


if __name__ == "__main__":
    main()
