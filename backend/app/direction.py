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
PAUSES = {"pause": 800, "long pause": 1600, "short pause": 400}
HELP = {
    "whispers": "Whispered, breathy", "softly": "Soft and gentle", "excited": "Energetic, upbeat", "happy": "Smiling",
    "sad": "Subdued", "angry": "Intense", "serious": "Firm", "calm": "Unhurried", "laughing": "Laughing as it speaks",
    "fast": "A little faster", "slow": "Slower, deliberate", "pause": "A short silence (0.8 s)", "long pause": "A long silence (1.6 s)",
    "short pause": "A brief silence (0.4 s)",
}
_NAMES = [*DIRECTIONS, *PAUSES]
_MARK0 = 0xE000  # fixed words use _MARK0 + index; descriptive tags get a character from _DESC0 up
_DESC0 = 0xE100
_DESC_MAX = 0xF8FF
_MARKS = re.compile("[\ue000-\uf8ff]")
_MAX_STACK = 80
_NOT_SPOKEN = {"standing", "sitting", "walking", "music", "applause", "gunshot", "explosion", "door", "footsteps",
               "background", "scene", "camera", "sfx"}
# letters, spaces, commas, hyphens and apostrophes, up to 60 characters: "[1]", "[2,3]" and "[x+1]" are never tags
_TAG = re.compile(r"\[\s*([^\W\d_](?:[^\W\d_]|[ ,'\u2019\-]){0,59}?)\s*\]")
_descs: list[str] = []  # descriptive directions, indexed by marker character (shared so a script marks the same way each time)


def _desc_mark(text: str) -> str | None:
    if text not in _descs:
        if _DESC0 + len(_descs) > _DESC_MAX:
            return None
        _descs.append(text)
    return chr(_DESC0 + _descs.index(text))


def _resolve(tok: str) -> tuple[str, int | str]:
    """A marker character -> ("pause", ms) or ("dir", description)."""
    i = ord(tok)
    if i >= _DESC0:
        return "dir", _descs[i - _DESC0]
    name = _NAMES[i - _MARK0]
    return ("pause", PAUSES[name]) if name in PAUSES else ("dir", DIRECTIONS[name])


def mark(text: str) -> tuple[str, list[str]]:
    """Swap tags for marker characters and drop the ones that are not spoken. Returns (text, warnings).
    Adjacent direction tags are stacked into one: "[annoyed] [under his breath]" -> "annoyed, under his breath"."""
    warnings: list[str] = []

    def warn(w: str) -> None:
        if w not in warnings:
            warnings.append(w)

    def sub(m: re.Match) -> str:
        name = " ".join(m.group(1).lower().replace("\u2019", "'").split())
        if name in PAUSES:
            return chr(_MARK0 + _NAMES.index(name))
        if _NOT_SPOKEN & set(re.findall(r"[a-z]+", name)):
            warn(f"Sound effects and stage directions aren't spoken; [{m.group(1)}] was left out.")
            return ""
        return "\0" + (DIRECTIONS.get(name) or name) + "\0"

    t = _TAG.sub(sub, text or "")

    def stack(m: re.Match) -> str:
        parts = [p for p in m.group(0).split("\0") if p.strip()]
        joined = ", ".join(p for i, p in enumerate(parts) if p not in parts[:i])
        if len(joined) > _MAX_STACK:
            joined = ", ".join(parts[:1])
            for p in parts[1:]:
                if len(joined) + 2 + len(p) > _MAX_STACK:
                    break
                joined += ", " + p
            warn(f"Those directions together were too long; they were trimmed to \"{joined}\".")
        c = _desc_mark(joined)
        if c is None:
            warn("This script has too many different directions; some were left out.")
        return c or ""

    return re.sub(r"\0[^\0]*\0(?:[ \t]*\0[^\0]*\0)*", stack, t), warnings


def unmark(text: str) -> str:
    return re.sub(r"[ \t]{2,}", " ", _MARKS.sub("", text)).strip()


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
        for tok in re.split("([\ue000-\uf8ff])", ch.text):
            if not tok.strip():
                continue
            if _MARKS.fullmatch(tok):
                kind, val = _resolve(tok)
                if kind == "pause":
                    if pieces:
                        pieces[-1].append(val)
                    else:
                        pause(val)
                else:
                    current = val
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
