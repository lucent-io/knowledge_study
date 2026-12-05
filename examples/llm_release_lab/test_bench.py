"""Check measurement semantics without weights; this is not an inference test."""
import contextlib
import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

import bench


@contextlib.contextmanager
def fixture(mode):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            release = data["release"]
            self.send_response(503 if mode=="503" else 200)
            self.end_headers()
            if mode=="503":
                self.wfile.write(b"overloaded")
                return
            events = [{"type":"meta","release":release,"fingerprint":"demo-"+release},
                      {"type":"token","text":""},{"type":"token","text":"42"}]
            if mode!="truncated":
                events.append({"type":"done","release":release if mode!="wrong" else "X",
                               "prompt_tokens":7,"completion_tokens":2,"fingerprint":"demo-"+release,
                               "first_token_ms":2,"queue_ms":0.5})
            for event in events:
                try:
                    self.wfile.write(json.dumps(event).encode()+b"\n")
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    return  # client intentionally rejects the changed fingerprint
                time.sleep(0.003)
    server = ThreadingHTTPServer(("127.0.0.1",0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield urlsplit("http://127.0.0.1:"+str(server.server_port))
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


class MetricsTest(unittest.TestCase):
    def test_one_stream(self):
        with fixture("ok") as url:
            now = time.monotonic()
            row = bench.request(url,("A","ss",0),0,now,now,3)
        self.assertTrue(row["ok"],row)
        self.assertGreater(row["first_visible_ms"],row["ttft_ms"])
        self.assertEqual(len(row["itl_ms"]),1)
        self.assertEqual(row["tpot_ms"],row["itl_ms"][0])
        self.assertEqual(row["input_tokens"],7)

    def test_errors_and_client_backlog(self):
        for mode in ("503","truncated","wrong"):
            with self.subTest(mode=mode), fixture(mode) as url:
                rows = bench.run(url, bench.make_jobs(1,41), 500, 1, 3)
                s = bench.summary(rows)
                self.assertEqual((s["offered"],s["ok"]),(6,0))
                self.assertTrue(s["errors"])
                self.assertEqual(len({r["id"] for r in rows}),6)
                if mode=="truncated":
                    self.assertGreater(s["max_dispatch_lag_ms"],1)

    def test_equal_inputs_and_distinct_budgets(self):
        self.assertEqual(len(set(bench.make_jobs(2,0))),12)
        self.assertEqual(bench.payload("A","sl",0)["prompt"],bench.payload("B","ss",0)["prompt"])
        self.assertGreater(len(bench.payload("A","ls",0)["prompt"]),len(bench.payload("A","ss",0)["prompt"]))

    def test_pinned_fingerprint(self):
        with fixture("ok") as url:
            now = time.monotonic()
            row = bench.request(url,("A","ss",0),0,now,now,3,expected_fp="deployment-before")
        self.assertFalse(row["ok"])
        self.assertIn("changed after warm-up",row["error"])


if __name__ == "__main__":
    unittest.main()
