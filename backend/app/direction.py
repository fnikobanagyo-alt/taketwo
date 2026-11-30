"""Direction tags ([whispers], [pause]...) in a script: parse them out, split parts at changes.

Tags are swapped for private-use marker characters BEFORE clean_text/chunk_text, so the
text pipeline never sees a tag word, then `plan` turns the markers into per-part directions
and pauses. A script without tags goes through unchanged, byte for byte.
"""
from __future__ import annotations

import re

from .textproc import Chunk, clean_text, split_sentences

DIRECTIONS = {
    "whispers": "whispering, soft and breathy", "softly": "soft, gentle, quiet", "excited": "excited, energetic",
    "happy": "happy, smiling", "sad": "sad, subdued", "angry": "angry, intense", "serious": "serious, firm",
    "calm": "calm, unhurried", "laughing": "laughing while speaking", "fast": "slightly faster", "slow": "slower, deliberate",
}
PAUSES = {"pause": 800, "long pause": 1600}
HELP = {
    "whispers": "Whispered, breathy", "softly": "Soft and gentle", "excited": "Energetic, upbeat", "happy": "Smiling",
    "sad": "Subdued", "angry": "Intense", "serious": "Firm", "calm": "Unhurried", "laughing": "Laughing as it speaks",
    "fast": "A little faster", "slow": "Slower, deliberate", "pause": "A short silence (0.8 s)", "long pause": "A long silence (1.6 s)",
}
_NAMES = [*DIRECTIONS, *PAUSES]
_MARK0 = 0xE000
_MARKS = re.compile("[-]")
# letters, spaces, hyphens and apostrophes only: "[1]" citations and maths brackets are never tags
_TAG = re.compile(r"\[\s*([^\W\d_][\w' \-]{0,38}?)\s*\]")


def mark(text: str) -> tuple[str, list[str]]:
    """Swap known tags for marker characters and drop unknown ones. Returns (text, warnings)."""
    warnings: list[str] = []

    def sub(m: re.Match) -> str:
        name = " ".join(m.group(1).lower().split())
        if name in _NAMES:
            return chr(_MARK0 + _NAMES.index(name))
        w = f"[{m.group(1)}] isn't a direction TakeTwo knows; it was left out."
        if w not in warnings:
            warnings.append(w)
        return ""

    return _TAG.sub(sub, text or ""), warnings


def unmark(text: str) -> str:
    return re.sub(r"[ \t]{2,}", " ", _MARKS.sub("", text))


def clean(text: str, pronunciations: list[dict] | None = None, strip_citations: bool = True) -> str:
    """clean_text for a script that may hold tags: the result never contains one."""
    return unmark(clean_text(mark(text)[0], pronunciations, strip_citations))


def has_tags(text: str) -> bool:
    return bool(_MARKS.search(mark(text)[0]))


def combine(line: str, tag: str | None) -> str | None:
    return "; ".join(x for x in (line, tag) if x) or None


def plan(chunks: list[Chunk], line: str = "") -> list[Chunk]:
    """Split parts at direction changes and pause tags; give each part its direction."""
    out: list[Chunk] = []
    current: str | None = None  # a tag lasts to the end of its sentence, even across parts

    def pause(ms: int) -> None:
        if out:  # a pause at the very start of the script has nothing before it
            out[-1].pause_ms = max(out[-1].pause_ms or 0, ms)

    for ch in chunks:
        if not _MARKS.search(ch.text) and current is None:
            ch.direction = combine(line, None)
            out.append(ch)
            continue
        pieces: list[list] = []  # [direction, text]
        for tok in re.split("([-])", ch.text):
            if not tok.strip():
                continue
            if _MARKS.fullmatch(tok):
                name = _NAMES[ord(tok) - _MARK0]
                if name in PAUSES:
                    if pieces:
                        pieces[-1].append(PAUSES[name])
                    else:
                        pause(PAUSES[name])
                else:
                    current = DIRECTIONS[name]
                continue
            for sent in split_sentences(tok.strip()):
                if pieces and pieces[-1][0] == current and len(pieces[-1]) == 2:
                    pieces[-1][1] += " " + sent
                else:
                    pieces.append([current, sent])
                if sent.rstrip("\"')]").endswith((".", "!", "?", "…")):
                    current = None
        if not pieces:  # a part made only of tags
            if out and ch.pause_after != "sentence":
                out[-1].pause_after = ch.pause_after
            continue
        for i, pc in enumerate(pieces):
            last = i == len(pieces) - 1
            # between two parts of one sentence the join is short; after a finished sentence it is the usual pause
            gap = None if last or pc[1].rstrip("\"')]").endswith((".", "!", "?", "…")) else 150
            out.append(Chunk(pc[1], ch.pause_after if last else "sentence", combine(line, pc[0]), pc[2] if len(pc) > 2 else gap))
    return out
