"""Live smoke checks. Run as a script against your own loopback lab, not prod."""
import argparse
import json
from urllib.error import HTTPError
from urllib.request import Request, urlopen


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--port", type=int, default=18765)
    p.add_argument("--expect-rejected", action="store_true", help="expect A ready and B rejected")
    args = p.parse_args()
    url = f"http://127.0.0.1:{args.port}"

    def call(path, payload=None, expected=200):
        data = None if payload is None else json.dumps(payload).encode()
        req = Request(url + path, data=data, headers={"Content-Type": "application/json"})
        try:
            response = urlopen(req, timeout=90)
        except HTTPError as exc:
            response = exc
        with response:
            lines = response.read().decode().splitlines()
            if response.status != expected:
                raise AssertionError((path, response.status, lines))
        return [json.loads(line) for line in lines]

    def infer(want, explicit=True):
        payload = {"prompt": "Only output the number: 17+25=", "max_tokens": 12}
        if explicit:
            payload["release"] = want
        events = call("/generate", payload)
        meta, done = events[0], events[-1]
        assert (meta["type"], done["type"]) == ("meta", "done")
        assert meta["release"] == done["release"] == want
        assert meta["fingerprint"] == done["fingerprint"] == manifest["releases"][want]["fingerprint"]
        tokens = [e["text"] for e in events if e["type"] == "token"]
        assert done["completion_tokens"] == len(tokens) > 0 and done["prompt_tokens"] > 0
        print(f"{want}: fingerprint={done['fingerprint'][:12]} output={''.join(tokens)!r}")

    manifest = call("/releases")[0]
    assert call("/healthz")[0]["ready"]
    old_default = manifest["default"]
    try:
        infer("A")
        call("/generate", {"release": "missing", "prompt": "OK"}, 404)
        if args.expect_rejected:
            assert "B" in manifest["rejected"] and "B" not in manifest["releases"]
            call("/default", {"release": "B"}, 404)
            infer("A", explicit=False)
        else:
            infer("B")
            assert manifest["releases"]["A"]["fingerprint"] != manifest["releases"]["B"]["fingerprint"]
            for target in ("B", "A"):
                assert call("/default", {"release": target})[0]["default"] == target
                infer(target, explicit=False)
            cap = manifest["releases"]["B"]["max_output_tokens"]
            call("/generate", {"release": "B", "prompt": "OK", "max_tokens": cap + 1}, 400)
    finally:
        call("/default", {"release": old_default})
    print("PASS: served releases, token counts, strict admission, and default routing")


if __name__ == "__main__":
    main()
