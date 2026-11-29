"""Choose the voice that reads a typed message: Arabic, French or English, without any model."""

import re
import unicodedata

ARABIC = re.compile("[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-ﻼ]")
FRENCH_LETTERS = set("àâæçéèêëîïôœùûüÿ")
# Only words that are not also everyday English words.
FRENCH_WORDS = frozenset(
    "alors aujourd avec bien bisous bonjour bonsoir ce cette ci comment dans demain elle est "
    "et il j je le les merci mes moi mon nous oui pas peux pourquoi quand que quoi salut "
    "soir suis tes toi tu une viens vous".split()
)
ENGLISH_WORDS = frozenset(
    "am and are at can coming do hello here hi how i is it my now please see thank thanks "
    "the this to today tomorrow tonight we what when where will yes you your".split()
)


def detect_language(text: str, fallback: str = "en") -> str:
    if ARABIC.search(text):
        return "ar"
    lowered = unicodedata.normalize("NFC", text).casefold()
    words = set(re.findall(r"[^\W\d_]+", lowered))
    if FRENCH_LETTERS.intersection(lowered) or FRENCH_WORDS & words:
        return "fr"
    if ENGLISH_WORDS & words:
        return "en"
    return fallback
