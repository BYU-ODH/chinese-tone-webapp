"""Landing, dashboard, and account history."""

from django.contrib.auth.decorators import login_required
from django.shortcuts import redirect, render
from django.utils import timezone

from curriculum.models import Item, Lesson
from practice.models import NON_LESSON_MODES, PracticeSession, SessionMode
from practice.stats import item_pass_rates, overall_stats, pass_color

from .lesson_path import build_path
from .models import LessonAssignment, LessonProgress


def _statuses_for(participant, lessons):
    """Map lesson id -> status, unlocking the first lesson so a new user can start."""
    rows = {p.lesson_id: p.status for p in participant.progress.all()} if participant else {}
    statuses = {}
    previous_done = True
    for lesson in lessons:
        status = rows.get(lesson.id)
        if status is None:
            status = LessonProgress.Status.AVAILABLE if previous_done else LessonProgress.Status.LOCKED
        statuses[lesson.id] = status
        previous_done = status == LessonProgress.Status.COMPLETED
    return statuses


def _current_lesson(lessons, statuses):
    for lesson in lessons:
        if statuses.get(lesson.id) != LessonProgress.Status.COMPLETED:
            return lesson
    return lessons[-1] if lessons else None


DEFAULT_COURSE = "mandarin-1"


def course_lessons(participant=None):
    """Only the learner's own course appears on the path."""
    slug = participant.cohort.course.slug if participant else DEFAULT_COURSE
    return list(Lesson.objects.filter(course__slug=slug))


def landing(request):
    if request.user.is_authenticated:
        return redirect("dashboard")
    lessons = course_lessons()
    statuses = {lesson.id: LessonProgress.Status.LOCKED for lesson in lessons}
    if lessons:
        statuses[lessons[0].id] = LessonProgress.Status.AVAILABLE
    current = _current_lesson(lessons, statuses)
    return render(
        request,
        "study/landing.html",
        {
            "path": build_path(lessons, current.id if current else None, statuses),
            "first_lesson": lessons[0] if lessons else None,
        },
    )


@login_required
def dashboard(request):
    participant = getattr(request.user, "participant", None)
    lessons = course_lessons(participant)
    statuses = _statuses_for(participant, lessons)
    current = _current_lesson(lessons, statuses)

    today = timezone.localdate()
    todays_assignment = None
    if participant:
        todays_assignment = (
            LessonAssignment.objects.filter(cohort=participant.cohort, available_on=today)
            .select_related("lesson")
            .first()
        )

    todays_lesson = todays_assignment.lesson if todays_assignment else current
    previous_session = (
        PracticeSession.objects.filter(participant=participant, completed=True)
        .exclude(mode__in=NON_LESSON_MODES)
        .exclude(lesson=todays_lesson)
        .select_related("lesson")
        .first()
        if participant
        else None
    )

    return render(
        request,
        "study/dashboard.html",
        {
            "today": today,
            "todays_lesson": todays_lesson,
            "todays_mode": todays_assignment.mode if todays_assignment else SessionMode.PRACTICE,
            "previous_session": previous_session,
            "path": build_path(lessons, todays_lesson.id if todays_lesson else None, statuses),
            "stats": overall_stats(participant) if participant else None,
        },
    )


@login_required
def history(request):
    """Stats: one card per past lesson session, and the overall statistics."""
    participant = getattr(request.user, "participant", None)
    if participant is None:
        return redirect("dashboard")
    return render(request, "study/history.html", {"stats": overall_stats(participant)})


SORTS = {
    "lesson": "Lesson order",
    "weakest": "Weakest first",
    "recent": "Recently practised",
}


@login_required
def all_items(request):
    """
    All Words / All Sentences: every item in the learner's open lessons, with
    a dot coloured by pass percentage (see practice.stats.item_pass_rates).
    """
    participant = getattr(request.user, "participant", None)
    lessons = course_lessons(participant)
    statuses = _statuses_for(participant, lessons)
    open_ids = [l.id for l in lessons if statuses[l.id] != LessonProgress.Status.LOCKED]
    rates = item_pass_rates(participant)

    rows = []
    for item in Item.objects.filter(lesson_id__in=open_ids).select_related("lesson"):
        rate = rates.get(item.id)
        pct = rate["pct"] if rate else None
        rows.append(
            {
                "item": item,
                "pinyin": item.pinyin_display,
                "pct": pct,
                "tries": rate["tries"] if rate else 0,
                "last": rate["last"] if rate else None,
                "color": pass_color(pct),
                "order": (item.lesson.number, item.order),
            }
        )

    sort = request.GET.get("sort", "lesson")
    if sort not in SORTS:
        sort = "lesson"
    if sort == "weakest":
        # Never-practised items last: there is nothing to say about them yet.
        rows.sort(key=lambda r: (r["pct"] is None, r["pct"] or 0, r["order"]))
    elif sort == "recent":
        rows.sort(key=lambda r: (r["last"] is None, -(r["last"].timestamp() if r["last"] else 0)))
    else:
        rows.sort(key=lambda r: r["order"])

    return render(
        request,
        "study/all_items.html",
        {
            "words": [r for r in rows if r["item"].kind == Item.Kind.WORD],
            "sentences": [r for r in rows if r["item"].kind == Item.Kind.SENTENCE],
            "sort": sort,
            "sorts": SORTS,
        },
    )
