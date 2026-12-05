"""One tiny real MLX LoRA training run and two restart paths; no model download."""
import math
import tempfile
from pathlib import Path

import mlx.core as mx


def main():
    # W0: out x in; A: rank x in; B: out x rank. Scale alpha/r = 1.
    base = mx.array([[1., 0., -1.], [0., 1., 1.]])
    base_before = base.tolist()
    xs = mx.array([[1., 2., 0.], [0., 1., 1.], [1., 0., -1.], [2., 1., 1.]])
    ys = mx.array([[0., 1.], [2., 0.], [0., 0.], [1., 2.]])

    def loss(a, b, x, y):
        return mx.mean(mx.square(x @ (base + b @ a).T - y))

    value_grad = mx.value_and_grad(loss, argnums=(0, 1))
    a = mx.array([[.1, -.2, .3]])
    b = mx.zeros((2, 1))
    state = dict(a=a, b=b, va=mx.zeros_like(a), vb=mx.zeros_like(b), cursor=0)
    _, (ga, gb) = value_grad(a, b, xs[0], ys[0])
    print(f"first gradient max: A={mx.max(mx.abs(ga)).item():.6f}, B={mx.max(mx.abs(gb)).item():.6f}")
    assert mx.max(mx.abs(ga)).item() == 0 < mx.max(mx.abs(gb)).item()

    def advance(s, stop):
        a, b, va, vb, cursor = (s[k] for k in ("a", "b", "va", "vb", "cursor"))
        while cursor < stop:
            i = cursor % len(xs)
            val, (ga, gb) = value_grad(a, b, xs[i], ys[i])
            va, vb = .8 * va + ga, .8 * vb + gb
            a, b = a - .04 * va, b - .04 * vb
            mx.eval(a, b, va, vb)
            assert math.isfinite(val.item())
            cursor += 1
        return dict(a=a, b=b, va=va, vb=vb, cursor=cursor)

    reference = advance(state, 8)
    mid = advance(state, 3)
    with tempfile.TemporaryDirectory() as tmp:
        path = str(Path(tmp) / "adapter-and-state.safetensors")
        mx.save_safetensors(path, {**mid, "cursor": mx.array([mid["cursor"]])})
        restored = mx.load(path)
        restored["cursor"] = restored["cursor"].item()
        full = advance(restored, 8)
        no_momentum = advance({**restored, "va": mx.zeros_like(a), "vb": mx.zeros_like(b)}, 8)

    def distance(other):
        return max(mx.max(mx.abs(reference[k] - other[k])).item() for k in ("a", "b"))

    good, bad = distance(full), distance(no_momentum)
    print(f"max parameter error at step 8: full_resume={good:.8f}, reset_momentum={bad:.8f}")
    assert good < 1e-6 < bad and base.tolist() == base_before
    print("base unchanged; checkpoint after step 3; identical batch order in both restarts")


if __name__ == "__main__":
    main()
