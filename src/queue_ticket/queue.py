"""Queue rules that don't need AWS: estimates, names, averages."""

from __future__ import annotations

DEFAULT_MINUTES = 6.0  # a guess until the first few people have been served
MIN_SECONDS, MAX_SECONDS = 30, 60 * 60
MAX_WAITING = 300


def clean_name(value: object, *, required: bool, limit: int = 60) -> str:
    text = " ".join(str(value or "").split())
    if required and not text:
        raise ValueError("Give it a name")
    if len(text) > limit:
        raise ValueError(f"Keep it under {limit} characters")
    return text


def update_average(avg_seconds: float | None, served_seconds: float, weight: float = 0.3) -> float:
    """Exponential moving average of how long one person takes.

    Very short or very long gaps (a break, a counter left open overnight) are clamped,
    so one odd case doesn't wreck the estimate for everyone.
    """
    s = min(max(served_seconds, MIN_SECONDS), MAX_SECONDS)
    if avg_seconds is None:
        return s
    return round((1 - weight) * avg_seconds + weight * s, 1)


def estimate_minutes(people_ahead: int, avg_seconds: float | None) -> int:
    per = (avg_seconds / 60) if avg_seconds else DEFAULT_MINUTES
    return round(people_ahead * per)


def ticket_label(number: int) -> str:
    return f"{number:03d}"
