"""TTS engine registry.

Every engine is a free, open-weights model run locally through mlx-audio (Apple
Silicon / Metal). Adding a newly released model = one entry in BUILTIN_ENGINES,
or add any mlx-audio compatible Hugging Face repo from the Models page at runtime.
"""
from __future__ import annotations

import gc
import json
import os
import re
import shutil
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path

import numpy as np

from . import config, db, studio, worker
from .config import STT_PROCESSOR_REPO, STT_REPO, VOICE_ENCODER_REPO
from .languages import LANGUAGES, engine_code
from .textproc import spoken_filipino

LANG_NAMES = {
    "en": "english", "zh": "chinese", "ja": "japanese", "ko": "korean", "de": "german",
    "fr": "french", "es": "spanish", "it": "italian", "pt": "portuguese", "ru": "russian",
}

# Real per-model lists (model cards, 2026-11-30). Qwen3-TTS (and the design model) speak exactly these 10.
VOXCPM2_LANGS = ["ar", "my", "zh", "da", "nl", "en", "fi", "fr", "de", "el", "he", "hi", "id", "it", "ja", "km", "ko", "lo",
                 "ms", "no", "pl", "pt", "ru", "es", "sw", "sv", "tl", "th", "tr", "vi"]
CHATTERBOX_LANGS = ["ar", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "it", "ja", "ko", "ms", "nl", "no", "pl",
                    "pt", "ru", "sv", "sw", "tr", "zh"]
FISH_LANGS = ["ja", "en", "zh", "ko", "es", "pt", "ar", "ru", "fr", "de", "tl"]  # only the codes the card confirms
ALL_LANGS = list(LANGUAGES)  # OmniVoice takes a language tag for 646 languages; we offer the whole catalog


@dataclass
class Param:
    key: str
    label: str
    default: float
    min: float
    max: float
    step: float
    help: str = ""


@dataclass
class EngineSpec:
    id: str
    name: str
    repo: str
    family: str  # qwen3 | voxcpm2 | chatterbox | fish | omnivoice | generic
    description: str
    license: str
    size_gb: float
    languages: list[str] = field(default_factory=lambda: ["en"])
    needs_ref_text: bool = True
    recommended: bool = False
    params: list[Param] = field(default_factory=list)
    custom: bool = False
    kind: str = "clone"  # clone | design
    follows_direction: bool = False  # understands a direction (whispers, excited...): see direction.py

    def public(self) -> dict:
        d = asdict(self)
        d["downloaded"] = is_downloaded(self.repo)
        return d


QWEN_PARAMS = [
    Param("temperature", "Temperature", 0.7, 0.1, 1.2, 0.05, "Lower = steadier, more consistent delivery. Higher = more expressive but riskier."),
    Param("top_p", "Top-p", 0.9, 0.5, 1.0, 0.01),
    Param("top_k", "Top-k", 40, 5, 100, 1),
    Param("repetition_penalty", "Repetition penalty", 1.05, 1.0, 2.0, 0.05,
          "Lower = less suppression of repeated sound codes. Higher = fewer loops. Changes can affect pronunciation."),
]

