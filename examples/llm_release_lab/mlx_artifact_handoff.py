"""Train a tiny adapter, export from a checkpoint, and load in a fresh MLX process.

The input to the serving worker is a release directory + an expected manifest
digest; the training checkpoint, labels and optimizer are not worker inputs.
This is a local teaching example with two features, not a language model.
"""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

import mlx.core as mx


def digest(data):
    return sha256(data).hexdigest()


def predict(w, a, b, x):
    return x @ (w + b @ a).T


def train_and_export(tmp, folder):
    w = mx.eye(2)
    x = mx.array([[1., 0.], [-1., 0.], [0., 1.], [0., -1.]])
    y = mx.array([[2., 0.], [-2., 0.], [0., 1.], [0., -1.]])
    a, b = mx.array([[1., 0.]]), mx.zeros((2, 1))
    va, vb = mx.zeros_like(a), mx.zeros_like(b)
    grad = mx.grad(lambda a, b: mx.mean((predict(w, a, b, x) - y) ** 2), argnums=(0, 1))
    for _ in range(30):
        da, db = grad(a, b)
        va, vb = .5 * va + da, .5 * vb + db
        a, b = a - .1 * va, b - .1 * vb
        mx.eval(a, b, va, vb)
    ckpt = tmp / "checkpoint.safetensors"
    mx.save_safetensors(ckpt, {"a": a, "b": b, "va": va, "vb": vb, "step": mx.array([30])})
    # Reload from the actual training output, not variables from the training loop.
    state = mx.load(ckpt)
    assert state["step"].item() == 30 and set(state) == {"a", "b", "va", "vb", "step"}
    mx.save_safetensors(folder / "base.safetensors", {"w": w})
    mx.save_safetensors(folder / "adapter.safetensors", {k: state[k] for k in ("a", "b")})
    files = {p.name: digest(p.read_bytes()) for p in folder.glob("*.safetensors")}
    spec = {"format": "linear-lora-fp32-r1-v1", "files": files}
    body = json.dumps(spec, sort_keys=True, separators=(",", ":")).encode()
    (folder / "manifest.json").write_bytes(body)
    return digest(body)


def worker(folder, approved):
    body = (folder / "manifest.json").read_bytes()
    if digest(body) != approved:
        raise ValueError("unapproved manifest")
    spec = json.loads(body)
    shapes = {"base.safetensors": {"w": (2, 2)}, "adapter.safetensors": {"a": (1, 2), "b": (2, 1)}}
    if spec["format"] != "linear-lora-fp32-r1-v1" or set(spec["files"]) != set(shapes):
        raise ValueError("unsupported contract")
    params = {}
    for name, wanted in shapes.items():
        data = (folder / name).read_bytes()
        if digest(data) != spec["files"][name]:
            raise ValueError("file digest mismatch: " + name)
        values = mx.load(BytesIO(data), format="safetensors")
        if (set(values) != set(wanted) or
                any(tuple(values[k].shape) != s or values[k].dtype != mx.float32 for k, s in wanted.items())):
            raise ValueError("tensor contract mismatch: " + name)
        params.update(values)
    # Shape/dtype and byte identity do not validate semantics. Use held-out inputs.
    xs = mx.array([[1.5, .25], [-.75, 1.25]])
    expected = mx.array([[3., .25], [-1.5, 1.25]])
    baseline_error = mx.max(mx.abs(xs @ params["w"].T - expected)).item()
    err = mx.max(mx.abs(predict(params["w"], params["a"], params["b"], xs) - expected)).item()
    if not (err < .02 and err < baseline_error):
        raise ValueError("failed numerical smoke test")
    print(f"fresh worker: matched identity and tensors; base_error={baseline_error:.6f} adapter_error={err:.6f}")


def launch(folder, approved):
    return subprocess.run([sys.executable, __file__, "--worker", str(folder), approved],
                          text=True, capture_output=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--worker", nargs=2, metavar=("DIR", "APPROVED_MANIFEST"))
    args = p.parse_args()
    if args.worker:
        try:
            worker(Path(args.worker[0]), args.worker[1])
        except ValueError as exc:
            p.exit(2, str(exc) + "\n")
        return
    with TemporaryDirectory() as scratch:
        tmp = Path(scratch)
        folder = tmp / "release"
        folder.mkdir()
        approved = train_and_export(tmp, folder)
        good = launch(folder, approved)
        if good.returncode:
            raise RuntimeError(good.stderr)
        print(good.stdout.strip())
        # Same keys, rank, dtype and multiplicative shape; wrong bytes under same file name.
        mx.save_safetensors(folder / "adapter.safetensors", {"a": mx.ones((1, 2)), "b": mx.zeros((2, 1))})
        rejected = launch(folder, approved)
        assert rejected.returncode == 2 and "file digest mismatch: adapter.safetensors" in rejected.stderr
        print("changed adapter bytes + old approval -> REJECT")
        # Same incorrect adapter, this time honestly re-exported as a new candidate.
        # A valid identity and matching shapes still say nothing about its behavior.
        spec = json.loads((folder / "manifest.json").read_bytes())
        spec["files"]["adapter.safetensors"] = digest((folder / "adapter.safetensors").read_bytes())
        new_body = json.dumps(spec, sort_keys=True, separators=(",", ":")).encode()
        (folder / "manifest.json").write_bytes(new_body)
        broken = launch(folder, digest(new_body))
        assert broken.returncode == 2 and "failed numerical smoke test" in broken.stderr
        print("same bad adapter + matching new identity -> REJECT on golden output")


if __name__ == "__main__":
    main()
