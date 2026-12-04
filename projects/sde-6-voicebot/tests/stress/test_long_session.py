"""Stress test for long audio sessions (30 min simulated).

The test runs the pipeline in a fast-forward loop without real time delays,
verifying with tracemalloc that memory stays bounded and asserting that
chunk sequence numbers stay strictly in order.
"""
import os
import sys
import tracemalloc

# Ensure project root is on PYTHONPATH for imports
sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), "../../")))
from src.audio.controller import AudioPipelineController


def test_long_session_stress():
    # Simulate 30 minutes of audio at 20 ms chunks => 30*60*1000/20 = 90_000 iterations
    iterations = 90_000
    max_peak_bytes = 10 * 1024 * 1024   # 10 MiB upper bound
    max_growth_bytes = 2 * 1024 * 1024  # < 2 MiB growth across 80k chunks

    tracemalloc.start()
    try:
        ctrl = AudioPipelineController()
        ctrl.start()

        expected_seq = 0
        mem_at_10k = 0
        mem_at_90k = 0

        for idx in range(iterations):
            step = ctrl.capture_step()
            assert step is not None
            chunk, _ = step
            assert chunk.sequence_id == expected_seq, (
                f"Expected sequence_id {expected_seq}, got {chunk.sequence_id}"
            )
            expected_seq += 1

            if idx == 9_999:
                mem_at_10k, _ = tracemalloc.get_traced_memory()
            elif idx == iterations - 1:
                mem_at_90k, _ = tracemalloc.get_traced_memory()

        _, peak_bytes = tracemalloc.get_traced_memory()
        stats = ctrl.buffer.get_stats()

        assert ctrl.lifecycle.is_active()
        assert stats.current_size <= ctrl.buffer.capacity
        assert stats.gaps_detected == 0
        assert stats.late_chunks_detected == 0
        assert peak_bytes < max_peak_bytes, (
            f"Peak memory exceeded bound: {peak_bytes / (1024 * 1024):.2f} MiB"
        )
        assert (mem_at_90k - mem_at_10k) < max_growth_bytes, (
            f"Memory grew unboundedly: {(mem_at_90k - mem_at_10k) / (1024 * 1024):.2f} MiB"
        )

        ctrl.stop()
        assert ctrl.buffer.is_empty
        assert ctrl.get_capture_state() == "stopped"
    finally:
        tracemalloc.stop()


if __name__ == "__main__":
    # Allow running the test directly for quick manual verification
    test_long_session_stress()
    print("Long-session stress test completed", file=sys.stderr)
