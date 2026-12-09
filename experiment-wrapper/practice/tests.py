"""
End-to-end cover for the wrapper's half of the contract: a component `attempt`
payload goes in, rows and a verdict come out, the fail-twice rule holds, and
test mode hides the tone marks without changing what is graded.
"""

import json

from django.contrib.auth.models import User
from django.test import TestCase
from django.urls import reverse
from django.utils import timezone

from curriculum.models import Course, Item, ItemSyllable, Lesson
from curriculum.pinyin import strip_tone_marks
from study.models import Cohort, LessonAssignment, Participant

from .models import ItemAttempt, PracticeSession, SessionMode, SyllableAttempt


def attempt_payload(verdict="bad", best_tone=2, diagnostic="Tone 3 drops — go further down."):
    """The shape buildAttemptDetail() emits, for a one-syllable T3 item."""
    return {
        "phraseId": "ni",
        "hanzi": "你",
        "citationTones": [3],
        "surfaceTones": [3],
        "voiced": True,
        "reason": None,
        "segmentationMethod": "guided",
        "registerTrusted": True,
        "durationSec": 0.82,
        "syllables": [
            {
                "index": 0, "pinyin": "nǐ", "citationPinyin": "nǐ", "base": "ni",
                "citationTone": 3, "surfaceTone": 3, "acceptedTones": [3],
                "optional": False, "matchedTone": 3 if verdict == "good" else None,
                "sandhi": False, "neutral": False, "voiced": True, "reason": None,
                "verdict": verdict, "targetScore": 0.91 if verdict == "good" else 0.21,
                "bestTone": best_tone, "scores": {"1": 0.1, "2": 0.6, "3": 0.21, "4": 0.09},
                "diagnostic": diagnostic, "coefs": [1.2, -0.4, 0.3, 0.05],
            }
        ],
        "aggregate": {
            "scored": 1, "good": 1 if verdict == "good" else 0, "close": 0,
            "bad": 0 if verdict == "good" else 1, "uncertain": 0, "neutral": 0,
        },
    }


class FlowFixture(TestCase):
    """A course, one lesson with one T3 item, and a logged-in participant."""

    def setUp(self):
        self.course = Course.objects.create(name="Mandarin 1", slug="mandarin-1")
        self.lesson = Lesson.objects.create(
            course=self.course, number=2, slug="greetings", title="Exchanging Greetings"
        )
        self.item = Item.objects.create(
            lesson=self.lesson, slug="ni", hanzi="你", gloss="you", order=0
        )
        ItemSyllable.objects.create(
            item=self.item, order=0, pinyin="nǐ", base="ni", tone=3, surface_tone=3
        )
        self.item.refresh_phrase_json()

        teacher = User.objects.create_user("teacher")
        self.cohort = Cohort.objects.create(
            name="Period 3", course=self.course, instructor=teacher
        )
        self.user = User.objects.create_user("student", password="pw")
        self.participant = Participant.objects.create(
            user=self.user, cohort=self.cohort, study_id="P001"
        )
        self.client.login(username="student", password="pw")

    def start(self, mode=SessionMode.PRACTICE):
        response = self.client.get(
            reverse("start_session", args=[self.lesson.slug]) + f"?mode={mode}"
        )
        return PracticeSession.objects.get(pk=response.headers["Location"].split("/")[2])

    def post_attempt(self, session, payload):
        return self.client.post(
            reverse("submit_attempt", args=[session.id]),
            data=json.dumps({"itemId": self.item.id, "detail": payload}),
            content_type="application/json",
        )


