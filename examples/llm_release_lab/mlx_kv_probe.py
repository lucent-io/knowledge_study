"""Observe a real MLX-LM 0.31.3 dense KVCache. No weights or network required."""
import mlx.core as mx
from mlx_lm.models.cache import KVCache


def main():
    cache = KVCache()
    assert cache.step == 256, "Different implementation: recheck the expected boundary."
    print("offset  visible_tokens  backing_tokens  visible_KV_bytes  backing_KV_bytes")
    for added, expected_offset, expected_backing in ((255, 255, 256), (1, 256, 256), (1, 257, 512)):
        x = mx.ones((1, 8, added, 128), dtype=mx.bfloat16)
        k, v = cache.update_and_fetch(x, x)
        mx.eval(k, v, cache.keys, cache.values)
        row = (cache.offset, k.shape[2], cache.keys.shape[2],
               k.nbytes + v.nbytes, cache.keys.nbytes + cache.values.nbytes)
        print(*row)
        assert row == (expected_offset, expected_offset, expected_backing,
                       expected_offset * 4096, expected_backing * 4096)


if __name__ == "__main__":
    main()
