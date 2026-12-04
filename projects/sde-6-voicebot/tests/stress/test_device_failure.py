"""Stress test for repeated device failure and recovery.

The test repeatedly triggers a device loss and ensures the recovery manager
handles it without crashing or leaking buffers, and verifies clean error
reporting and buffer release when no audio devices are available.
"""
import os
import sys

import pytest

# Ensure project root is on PYTHONPATH for imports
sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), "../../")))
from src.audio.controller import AudioPipelineController
from src.audio.device import AudioDevice, MockAudioDeviceAdapter
from src.audio.device_recovery import DeviceRecoveryManager
from src.audio.schemas import AudioError


def test_device_failure_stress():
    ctrl = AudioPipelineController()
    ctrl.start()
    # Simulate 5 successive device losses
    for _ in range(5):
        ctrl.simulate_device_loss()
    # After losses, the pipeline should still be active
    assert ctrl.lifecycle.is_active()
    ctrl.stop()
    assert ctrl.buffer.is_empty


def test_no_device_available_reports_error_and_releases_buffers():
    """Verify no available device reports AudioError cleanly and releases buffers."""
    offline_only = AudioDevice(
        device_id="only-offline-mic",
        name="Only Offline Mic",
        is_default=True,
        is_available=False,
    )
    with pytest.raises(AudioError) as startup_exc:
        MockAudioDeviceAdapter(custom_devices=[offline_only])
    assert startup_exc.value.code == "NO_AUDIO_DEVICES_AVAILABLE"

    # Mid-session loss of the sole available device after buffering audio chunks
    only_device = AudioDevice(
        device_id="only-mic",
        name="Only Available Mic",
        is_default=True,
        is_available=True,
    )
    adapter = MockAudioDeviceAdapter(custom_devices=[only_device])
    ctrl = AudioPipelineController(device_adapter=adapter)
    ctrl.recovery_manager = DeviceRecoveryManager(
        device_adapter=adapter,
        event_emitter=ctrl.event_emitter,
        max_retries=2,
        backoff_ms=1.0,
    )
    ctrl.start()

    for _ in range(5):
        ctrl.capture_step()
    assert not ctrl.buffer.is_empty

    adapter._devices["only-mic"] = AudioDevice(
        device_id="only-mic",
        name="Only Available Mic",
        is_default=True,
        is_available=False,
    )

    with pytest.raises(AudioError) as loss_exc:
        ctrl.simulate_device_loss("only-mic")

    assert loss_exc.value.code == "DEVICE_RECOVERY_FAILED"
    assert ctrl.buffer.is_empty
    assert ctrl.buffer.get_stats().current_size == 0
    assert ctrl.get_capture_state() == "stopped"
    assert not ctrl.lifecycle.is_active()
    assert len(ctrl.event_emitter.get_events_by_type("audio.device_lost")) == 1


if __name__ == "__main__":
    test_device_failure_stress()
    test_no_device_available_reports_error_and_releases_buffers()
    print("Device-failure stress test completed", file=sys.stderr)