class PracticeFlowTests(FlowFixture):

    # -- phrase contract ---------------------------------------------------

    def test_phrase_json_matches_component_shape(self):
        phrase = self.item.phrase_json
        self.assertEqual(phrase["id"], "ni")
        self.assertEqual(phrase["surfaceTones"], [3])
        self.assertEqual(phrase["syllables"][0]["base"], "ni")
        # acceptedTones is present ONLY when a position is optional.
        self.assertNotIn("acceptedTones", phrase)

    def test_practice_mode_keeps_tone_marks(self):
        session = self.start(SessionMode.PRACTICE)
        config = self.client.get(
            reverse("practice_run", args=[session.id])
        ).context["config"]
        self.assertTrue(config["showToneMarks"])
        self.assertEqual(config["phrases"][0]["syllables"][0]["pinyin"], "nǐ")

    def test_test_mode_strips_tone_marks_but_not_grading_data(self):
        LessonAssignment.objects.create(
            cohort=self.cohort, lesson=self.lesson,
            mode=SessionMode.TEST, available_on=timezone.localdate(),
        )
        session = self.start(SessionMode.TEST)
        config = self.client.get(
            reverse("practice_run", args=[session.id])
        ).context["config"]
        syllable = config["phrases"][0]["syllables"][0]
        self.assertFalse(config["showToneMarks"])
        self.assertEqual(syllable["pinyin"], "ni")        # mark gone
        self.assertEqual(syllable["tone"], 3)             # grading untouched
        self.assertEqual(config["phrases"][0]["surfaceTones"], [3])

    def test_vocabulary_is_sequenced_before_sentences(self):
        sentence = Item.objects.create(
            lesson=self.lesson, slug="s1", hanzi="你好吗？",
            kind=Item.Kind.SENTENCE, order=0,
        )
        ItemSyllable.objects.create(
            item=sentence, order=0, pinyin="nǐ", base="ni", tone=3, surface_tone=3
        )
        sentence.refresh_phrase_json()
        self.assertEqual(
            [i.slug for i in self.lesson.items.all()], ["ni", "s1"]
        )

    def test_test_mode_is_day_of_only(self):
        response = self.client.get(
            reverse("start_session", args=[self.lesson.slug]) + "?mode=test"
        )
        self.assertEqual(response.status_code, 404)

    # -- attempts ----------------------------------------------------------

    def test_attempt_persists_payload_and_flattened_syllables(self):
        session = self.start()
        response = self.post_attempt(session, attempt_payload("bad"))
        self.assertEqual(response.status_code, 200)

        attempt = ItemAttempt.objects.get()
        self.assertEqual(attempt.verdict, "bad")
        self.assertFalse(attempt.passed)
        self.assertEqual(attempt.segmentation_method, "guided")
        # Raw payload kept verbatim for re-analysis...
        self.assertEqual(attempt.payload["syllables"][0]["scores"]["2"], 0.6)
        # ...and flattened for querying.
        syllable = SyllableAttempt.objects.get()
        self.assertEqual(syllable.surface_tone, 3)
        self.assertEqual(syllable.best_tone, 2)
        self.assertEqual(syllable.coefs, [1.2, -0.4, 0.3, 0.05])

    def test_first_failure_returns_advice_and_does_not_advance(self):
        session = self.start()
        body = self.post_attempt(session, attempt_payload("bad")).json()
        self.assertEqual(body["label"], "Try Again")
        self.assertFalse(body["passed"])
        self.assertFalse(body["advance"])
        self.assertIn("Tone 3 drops", body["diagnostic"])
        self.assertEqual(body["attemptsRemaining"], 1)

    def test_second_failure_advances_anyway(self):
        session = self.start()
        self.post_attempt(session, attempt_payload("bad"))
        body = self.post_attempt(session, attempt_payload("bad")).json()
        self.assertTrue(body["advance"])
        self.assertEqual(body["attemptsRemaining"], 0)

    def test_third_attempt_is_refused(self):
        session = self.start()
        self.post_attempt(session, attempt_payload("bad"))
        self.post_attempt(session, attempt_payload("bad"))
        response = self.post_attempt(session, attempt_payload("good"))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(ItemAttempt.objects.count(), 2)

    def test_passing_verdict_is_rederived_server_side(self):
        """A client claiming success cannot make a `bad` payload pass."""
        session = self.start()
        payload = attempt_payload("bad")
        payload["passed"] = True          # client lies
        payload["aggregate"]["good"] = 1
        self.post_attempt(session, payload)
        self.assertFalse(ItemAttempt.objects.get().passed)

    def test_close_does_not_pass(self):
        session = self.start()
        body = self.post_attempt(session, attempt_payload("close")).json()
        self.assertEqual(body["label"], "Almost")
        self.assertFalse(body["passed"])

    # -- completion --------------------------------------------------------

    def test_finish_scores_session_and_banks_coins(self):
        session = self.start()
        self.post_attempt(session, attempt_payload("good"))
        response = self.client.post(reverse("finish_session", args=[session.id]))
        self.assertEqual(response.status_code, 200)

        session.refresh_from_db()
        self.assertTrue(session.completed)
        self.assertEqual(session.score, 1.0)
        self.assertEqual(session.coins_earned, 1)      # gold: passed first try
        self.participant.refresh_from_db()
        self.assertEqual(self.participant.wallet.coins, 1)
        self.assertEqual(
            self.participant.progress.get().status, "completed"
        )

    def test_finish_is_idempotent(self):
        session = self.start()
        self.post_attempt(session, attempt_payload("good"))
        self.client.post(reverse("finish_session", args=[session.id]))
        self.client.post(reverse("finish_session", args=[session.id]))
        self.participant.refresh_from_db()
        self.assertEqual(self.participant.wallet.coins, 1)

    def test_summary_and_history_render(self):
        session = self.start()
        self.post_attempt(session, attempt_payload("good"))
        self.client.post(reverse("finish_session", args=[session.id]))
        for name in ("session_done", "session_summary"):
            self.assertEqual(
                self.client.get(reverse(name, args=[session.id])).status_code, 200
            )
        self.assertEqual(self.client.get(reverse("history")).status_code, 200)


