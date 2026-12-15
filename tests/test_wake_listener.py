from app.wake_listener import is_wake_phrase, normalize_wake_text


def test_normalizes_recognizer_text_without_preserving_punctuation() -> None:
    assert normalize_wake_text("Hey, Co-Pilot!") == "hey co pilot"


def test_detects_wake_phrase_and_phrase_followed_by_a_command() -> None:
    assert is_wake_phrase("Hey Copilot")
    assert is_wake_phrase("hey co-pilot, start my session")


def test_does_not_activate_on_unrelated_speech() -> None:
    assert not is_wake_phrase("please call the copilot")
