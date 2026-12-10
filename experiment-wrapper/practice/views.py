"""The practice run itself, its completion screen, and the summary."""

import json
from functools import lru_cache

from django.conf import settings
from django.db import IntegrityError
from django.http import Http404, JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.templatetags.static import static
from django.utils import timezone
from django.views.decorators.http import require_POST

from curriculum.models import Item, Lesson
from curriculum.pinyin import phrase_without_tone_marks
from rewards.models import Wallet
from study.models import LessonAssignment, LessonProgress

from .models import (
    DAY_OF_ONLY_MODES,
    ItemAttempt,
    PracticeSession,
    SessionMode,
    SpeakerCalibration,
)
from .scoring import (
    VERDICT_COLOR,
    VERDICT_LABEL,
    coins_for,
    donut_gradient,
    pie_labels,
    first_diagnostic,
    record_attempt,
    tone_breakdown,
    verdict_mix,
)


def _clock(seconds):
    if not seconds:
        return "0:00"
    seconds = int(seconds)
    return f"{seconds // 60}:{seconds % 60:02d}"


def _participant(request):
    if not request.user.is_authenticated:
        return None
    return getattr(request.user, "participant", None)


def _may_run(participant, lesson, mode):
    """Day-of-only rule: tests are gated on their assignment date, practice isn't."""
    if mode not in DAY_OF_ONLY_MODES:
        return True
    if participant is None:
        return False
    return LessonAssignment.objects.filter(
        cohort=participant.cohort,
        lesson=lesson,
        mode=mode,
        available_on=timezone.localdate(),
    ).exists()


def start_session(request, slug):
    lesson = get_object_or_404(Lesson, slug=slug)
    participant = _participant(request)
    mode = request.GET.get("mode", SessionMode.PRACTICE)
    if mode not in SessionMode.values:
        mode = SessionMode.PRACTICE
    if participant is None:
        mode = SessionMode.GUEST
    if not _may_run(participant, lesson, mode):
        raise Http404("That test is not open today.")

    session = PracticeSession.objects.create(
        participant=participant, lesson=lesson, mode=mode
    )
    if participant is not None:
        LessonProgress.objects.update_or_create(
            participant=participant,
            lesson=lesson,
            defaults={"status": LessonProgress.Status.IN_PROGRESS},
        )
    return redirect("practice_run", session_id=session.id)


@lru_cache(maxsize=1)
def _native_clips():
    """
    docs/native-audio/clips.json, written by scripts/tts/build_native_audio.py
    and read by the public demos too (single-word/native-audio.js). The clips
    are served from docs/ as static files like the rest of the engine, so
    there is nothing to copy into media/. Read once per process: it only
    changes with a deploy.
    """
    path = settings.REPO_ROOT / "docs" / "native-audio" / "clips.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"voices": [], "clips": {}}


def native_audio_for(item):
    """
    URL(s) for the "Play native voice" button, or None to hide it. A recording
    uploaded in the admin wins; otherwise the generated clips for the item's
    exact hanzi, one per voice, which the component plays in turn.
    """
    if item.reference_audio:
        return item.reference_audio.url
    manifest = _native_clips()
    key = manifest["clips"].get(item.hanzi)
    if not key:
        return None
    return [static(f"native-audio/{voice}/{key}.mp3") for voice in manifest["voices"]]


def phrase_for(item, show_tone_marks=True):
    """
    The component's phrase for one item. Practice shows the tone mark; tests
    and reviews do not — stripped at the data layer, so scoring is unaffected.
    Native audio, when the item has any, adds the "Play native voice" button.
    """
    phrase = dict(item.phrase_json)
    native = native_audio_for(item)
    if native:
        phrase["nativeAudio"] = native
    if not show_tone_marks:
        phrase = phrase_without_tone_marks(phrase)
    return phrase


def practice_run(request, session_id):
    session = get_object_or_404(
        PracticeSession.objects.select_related("lesson"), pk=session_id
    )
    items = session.items
    if not items:
        raise Http404("This lesson has no items yet.")

    attempts = {}
    for attempt in session.attempts.all():
        attempts.setdefault(attempt.item_id, []).append(attempt)

    pips = []
    for item in items:
        made = attempts.get(item.id, [])
        best = max(made, key=lambda a: a.passed, default=None)
        pips.append(
            {
                "state": (
                    "empty"
                    if not made
                    else "good"
                    if any(a.passed for a in made)
                    else "bad"
                ),
                "item": item,
            }
        )

    calibration = None
    if session.participant is not None:
        row = SpeakerCalibration.objects.filter(participant=session.participant).first()
        if row and row.trusted:
            calibration = row.state

    phrases = [phrase_for(item, session.show_tone_marks) for item in items]

    payload = {
        "sessionId": str(session.id),
        "phrases": phrases,
        "itemIds": [item.id for item in items],
        "referenceAudio": [
            item.reference_audio.url if item.reference_audio else None for item in items
        ],
        "showToneMarks": session.show_tone_marks,
        "maxAttempts": settings.MAX_ATTEMPTS_PER_ITEM,
        "calibration": calibration,
        "attemptUrl": f"/sessions/{session.id}/attempts/",
        "doneUrl": f"/sessions/{session.id}/done/",
    }

    return render(
        request,
        "practice/run.html",
        {
            "session": session,
            "lesson": session.lesson,
            "pips": pips,
            "config": payload,
            # Figma Frame 129/130: no navigation while a lesson is running.
            "hide_nav_links": True,
        },
    )