class ToneMarkTests(TestCase):
    def test_strip_tone_marks_keeps_umlaut(self):
        self.assertEqual(strip_tone_marks("nǐ"), "ni")
        self.assertEqual(strip_tone_marks("hǎo"), "hao")
        self.assertEqual(strip_tone_marks("shénme"), "shenme")
        # ü is a vowel quality, not a tone mark, and must survive.
        self.assertEqual(strip_tone_marks("lǜ"), "lü")
        self.assertEqual(strip_tone_marks("nǚ"), "nü")


class ScoringTests(TestCase):
    def test_neutral_syllables_are_excluded_from_the_verdict(self):
        from .scoring import worst_verdict

        syllables = [
            {"verdict": "good", "neutral": False},
            {"verdict": "bad", "neutral": True},     # neutral is unscored
        ]
        self.assertEqual(worst_verdict(syllables), "good")

    def test_worst_scored_syllable_decides_the_item(self):
        from .scoring import worst_verdict

        syllables = [
            {"verdict": "good", "neutral": False},
            {"verdict": "close", "neutral": False},
        ]
        self.assertEqual(worst_verdict(syllables), "close")


class ToneBreakdownTests(TestCase):
    def test_absent_tone_reports_none_not_zero(self):
        """A lesson with no T1 must not read as 0% on tone 1."""
        from .scoring import tone_breakdown

        rows = {r["tone"]: r for r in tone_breakdown([])}
        self.assertIsNone(rows[1]["pct"])
        self.assertEqual(rows[1]["scored"], 0)


