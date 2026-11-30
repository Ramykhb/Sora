"""Choose the voice that reads a typed message: Arabic, French or English, without any model."""

import re
import unicodedata

ARABIC = re.compile("[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-ﻼ]")
FRENCH_LETTERS = set("àâæçéèêëîïôœùûüÿ")
# Only words that are not also everyday English words ("comment" is both).
FRENCH_WORDS = frozenset(
    "alors aujourd avec bien bisous bonjour bonsoir ce cette ci dans demain elle est "
    "et il j je le les merci mes moi mon nous oui pas peux pourquoi quand que quoi salut "
    "soir suis tes toi tu une viens vous".split()
)
ENGLISH_WORDS = frozenset(
    "am and any are at back be call can coming do for going have hello here hi home how i "
    "is it late meet my now of please see soon thank thanks the this to today tomorrow "
    "tonight we what when where will with yes you your".split()
)
# An accented letter is weak evidence: English messages carry French names and words too.
ACCENT_WEIGHT = 0.5


def detect_language(text: str, fallback: str = "en") -> str:
    if ARABIC.search(text):
        return "ar"
    lowered = unicodedata.normalize("NFC", text).casefold()
    words = re.findall(r"[^\W\d_]+", lowered)
    french = sum(word in FRENCH_WORDS for word in words)
    french += ACCENT_WEIGHT * sum(bool(FRENCH_LETTERS.intersection(word)) for word in words)
    english = sum(word in ENGLISH_WORDS for word in words)
    if french > english:
        return "fr"
    if english > french:
        return "en"
    return fallback