BUILTIN_ENGINES: list[EngineSpec] = [
    EngineSpec(
        "qwen3-tts-1.7b", "Qwen3-TTS 1.7B", "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16", "qwen3",
        "Best all-round cloning accuracy and natural narration. Uses reference audio + transcript (in-context cloning).",
        "Apache-2.0", 4.5, ["en", "zh", "ja", "ko", "de", "fr", "es", "it", "pt", "ru"], True, True, QWEN_PARAMS,
    ),
    EngineSpec(
        "voxcpm2", "VoxCPM2 (2B, 48 kHz)", "mlx-community/VoxCPM2-8bit", "voxcpm2",
        "Studio-quality 48 kHz output, very high speaker similarity using reference + continuation cloning. 30 languages. Follows direction (whispers, excited...).",
        "Apache-2.0", 3.2, VOXCPM2_LANGS, True, True,
        [
            Param("cfg_value", "Guidance (CFG)", 2.0, 1.0, 4.0, 0.1, "Higher = sticks closer to the reference voice."),
            Param("inference_timesteps", "Diffusion steps", 12, 4, 30, 1, "Higher = cleaner audio, slower."),
        ],
        follows_direction=True,
    ),
    EngineSpec(
        "qwen3-tts-0.6b", "Qwen3-TTS 0.6B (fast)", "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16", "qwen3",
        "Smaller, ~2x faster Qwen3. Slightly lower similarity.",
        "Apache-2.0", 2.5, ["en", "zh", "ja", "ko", "de", "fr", "es", "it", "pt", "ru"], True, False, QWEN_PARAMS,
    ),
    EngineSpec(
        "chatterbox", "Chatterbox (English)", "mlx-community/chatterbox-fp16", "chatterbox",
        "Very stable English cloning with an emotion/exaggeration control. Needs no transcript.",
        "MIT", 2.6, ["en"], False, False,
        [
            Param("exaggeration", "Exaggeration", 0.5, 0.0, 1.5, 0.05, "Emotional intensity. 0.5 is neutral narration."),
            Param("cfg_weight", "CFG weight", 0.5, 0.0, 1.0, 0.05, "Lower = slower, more deliberate pacing."),
            Param("temperature", "Temperature", 0.7, 0.1, 1.2, 0.05),
        ],
    ),
    EngineSpec(
        "chatterbox-multilingual", "Chatterbox Multilingual", "mlx-community/chatterbox-multilingual-v3", "chatterbox",
        "Chatterbox for 23 languages.",
        "MIT", 2.7, CHATTERBOX_LANGS, False, False,
        [
            Param("exaggeration", "Exaggeration", 0.5, 0.0, 1.5, 0.05),
            Param("cfg_weight", "CFG weight", 0.5, 0.0, 1.0, 0.05),
            Param("temperature", "Temperature", 0.7, 0.1, 1.2, 0.05),
        ],
    ),
    EngineSpec(
        "fish-s2-pro", "Fish Audio S2 Pro", "mlx-community/fish-audio-s2-pro-8bit", "fish",
        "Top-tier expressive cloning with inline [tags] like [whisper] [sigh]. Free for personal / non-commercial use only. Direction support is experimental (untested here).",
        "Fish Audio Research License (non-commercial)", 6.7, FISH_LANGS, True, False,
        [
            Param("temperature", "Temperature", 0.7, 0.1, 1.2, 0.05),
            Param("top_p", "Top-p", 0.8, 0.5, 1.0, 0.01),
        ],
        follows_direction=True,
    ),
    EngineSpec(
        "omnivoice", "OmniVoice", "mlx-community/OmniVoice-bf16", "omnivoice",
        "Non-autoregressive engine. Slightly closer voice match in our tests, but its length is fixed before it speaks, so it needs more retakes. 600+ languages.",
        "CC-BY-NC (non-commercial)", 1.6, ALL_LANGS, True, False,
        [
            Param("num_steps", "Decoding steps", 32, 8, 64, 1),
            Param("guidance_scale", "Guidance", 2.0, 1.0, 4.0, 0.1),
        ],
    ),
]


DESIGN_ENGINE = EngineSpec(
    "qwen3-voicedesign", "Qwen3-TTS VoiceDesign", "mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-8bit", "qwen3",
    "Creates a brand-new voice from a text description.", "Apache-2.0", 3.1,
    ["en", "zh", "ja", "ko", "de", "fr", "es", "it", "pt", "ru"], False, False, [], kind="design",
)

_custom: list[EngineSpec] = []


