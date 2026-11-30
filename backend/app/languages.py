"""The one language catalog: everything a built-in engine can speak and Whisper can check.

Codes are Whisper's, so a narration's code goes straight to the transcript check.
"""
from __future__ import annotations

LANGUAGES: dict[str, str] = {
    "ar": "Arabic", "my": "Burmese", "zh": "Chinese", "da": "Danish", "nl": "Dutch", "en": "English",
    "tl": "Filipino", "fi": "Finnish", "fr": "French", "de": "German", "el": "Greek", "he": "Hebrew",
    "hi": "Hindi", "id": "Indonesian", "it": "Italian", "ja": "Japanese", "km": "Khmer", "ko": "Korean",
    "lo": "Lao", "ms": "Malay", "no": "Norwegian", "pl": "Polish", "pt": "Portuguese", "ru": "Russian",
    "es": "Spanish", "sw": "Swahili", "sv": "Swedish", "th": "Thai", "tr": "Turkish", "vi": "Vietnamese",
}

# Engines that name a language differently from Whisper: (code, family) -> their code.
_ENGINE_CODES = {("tl", "omnivoice"): "fil"}


def engine_code(code: str, family: str) -> str:
    return _ENGINE_CODES.get((code, family), code)


def catalog() -> list[dict]:
    """English first, then alphabetical by name."""
    items = sorted(LANGUAGES.items(), key=lambda kv: (kv[0] != "en", kv[1]))
    return [{"code": c, "name": n} for c, n in items]
