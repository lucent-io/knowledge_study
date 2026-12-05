"""Two configuration releases over one offline MLX model. Local learning lab only."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.metadata import version
import json
from pathlib import Path
from queue import SimpleQueue
import threading
from time import perf_counter

MODEL_ID = "mlx-community/Qwen3-4B-Instruct-2507-4bit"
REVISION = "50d427756c6b1b2fe0c0a10f67fbda1fc8e82c1b"
SYSTEM = "You are a concise and helpful assistant."


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8")


def artifact_id(path):
    """Hash actual file bytes once at startup; do not trust folder or model names."""
    weights = sorted(path.glob("*.safetensors"))
    if not weights or not (path / "config.json").is_file() or not (path / "tokenizer.json").is_file():
        raise ValueError("incomplete model: need config.json, tokenizer.json and *.safetensors")
    digest = sha256()
    for item in sorted(set(weights + list(path.glob("*.json")) + list(path.glob("*.jinja")) +
                           list(path.glob("*.txt")) + list(path.glob("*.model")))):
        h = sha256()
        with item.open("rb") as f:
            for chunk in iter(lambda: f.read(4 * 1024 * 1024), b""):
                h.update(chunk)
        digest.update(item.name.encode() + b"\0" + h.digest())
    return digest.hexdigest()


class Engine:
    def __init__(self, model_dir, b_limit, candidate_dir=None):
        # The actual MLX objects are created and used on exactly one worker thread.
        from mlx_lm import load, stream_generate
        from mlx_lm.sample_utils import make_sampler

        self.stream, self.greedy = stream_generate, make_sampler(temp=0)
        self.releases, self.rejected, self.backends = {}, {}, {}
        loaded = {}
        for key, limit in [("A", 128), ("B", b_limit)]:
            path = (candidate_dir if key == "B" and candidate_dir is not None else model_dir).resolve()
            try:
                if not (1 <= limit <= 128):
                    raise ValueError("max_output_tokens outside [1,128]")
                if path not in loaded:
                    digest = artifact_id(path)
                    loaded[path] = (digest, *load(str(path)))
                digest, model, tokenizer = loaded[path]
                ids = self.tokens(tokenizer, "Reply OK.")
                # Readiness includes actual inference, not just an allocated HTTP port.
                last = list(self.stream(model, tokenizer, ids, max_tokens=1, sampler=self.greedy))
                if not last or last[-1].generation_tokens != 1:
                    raise RuntimeError("model warm-up failed")
            except Exception as exc:
                if key == "A":  # no known-good baseline: never advertise a ready service
                    raise
                self.rejected[key] = str(exc)
                continue
            self.backends[key] = (model, tokenizer)
            spec = {"release": key, "weights_and_tokenizer_sha256": digest, "system_prompt": SYSTEM,
                    "sampler": "greedy", "max_output_tokens": limit, "input_limit_tokens": 4096,
                    "runtime": {k: version(k) for k in ("mlx", "mlx-lm", "transformers")}}
            self.releases[key] = dict(spec, fingerprint=sha256(encoded(spec)).hexdigest())

    @staticmethod
    def tokens(tokenizer, prompt):
        return tokenizer.apply_chat_template(
            [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}],
            tokenize=True, add_generation_prompt=True, return_dict=False)

    def run(self, spec, prompt, cap, submitted, events, cancelled):
        try:
            start = perf_counter()
            if cancelled.is_set():
                return
            model, tokenizer = self.backends[spec["release"]]
            ids = self.tokens(tokenizer, prompt)
            if len(ids) > spec["input_limit_tokens"]:
                events.put({"type": "error", "error": "input exceeds 4096 tokens"})
                return
            ident = {"release": spec["release"], "fingerprint": spec["fingerprint"]}
            events.put({"type": "meta", **ident})
            first = None
            for step in self.stream(model, tokenizer, ids, max_tokens=cap, sampler=self.greedy):
                now = perf_counter()
                if cancelled.is_set():
                    return
                if first is None:
                    first = now
                events.put({"type": "token", "text": step.text})
            events.put({"type": "done", **ident, "prompt_tokens": int(step.prompt_tokens),
                        "completion_tokens": int(step.generation_tokens), "finish_reason": step.finish_reason,
                        "queue_ms": (start - submitted) * 1000,
                        "first_token_ms": (first - submitted) * 1000})
        except Exception as exc:
            events.put({"type": "error", "error": str(exc)})
        finally:
            events.put(None)


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, payload):
        body = encoded(payload)
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/healthz":
            self.reply(200, {"ready": True, "backend": "mlx", "default": self.server.default})
        elif self.path == "/releases":
            self.reply(200, {"releases": self.server.engine.releases,
                             "rejected": self.server.engine.rejected, "default": self.server.default})
        else:
            self.reply(404, {"error": "unknown route"})

    def do_POST(self):
        if self.path not in {"/generate", "/default"}:
            return self.reply(404, {"error": "unknown route"})
        if self.headers.get_content_type() != "application/json" or self.headers.get("Origin"):
            return self.reply(415, {"error": "local application/json clients only"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 65536:
                raise ValueError("expected 1..65536 bytes")
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                raise ValueError("expected object")
        except (ValueError, UnicodeError) as exc:
            return self.reply(400, {"error": str(exc)})
        key = body.get("release", self.server.default if self.path == "/generate" else None)
        if not isinstance(key, str) or key not in self.server.engine.releases:
            return self.reply(404, {"error": "unknown or rejected release"})
        spec = self.server.engine.releases[key]
        if self.path == "/default":
            self.server.default = key  # new requests only; in-flight requests hold spec
            return self.reply(200, {"default": key, "fingerprint": spec["fingerprint"]})
        cap = body.get("max_tokens", 16)
        prompt = body.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip() or type(cap) is not int or not 1 <= cap <= spec["max_output_tokens"]:
            return self.reply(400, {"error": f"need nonempty prompt and max_tokens in [1,{spec['max_output_tokens']}]"})
        if not self.server.slots.acquire(blocking=False):
            return self.reply(429, {"error": "admission limit reached"})
        q = SimpleQueue()  # bounded indirectly: at most max_output_tokens+3 items per request
        cancel = threading.Event()
        future = self.server.pool.submit(self.server.engine.run, spec, prompt, cap, perf_counter(), q, cancel)
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.end_headers()
            while (event := q.get()) is not None:
                self.wfile.write(encoded(event) + b"\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        finally:
            cancel.set()
            # Release admission only after a scheduled job actually stops.
            future.add_done_callback(lambda _f: self.server.slots.release())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18765)
    parser.add_argument("--model-dir", type=Path, help="local MLX model snapshot (default: offline cached Qwen)")
    parser.add_argument("--candidate-model-dir", type=Path, help="optional separate local MLX checkpoint for B")
    parser.add_argument("--candidate-max", type=int, default=96, help="use 0 for candidate rejection drill")
    args = parser.parse_args()
    if args.model_dir is None:
        from huggingface_hub import snapshot_download
        try:
            args.model_dir = Path(snapshot_download(MODEL_ID, revision=REVISION, local_files_only=True))
        except Exception as exc:
            parser.exit(2, f"No offline {MODEL_ID}@{REVISION}: {exc}\nSee chapter 01 for explicit download.\n")
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        with ThreadPoolExecutor(max_workers=1, thread_name_prefix="inference") as pool:
            server.pool = pool
            server.slots = threading.BoundedSemaphore(16)
            server.default = "A"
            server.engine = pool.submit(Engine, args.model_dir, args.candidate_max, args.candidate_model_dir).result()
            print(f"READY http://127.0.0.1:{args.port} releases={list(server.engine.releases)}", flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == "__main__":
    main()