@require_POST
def submit_attempt(request, session_id):
    session = get_object_or_404(PracticeSession, pk=session_id)
    try:
        body = json.loads(request.body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return JsonResponse({"error": "malformed body"}, status=400)

    item = get_object_or_404(Item, pk=body.get("itemId"), lesson=session.lesson)
    if session.focus_item_id and item.id != session.focus_item_id:
        raise Http404("That item is not part of this session.")
    detail = body.get("detail")
    if not isinstance(detail, dict):
        return JsonResponse({"error": "missing attempt detail"}, status=400)

    # Fail twice, move on — in a lesson. Extra practice has no limit.
    used = session.attempts.filter(item=item).count()
    limit = settings.MAX_ATTEMPTS_PER_ITEM if session.is_lesson else None
    if limit is not None and used >= limit:
        return JsonResponse(
            {"error": "attempt limit reached", "attemptsRemaining": 0}, status=409
        )

    try:
        attempt = record_attempt(
            session, item, detail, ordinal=used + 1, elapsed_sec=body.get("elapsedSec")
        )
    except IntegrityError:
        return JsonResponse({"error": "duplicate attempt"}, status=409)

    session.recompute_score()
    fields = ["score"]
    if not session.is_lesson:
        # Extra practice has no finish step; its last try ends it.
        session.ended_at = timezone.now()
        fields.append("ended_at")
    session.save(update_fields=fields)

    remaining = (limit - attempt.ordinal) if limit is not None else 1
    return JsonResponse(
        {
            "verdict": attempt.verdict,
            "label": VERDICT_LABEL.get(attempt.verdict, ""),
            "color": VERDICT_COLOR.get(attempt.verdict, "#d1d1d1"),
            "passed": attempt.passed,
            # After failing ONCE a sentence appears to give advice (July 22 notes).
            "diagnostic": first_diagnostic(attempt),
            "attemptsRemaining": max(remaining, 0),
            "advance": attempt.passed or remaining <= 0,
        }
    )


@require_POST
def start_item_practice(request, item_id):
    """
    Open an extra-practice session on one item, for the pop-up practice card
    (summary replay, Stats, All Words). Returns what the card needs.
    """
    item = get_object_or_404(Item.objects.select_related("lesson"), pk=item_id)
    session = PracticeSession.objects.create(
        participant=_participant(request),
        lesson=item.lesson,
        mode=SessionMode.EXTRA,
        focus_item=item,
    )
    return JsonResponse(
        {
            "sessionId": str(session.id),
            "itemId": item.id,
            "phrase": phrase_for(item),
            "attemptUrl": f"/sessions/{session.id}/attempts/",
        }
    )


@require_POST
def finish_session(request, session_id):
    """Close the session out and bank the coins. Idempotent."""
    session = get_object_or_404(PracticeSession, pk=session_id)
    if not session.is_lesson:
        return JsonResponse({"error": "not a lesson session"}, status=400)
    if not session.completed:
        gold, silver = coins_for(session)
        session.ended_at = timezone.now()
        session.completed = True
        session.recompute_score()
        session.coins_earned = gold + silver
        session.save(
            update_fields=["ended_at", "completed", "score", "coins_earned"]
        )

        participant = session.participant
        if participant is not None:
            threshold = session.lesson.pass_threshold
            passed = session.score is not None and session.score >= threshold
            progress, _ = LessonProgress.objects.get_or_create(
                participant=participant, lesson=session.lesson
            )
            if passed:
                progress.status = LessonProgress.Status.COMPLETED
                progress.completed_at = session.ended_at
            else:
                progress.status = LessonProgress.Status.UNFINISHED
            if progress.best_score is None or (session.score or 0) > progress.best_score:
                progress.best_score = session.score
            progress.save()

            wallet, _ = Wallet.objects.get_or_create(participant=participant)
            wallet.coins += session.coins_earned
            wallet.save(update_fields=["coins"])

    return JsonResponse({"doneUrl": f"/sessions/{session.id}/done/"})


def session_done(request, session_id):
    session = get_object_or_404(
        PracticeSession.objects.select_related("lesson"), pk=session_id
    )
    gold, silver = coins_for(session)
    return render(
        request,
        "practice/done.html",
        {"session": session, "lesson": session.lesson, "gold": gold, "silver": silver},
    )


def summary_context(session):
    """Everything the summary shows, for the page and for the Stats pop-up."""
    best = session.best_attempts()
    by_item = {a.item_id: a for a in best}

    def decorate(items):
        out = []
        for item in items:
            attempt = by_item.get(item.id)
            verdict = attempt.verdict if attempt else ""
            out.append(
                {
                    "item": item,
                    "attempt": attempt,
                    "verdict": verdict,
                    "color": VERDICT_COLOR.get(verdict, "#d1d1d1"),
                    "pinyin": item.pinyin_display,
                }
            )
        return out

    mix = verdict_mix(best)
    gold, silver = coins_for(session)
    passed = sum(1 for a in best if a.passed)
    return {
        "session": session,
        "lesson": session.lesson,
        "words": decorate(session.lesson.words),
        "sentences": decorate(session.lesson.sentences),
        "tone_rows": tone_breakdown(best),
        "mix": mix,
        "donut": donut_gradient(mix),
        "pie_labels": pie_labels(mix),
        "score_pct": round(100 * session.score) if session.score is not None else 0,
        "passed": passed,
        "total": len(session.items),
        "time_display": _clock(session.duration_seconds),
        "gold": gold,
        "silver": silver,
    }


def session_summary(request, session_id):
    """The summary page; `?partial=1` returns just its body, for the Stats pop-up."""
    session = get_object_or_404(
        PracticeSession.objects.select_related("lesson"), pk=session_id
    )
    if not session.is_lesson:
        raise Http404("Extra practice has no summary.")
    context = summary_context(session)
    if request.GET.get("partial"):
        return render(request, "practice/_summary_body.html", {**context, "in_dialog": True})
    return render(request, "practice/summary.html", context)