def _family_params(family: str) -> list[Param]:
    """The parameters synthesize() reads for a family, taken from its built-in model."""
    for e in BUILTIN_ENGINES:
        if e.family == family and e.params:
            return [Param(p.key, p.label, p.default, p.min, p.max, p.step, p.help) for p in e.params]
    return [Param("temperature", "Temperature", 0.7, 0.1, 1.2, 0.05)]


def set_custom_engines(items: list[dict]) -> None:
    _custom.clear()
    for it in items:
        family = it.get("family") or guess_family(it["repo"])
        _custom.append(
            EngineSpec(
                id=it["id"], name=it.get("name") or it["repo"].split("/")[-1], repo=it["repo"],
                family=family,
                description=it.get("description") or "User-added model.", license=it.get("license") or "see model card",
                size_gb=float(it.get("size_gb") or 0), needs_ref_text=True, custom=True,
                params=_family_params(family),
            )
        )


def guess_family(repo: str) -> str:
    r = repo.lower()
    for key, fam in (("qwen3-tts", "qwen3"), ("voxcpm2", "voxcpm2"), ("chatterbox", "chatterbox"),
                     ("fish", "fish"), ("omnivoice", "omnivoice")):
        if key in r:
            return fam
    return "generic"


def all_engines() -> list[EngineSpec]:
    return BUILTIN_ENGINES + local_engines() + _custom + [DESIGN_ENGINE]


def get_spec(engine_id: str) -> EngineSpec:
    for e in all_engines():
        if e.id == engine_id:
            return e
    raise KeyError(f"Unknown engine {engine_id}")


# ------------------------------------------------------------------ models trained on this computer

LOCAL = "local:"  # the repo of a trained model: local:<its folder in MODELS_DIR>. ":" can't occur in a Hugging Face id.
_skipped: set[str] = set()  # broken folders already logged; the app lists the models often


def _check_id(folder_id: str) -> None:
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", folder_id):
        raise ValueError("a model's folder name may only hold letters, digits, - and _")


def _check_meta(meta) -> None:
    if not isinstance(meta, dict):
        raise ValueError("engine.json must hold an object")
    for key in ("name", "license"):
        if not isinstance(meta.get(key), str) or not meta[key].strip():
            raise ValueError(f'engine.json needs a "{key}"')
    if meta.get("base") != "voxcpm2":
        raise ValueError('engine.json "base" must be "voxcpm2"')
    langs = meta.get("languages")
    if not isinstance(langs, list) or not langs or not all(isinstance(c, str) and c in LANGUAGES for c in langs):
        raise ValueError('engine.json "languages" must list known language codes, like ["tl", "en"]')


def _check_weights(folder: Path) -> None:
    cfg = json.loads((folder / "config.json").read_text(encoding="utf-8"))
    if not isinstance(cfg, dict) or cfg.get("model_type") != "voxcpm2":  # what mlx-audio picks the architecture by
        raise ValueError("config.json is not a VoxCPM2 model's")
    if not any(folder.glob("*.safetensors")):
        raise ValueError("no .safetensors weights")


def _read_local(folder_id: str) -> dict:
    """A trained model's engine.json. Raises (ValueError, OSError) saying what is wrong with the folder."""
    _check_id(folder_id)
    folder = config.MODELS_DIR / folder_id
    meta = json.loads((folder / "engine.json").read_text(encoding="utf-8"))
    _check_meta(meta)
    _check_weights(folder)
    return meta


def local_engines() -> list[EngineSpec]:
    """Studio with other weights. Read from disk every time, so a new install is listed without a restart."""
    base = next(e for e in BUILTIN_ENGINES if e.id == "voxcpm2")
    out: list[EngineSpec] = []
    for folder in sorted(config.MODELS_DIR.glob("*")):
        if folder.name.startswith("."):  # .DS_Store, an unfinished install
            continue
        try:
            meta = _read_local(folder.name)
            size = sum(f.stat().st_size for f in folder.iterdir() if f.is_file())
        except Exception as e:  # noqa: BLE001 - one broken folder must not take the model list down
            note = f"Skipped trained model {folder.name!r}: {e}"
            if note not in _skipped:
                _skipped.add(note)
                print(note, flush=True)
            continue
        out.append(replace(
            base, id=f"local-{folder.name}", name=meta["name"].strip(), repo=LOCAL + folder.name,
            description="Your trained model, built on Studio (VoxCPM2). Follows direction (whispers, excited...).",
            license=meta["license"].strip(), languages=meta["languages"], size_gb=round(size / 1e9, 1),
            recommended=False,
        ))
    return out