class ReadyForDevTests(FlowFixture):
    """The Figma "Ready for Dev" additions: word blocks, extra practice, Stats, All Words."""

    def add_sentence(self):
        item = Item.objects.create(
            lesson=self.lesson, slug="shenme", hanzi="你叫什么？", order=1,
            kind=Item.Kind.SENTENCE, pinyin_override="Nǐ jiào shénme?",
        )
        for order, (pinyin, base, tone) in enumerate(
            [("nǐ", "ni", 3), ("jiào", "jiao", 4), ("shén", "shen", 2), ("me", "me", 0)]
        ):
            ItemSyllable.objects.create(
                item=item, order=order, pinyin=pinyin, base=base, tone=tone, surface_tone=tone
            )
        item.refresh_phrase_json()
        return item

    def extra(self, item=None):
        response = self.client.post(reverse("item_practice", args=[(item or self.item).id]))
        self.assertEqual(response.status_code, 200)
        return response.json()

    # -- word blocks --------------------------------------------------------

    def test_sentence_words_come_from_authored_pinyin(self):
        self.assertEqual(self.add_sentence().phrase_json["words"], [1, 1, 2])

    def test_one_syllable_per_word_omits_words(self):
        self.assertNotIn("words", self.item.phrase_json)

    def test_word_lengths_tolerates_a_mistyped_tone_mark(self):
        from curriculum.pinyin import word_lengths

        # Figma's own "mìngzi" typo must still group as one word.
        self.assertEqual(word_lengths("mìngzi", ["míng", "zi"]), [2])
        self.assertIsNone(word_lengths("ni hao ma", ["nǐ", "hǎo"]))

    def test_native_audio_reaches_the_phrase(self):
        from django.core.files.base import ContentFile

        self.item.reference_audio.save("ni.mp3", ContentFile(b"ID3"), save=True)
        try:
            phrase = self.extra()["phrase"]
            self.assertTrue(phrase["nativeAudio"].endswith(".mp3"))
        finally:
            self.item.reference_audio.delete(save=False)

    def test_generated_native_audio_reaches_the_phrase(self):
        from unittest import mock

        manifest = {"voices": ["F", "M"], "clips": {"你": "ni3-abc123"}}
        with mock.patch("practice.views._native_clips", return_value=manifest):
            phrase = self.extra()["phrase"]
            self.assertEqual(len(phrase["nativeAudio"]), 2)
            self.assertTrue(phrase["nativeAudio"][0].endswith("native-audio/F/ni3-abc123.mp3"))
            self.item.hanzi = "我"
            self.item.save()
            self.assertNotIn("nativeAudio", self.extra()["phrase"])

    def test_uploaded_native_audio_beats_generated(self):
        from unittest import mock

        from django.core.files.base import ContentFile

        manifest = {"voices": ["F"], "clips": {"你": "ni3-abc123"}}
        self.item.reference_audio.save("ni.mp3", ContentFile(b"ID3"), save=True)
        try:
            with mock.patch("practice.views._native_clips", return_value=manifest):
                self.assertIn("/reference/", self.extra()["phrase"]["nativeAudio"])
        finally:
            self.item.reference_audio.delete(save=False)

    # -- extra practice -----------------------------------------------------

    def test_extra_practice_has_no_attempt_limit(self):
        data = self.extra()
        session = PracticeSession.objects.get(pk=data["sessionId"])
        self.assertEqual(session.mode, SessionMode.EXTRA)
        self.assertEqual(session.items, [self.item])
        for _ in range(4):
            response = self.post_attempt(session, attempt_payload("bad"))
            self.assertEqual(response.status_code, 200)
        self.assertEqual(session.attempts.count(), 4)

    def test_extra_practice_rejects_other_items(self):
        other = self.add_sentence()
        session = PracticeSession.objects.get(pk=self.extra()["sessionId"])
        response = self.client.post(
            reverse("submit_attempt", args=[session.id]),
            data=json.dumps({"itemId": other.id, "detail": attempt_payload()}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 404)

    def test_extra_practice_counts_for_the_item_but_not_the_lesson(self):
        from practice.stats import item_pass_rates, overall_stats

        session = PracticeSession.objects.get(pk=self.extra()["sessionId"])
        self.post_attempt(session, attempt_payload("good"))
        self.post_attempt(session, attempt_payload("bad"))
        self.assertEqual(item_pass_rates(self.participant)[self.item.id]["pct"], 50)
        stats = overall_stats(self.participant)
        self.assertEqual(stats["rows"], [])
        self.assertEqual(self.client.post(reverse("finish_session", args=[session.id])).status_code, 400)
        self.assertEqual(
            self.client.get(reverse("session_summary", args=[session.id])).status_code, 404
        )

    # -- pages --------------------------------------------------------------

    def test_stats_lists_lesson_sessions_with_coins(self):
        session = self.start()
        self.post_attempt(session, attempt_payload("good"))
        self.client.post(reverse("finish_session", args=[session.id]))
        response = self.client.get(reverse("history"))
        self.assertEqual(response.status_code, 200)
        rows = response.context["stats"]["rows"]
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["gold"], rows[0]["silver"]), (1, 0))
        self.assertContains(response, "?partial=1")

    def test_summary_partial_is_just_the_body(self):
        session = self.start()
        response = self.client.get(reverse("session_summary", args=[session.id]) + "?partial=1")
        self.assertEqual(response.status_code, 200)
        self.assertNotContains(response, "<html")
        self.assertContains(response, "Practice again")
        self.assertContains(response, f'data-practice-item="{self.item.id}"')

    def test_all_words_colours_by_pass_percentage(self):
        sentence = self.add_sentence()
        session = PracticeSession.objects.get(pk=self.extra()["sessionId"])
        self.post_attempt(session, attempt_payload("good"))
        response = self.client.get(reverse("all_items") + "?sort=weakest")
        self.assertEqual(response.status_code, 200)
        words = response.context["words"]
        self.assertEqual(words[0]["pct"], 100)
        self.assertEqual(words[0]["color"], "#08a300")
        self.assertEqual([r["item"] for r in response.context["sentences"]], [sentence])
        self.assertContains(response, "Pass percentage: 100%")

    def test_learn_menu_lists_lessons_and_all_words(self):
        response = self.client.get(reverse("dashboard"))
        self.assertContains(response, "Lesson 2: Exchanging Greetings")
        self.assertContains(response, reverse("all_items"))
        self.assertContains(response, 'aria-current="page"')

    def test_pie_labels_centre_a_whole_pie(self):
        from practice.scoring import pie_labels

        whole = pie_labels([{"pct": 100}, {"pct": 0}, {"pct": 0}])
        self.assertEqual((whole[0]["left"], whole[0]["top"]), (50, 50))
        split = pie_labels([{"pct": 50}, {"pct": 50}, {"pct": 0}])
        self.assertGreater(split[0]["left"], 50)   # first half: right side
        self.assertLess(split[1]["left"], 50)
