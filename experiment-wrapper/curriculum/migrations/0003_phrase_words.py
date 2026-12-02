"""Backfill `words` into cached phrase_json (Item.build_phrase now emits it)."""

from django.db import migrations

from curriculum.pinyin import word_lengths


def add_words(apps, schema_editor):
    Item = apps.get_model("curriculum", "Item")
    for item in Item.objects.all():
        phrase = dict(item.phrase_json or {})
        syllables = [s.get("pinyin", "") for s in phrase.get("syllables", [])]
        if item.kind == "word":
            words = [len(syllables)] if syllables else None
        else:
            words = word_lengths(item.pinyin_override, syllables)
        phrase.pop("words", None)
        if words and len(words) < len(syllables):
            phrase["words"] = words
        if phrase != item.phrase_json:
            item.phrase_json = phrase
            item.save(update_fields=["phrase_json"])


class Migration(migrations.Migration):
    dependencies = [("curriculum", "0002_alter_item_options_item_pinyin_override")]
    operations = [migrations.RunPython(add_words, migrations.RunPython.noop)]
