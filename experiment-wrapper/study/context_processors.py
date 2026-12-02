"""Chrome shared by every page: who is signed in, the Learn menu, the active section."""

from rewards.models import Wallet

#: url name -> app-bar section, for the underline on the current section.
SECTIONS = {
    "dashboard": "home",
    "lesson_detail": "learn",
    "session_done": "learn",
    "session_summary": "learn",
    "all_items": "learn",
    "history": "stats",
    "shop": "shop",
}


def chrome(request):
    from study.models import LessonProgress
    from study.views import _statuses_for, course_lessons

    participant = None
    coins = 0
    learn_menu = []
    user = getattr(request, "user", None)
    if user is not None and user.is_authenticated:
        participant = getattr(user, "participant", None)
        if participant is not None:
            wallet = Wallet.objects.filter(participant=participant).first()
            coins = wallet.coins if wallet else 0
    # Learn ▾ lists every lesson on the learner's path (a guest's: the default
    # course, first lesson open); locked ones are shown but not linked, so the
    # menu also previews what's coming.
    lessons = course_lessons(participant)
    statuses = _statuses_for(participant, lessons)
    learn_menu = [
        {"lesson": lesson, "locked": statuses[lesson.id] == LessonProgress.Status.LOCKED}
        for lesson in lessons
    ]
    match = getattr(request, "resolver_match", None)
    return {
        "participant": participant,
        "coin_balance": coins,
        "learn_menu": learn_menu,
        "nav_section": SECTIONS.get(match.url_name if match else "", ""),
        "app_name": "Tone Tiger",
    }