def install_local(source: Path, folder_id: str, name: str, languages: list[str], license: str) -> Path:
    """Copy a converted MLX folder in as a trained model. Never replaces one that is already there."""
    meta = {"name": name, "base": "voxcpm2", "languages": languages, "license": license}
    _check_id(folder_id)
    _check_meta(meta)
    _check_weights(source)
    dest = config.MODELS_DIR / folder_id
    if dest.exists():
        raise ValueError(f"{dest} already exists. Pick another id, or move that folder away first.")
    config.MODELS_DIR.mkdir(parents=True, exist_ok=True)
    partial = config.MODELS_DIR / f".{folder_id}.partial"  # hidden, so a half copy is never listed
    shutil.rmtree(partial, ignore_errors=True)  # an earlier install that didn't finish
    try:
        shutil.copytree(source, partial)
        (partial / "engine.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
        partial.rename(dest)
    finally:
        shutil.rmtree(partial, ignore_errors=True)
    return dest


# ------------------------------------------------------------------ downloads


_FALLBACK_ALLOW_PATTERNS = [
    "*.json", "*.safetensors", "*.py", "*.model", "*.tiktoken",
    "*.txt", "*.jinja", "*.jsonl", "*.yaml", "*.npz", "*.pth",
]


def _allow_patterns() -> list[str]:
    try:
        from mlx_audio.utils import DEFAULT_ALLOW_PATTERNS
        return list(DEFAULT_ALLOW_PATTERNS)
    except ModuleNotFoundError:
        return list(_FALLBACK_ALLOW_PATTERNS)


def local_path(repo: str, patterns: list[str] | None = None) -> Path | None:
    """Cached snapshot path (or a trained model's folder), resolved without touching the network."""
    if repo.startswith(LOCAL):
        try:
            _read_local(repo[len(LOCAL):])
        except (OSError, ValueError):
            return None
        return config.MODELS_DIR / repo[len(LOCAL):]
    from huggingface_hub import snapshot_download

    try:
        path = Path(snapshot_download(repo, local_files_only=True, allow_patterns=patterns or _allow_patterns()))
    except Exception:
        return None
    if not (path / "config.json").exists() or not any(path.rglob("*.safetensors")):
        return None
    cache = path.parents[1]  # models--org--name, holding blobs/, snapshots/ and trees/
    # With a cached file list, snapshot_download above has already refused a half download. Without one, a quit can
    # leave the small tokenizer weights looking like a whole model; the unfinished "<blob>[.random].incomplete" shows it.
    # A partial whose blob has arrived since is only a leftover.
    # shortcut: offline with no file list, a leftover of a file that has since changed upstream still hides the model.
    if not (cache / "trees" / f"{path.name}.json").exists() and any(
            not (p.parent / p.name.split(".")[0]).exists() for p in cache.glob("blobs/*.incomplete")):
        return None
    return path


def is_downloaded(repo: str) -> bool:
    return local_path(repo) is not None


def ensure_local(repo: str) -> Path:
    """Local snapshot path; downloads (with retries) only if missing."""
    p = local_path(repo)
    if p is None:
        download(repo)
        p = local_path(repo)
    if p is None:
        raise RuntimeError(f"Download of {repo} did not complete. Check your internet connection and try again.")
    return p


def repo_cache_bytes(repo: str) -> int:
    from huggingface_hub.constants import HF_HUB_CACHE

    d = Path(HF_HUB_CACHE) / ("models--" + repo.replace("/", "--"))
    if not d.exists():
        return 0
    total = 0
    for root, _, files in os.walk(d):
        for f in files:
            p = Path(root) / f
            if not p.is_symlink():
                total += p.stat().st_size
    return total


def download(repo: str, retries: int = 4) -> None:
    if repo.startswith(LOCAL):  # nothing to fetch: the folder is there or it isn't
        if local_path(repo) is None:
            raise RuntimeError("This trained model's folder is missing or incomplete. Install it again.")
        return
    import time

    from huggingface_hub import snapshot_download

    allow = _allow_patterns()
    for attempt in range(retries):
        try:
            snapshot_download(repo, allow_patterns=allow)
            return
        except Exception:
            if attempt == retries - 1:
                raise
            time.sleep(2 + 3 * attempt)  # resumes partial files on retry


# Helper files that are otherwise fetched on first use, so setup can get them up front. size_gb is approximate.
# None = a whole model. Everything else is listed file by file: those repos also hold gigabytes of unused weights.
SETUP_PARTS: dict[str, dict] = {
    "speech-check": {"size_gb": 1.6, "repos": {
        STT_REPO: None,
        STT_PROCESSOR_REPO: ["added_tokens.json", "config.json", "merges.txt", "normalizer.json", "preprocessor_config.json",
                             "special_tokens_map.json", "tokenizer.json", "tokenizer_config.json", "vocab.json"],
        VOICE_ENCODER_REPO: ["ve.safetensors"],
    }},
    "voice-cleanup": {"size_gb": 0.5, "repos": {  # studio restoration of a new voice's recording
        studio.REPO: [f"{studio.VARIANT}/sidon-predictor.onnx", f"{studio.VARIANT}/sidon-vocoder.onnx"],
        studio.FE_REPO: ["preprocessor_config.json"],
    }},
    "chatterbox-parts": {"size_gb": 0.5, "repos": {"mlx-community/S3TokenizerV2": ["config.json", "model.safetensors"]}},
}


def part_downloaded(part: str) -> bool:
    from huggingface_hub import try_to_load_from_cache

    return all(
        is_downloaded(repo) if files is None else all(isinstance(try_to_load_from_cache(repo, f), str) for f in files)
        for repo, files in SETUP_PARTS[part]["repos"].items()
    )


def download_part(part: str) -> None:
    for repo, files in SETUP_PARTS[part]["repos"].items():
        if files is None:
            download(repo)
        else:
            for name in files:
                studio._download(repo, name)


# ------------------------------------------------------------------ loading

_loaded: dict = {"id": None, "repo": None, "model": None}


def loaded_model_for_repo(repo: str):
    return _loaded["model"] if _loaded["repo"] == repo else None


def _install_voxcpm2_ref_cache(model, max_entries: int = 16) -> None:
    """Memoize VoxCPM2._encode_wav on file paths so repeated parts/retries don't re-encode the reference WAV twice per take."""
    orig = getattr(model, "_encode_wav", None)
    if orig is None or getattr(orig, "_taketwo_cached", False):
        return
    cache: dict[tuple, object] = {}

    def cached_encode(audio_input, padding_mode: str = "right", trim_silence_vad: bool = False):
        if not isinstance(audio_input, str):
            return orig(audio_input, padding_mode=padding_mode, trim_silence_vad=trim_silence_vad)
        try:
            st = Path(audio_input).stat()
            key = (audio_input, st.st_mtime_ns, st.st_size, padding_mode, bool(trim_silence_vad))
        except OSError:
            return orig(audio_input, padding_mode=padding_mode, trim_silence_vad=trim_silence_vad)
        if key in cache:
            return cache[key]
        feat = orig(audio_input, padding_mode=padding_mode, trim_silence_vad=trim_silence_vad)
        try:
            import mlx.core as mx

            mx.eval(feat)
        except Exception:
            pass
        if len(cache) >= max_entries:
            cache.pop(next(iter(cache)))
        cache[key] = feat
        return feat

    cached_encode._taketwo_cached = True  # type: ignore[attr-defined]
    model._encode_wav = cached_encode


def load(engine_id: str):
    spec = get_spec(engine_id)
    if _loaded["id"] == engine_id:
        return _loaded["model"]
    unload()
    from mlx_audio.tts.utils import load_model

    model = load_model(str(ensure_local(spec.repo)))
    if spec.family == "qwen3":
        from .qwen_compat import install

        install(model)
    elif spec.family == "voxcpm2":
        _install_voxcpm2_ref_cache(model)
    _loaded.update(id=engine_id, repo=spec.repo, model=model)
    return model


def unload() -> None:
    if _loaded["model"] is not None:
        _loaded.update(id=None, repo=None, model=None)
        gc.collect()
        try:
            import mlx.core as mx

            mx.clear_cache()
        except Exception:
            pass


def _omni_duration(text: str, ref_wav: Path, ref_text: str) -> float:
    """Seconds of speech OmniVoice should produce, from the reference's own pace.

    Uses the model's phonetic-weight estimator with the reference text and its token count
    after the same silence removal the model applies to the clip before encoding it.
    """
    import soundfile as sf
    from mlx_audio.tts.models.omnivoice.duration import RuleDurationEstimator
    from mlx_audio.tts.models.omnivoice.utils import _remove_silence

    a, sr = sf.read(str(ref_wav), dtype="float32")
    if a.ndim > 1:
        a = a.mean(axis=1)
    if sr != 24000:
        from . import audio as au

        a, sr = au.resample(a, sr, 24000), 24000
    spoken = len(_remove_silence(a, sr)) / sr
    est = RuleDurationEstimator().estimate_duration(text, ref_text, max(1, int(spoken * 25)))
    return max(1.2, est / 25)


# ------------------------------------------------------------------ inference


_last_synthesis: dict = {}


def synthesis_report() -> dict:
    return dict(_last_synthesis)


def apply_direction(fam: str, kw: dict, direction: str | None, ref_wav: Path) -> dict:
    """Add a direction to one engine's call. Other engines ignore it (the text never holds tags)."""
    if not direction:
        return kw
    if fam == "voxcpm2":
        # Reference-only mode: with a prompt transcript the "(description)" lands after it and the take is cut short.
        kw = {k: v for k, v in kw.items() if k not in ("prompt_audio", "prompt_text")}
        kw.update(text=f"({direction}){kw['text']}", ref_audio=str(ref_wav))
    elif fam == "fish":
        kw["instruct"] = direction
    return kw


@worker.phase("synthesis")
def synthesize(
    engine_id: str,
    text: str,
    ref_wav: Path,
    ref_text: str,
    language: str,
    params: dict,
    seed: int,
    expected_seconds: float,
    direction: str | None = None,
) -> tuple[np.ndarray, int]:
    """One synthesis call for one chunk. Returns (mono float32 audio, sample_rate)."""
    import mlx.core as mx
    from mlx_audio.utils import load_audio

    spec = get_spec(engine_id)
    model = load(engine_id)
    sr = int(model.sample_rate)
    mx.random.seed(int(seed))
    np.random.seed(int(seed) % (2**32))
    p = {x.key: x.default for x in spec.params}
    p.update({k: v for k, v in (params or {}).items() if v is not None})
    # Hard cap on output length: a runaway generation (silence / babble / loop)
    # is cut off instead of producing 20+ seconds of garbage.
    max_sec = expected_seconds * 1.8 + 3.0

    fam = spec.family
    if language == "tl" and db.get_settings().get("filipino_contractions", True):
        text = spoken_filipino(text)
    if fam == "qwen3":
        kw = dict(
            text=text, ref_audio=load_audio(str(ref_wav), sample_rate=sr), ref_text=ref_text,
            lang_code=LANG_NAMES.get(language, "auto"), temperature=float(p["temperature"]),
            top_p=float(p["top_p"]), top_k=int(p["top_k"]), max_tokens=int(12.5 * max_sec) + 8,
            repetition_penalty=float(p.get("repetition_penalty", 1.05)),
            split_pattern="", stream=False,  # unpadded full takes; we chunk ourselves
        )
    elif fam == "voxcpm2":
        kw = dict(
            text=text, ref_audio=str(ref_wav), prompt_audio=str(ref_wav), prompt_text=ref_text.strip() + " ",
            cfg_value=float(p["cfg_value"]), inference_timesteps=int(p["inference_timesteps"]),
        )
    elif fam == "chatterbox":
        kw = dict(
            text=text, ref_audio=load_audio(str(ref_wav), sample_rate=sr), exaggeration=float(p["exaggeration"]),
            cfg_weight=float(p["cfg_weight"]), temperature=float(p["temperature"]),
            max_new_tokens=int(25 * max_sec) + 10, lang_code=engine_code(language, fam), verbose=False,
        )
    elif fam == "fish":
        kw = dict(
            text=text, ref_audio=load_audio(str(ref_wav), sample_rate=sr), ref_text=ref_text,
            temperature=float(p["temperature"]), top_p=float(p["top_p"]), chunk_length=10_000,
            max_tokens=int(22 * max_sec) + 10, verbose=False,
        )
    elif fam == "omnivoice":
        # Non-autoregressive: the output length is fixed BEFORE speaking. mlx-audio's default
        # guesses it from a generic 1-second sample, which runs ~1.5x too long for a brisk
        # speaker (slow words, long pauses). Calibrate on this voice's own reference instead.
        kw = dict(
            text=text, ref_audio=str(ref_wav), ref_text=ref_text, language=engine_code(language, fam),
            num_steps=int(p["num_steps"]), guidance_scale=float(p["guidance_scale"]),
            duration_s=_omni_duration(text, ref_wav, ref_text) * float(p.get("length_scale", 1.0)),
        )
    else:
        kw = dict(text=text, ref_audio=str(ref_wav), ref_text=ref_text)
        if "temperature" in p:
            kw["temperature"] = float(p["temperature"])

    kw = apply_direction(fam, kw, direction, ref_wav)
    _last_synthesis.clear()
    if fam == "qwen3":
        from . import qwen_compat

        results = qwen_compat.generate(model, **kw)
        route = "icl_explicit_penalty" if qwen_compat.uses_icl(model, kw["ref_audio"], kw["ref_text"]) else "public_generate"
    else:
        results = model.generate(**kw)
    pieces, tokens = [], 0
    for res in results:
        pieces.append(np.array(res.audio, dtype=np.float32).reshape(-1))
        sr = int(getattr(res, "sample_rate", sr) or sr)
        tokens += int(getattr(res, "token_count", 0) or 0)
    audio = np.concatenate(pieces) if pieces else np.zeros(0, dtype=np.float32)
    # Release temporary KV-cache / DiT Metal buffers before Whisper runs on the same unified memory.
    try:
        mx.clear_cache()
    except Exception:
        pass
    cap = kw.get("max_tokens", kw.get("max_new_tokens"))
    _last_synthesis.update(tokens=tokens, token_limit=cap, raw_samples=len(audio), sample_rate=sr,
                           stop_reason="length_limit_reached" if cap and tokens >= cap else "ended_before_limit" if cap else "not_reported")
    if fam == "qwen3":
        _last_synthesis["sampler"] = {k: kw[k] for k in ("temperature", "top_p", "top_k", "repetition_penalty")}
        _last_synthesis["generation_route"] = route
        _last_synthesis["decoder"] = dict(getattr(model.speech_tokenizer, "_voiceforge_decode_lengths", {}))
    return audio, sr
