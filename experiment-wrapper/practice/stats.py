"""
Numbers across many sessions: the overall-statistics panel (dashboard and
Stats) and each item's pass percentage (All Words).

Lesson statistics come from LESSON sessions only. Extra practice — one item,
opened from a summary, Stats or All Words — is saved and counts toward an
item's pass percentage, but never toward lesson scores or these averages
(user decision, 2026-11-11).
"""

from .models import NON_LESSON_MODES, ItemAttempt, PracticeSession
from .scoring import VERDICT_COLOR, coins_for, donut_gradient, pie_labels, tone_breakdown, verdict_mix

#: Item pass-percentage colours for All Words (green / yellow / red).
PASS_GREEN = 80
PASS_YELLOW = 60


def clock(seconds):
    seconds = int(seconds or 0)
    return f"{seconds // 60}:{seconds % 60:02d}"


def lesson_sessions(participant):
    """The participant's lesson sessions, newest first."""
    return (
        PracticeSession.objects.filter(participant=participant)
        .exclude(mode__in=NON_LESSON_MODES)
        .select_related("lesson")
        .order_by("-started_at")
    )


def session_row(session):
    """One past lesson, as the Stats cards and summary header show it."""
    best = session.best_attempts()
    gold, silver = coins_for(session)
    return {
        "session": session,
        "lesson": session.lesson,
        "status": "Completed" if session.completed else "Unfinished",
        "score_pct": round(100 * session.score) if session.score is not None else None,
        "passed": sum(1 for a in best if a.passed),
        "total": len(session.items),
        "seconds": session.duration_seconds or 0,
        "time_display": clock(session.duration_seconds),
        "gold": gold,
        "silver": silver,
    }


def overall_stats(participant):
    """
    The "Overall Statistics" panel: averages over finished lesson sessions,
    and the per-tone bars and verdict pie over every lesson attempt.
    """
    sessions = list(lesson_sessions(participant)) if participant else []
    rows = [session_row(s) for s in sessions]
    finished = [r for r in rows if r["session"].ended_at]
    scored = [r["score_pct"] for r in rows if r["score_pct"] is not None]
    attempts = list(
        ItemAttempt.objects.filter(session__in=sessions).prefetch_related("syllables")
    ) if sessions else []
    best = [a for s in sessions for a in s.best_attempts()]
    mix = verdict_mix(best)
    n = len(finished)
    return {
        "rows": rows,
        "has_data": bool(rows),
        "score_pct": round(sum(scored) / len(scored)) if scored else 0,
        "passed": round(sum(r["passed"] for r in finished) / n) if n else 0,
        "total": round(sum(r["total"] for r in finished) / n) if n else 0,
        "time_display": clock(sum(r["seconds"] for r in finished) / n) if n else "0:00",
        "tone_rows": tone_breakdown(attempts),
        "mix": mix,
        "donut": donut_gradient(mix),
        "pie_labels": pie_labels(mix),
        "gold": sum(r["gold"] for r in rows),
        "silver": sum(r["silver"] for r in rows),
    }


def pass_color(pct):
    if pct is None:
        return VERDICT_COLOR["uncertain"]
    if pct >= PASS_GREEN:
        return VERDICT_COLOR["good"]
    if pct >= PASS_YELLOW:
        return VERDICT_COLOR["close"]
    return VERDICT_COLOR["bad"]


def item_pass_rates(participant):
    """
    item id -> {pct, tries, last}: the share of the participant's SCORED tries
    on the item that passed, over every session including extra practice.
    Unheard tries (no verdict) are left out — they say nothing about the tone.
    """
    out = {}
    if participant is None:
        return out
    tries = ItemAttempt.objects.filter(
        session__participant=participant, verdict__in=("good", "close", "bad")
    ).values_list("item_id", "passed", "created_at")
    for item_id, passed, created in tries:
        row = out.setdefault(item_id, {"tries": 0, "passed": 0, "last": created})
        row["tries"] += 1
        row["passed"] += int(passed)
        row["last"] = max(row["last"], created)
    for row in out.values():
        row["pct"] = round(100 * row["passed"] / row["tries"])
    return out
